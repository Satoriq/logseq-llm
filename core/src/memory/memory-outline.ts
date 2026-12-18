const TOP_LEVEL_BULLET = /^- /;
const NESTED_BULLET = /^\s+- /;
const LEADING_BULLET = /^\s*- /;
const BLOCK_ID_SUFFIX = / {2}\[id:[^\]\s]+\]/g;
const WORD = /\S+/g;

/** Ends a memory text that isn't all there. */
export const MORE_ON_PAGE = '(more on the page: read it with read_memory)';

/** A top-level block of the memory page and what is under it. With memories under it, it is a topic. */
type MemorySection = { heading: string; lines: string[]; memoryCount: number };

export function withoutIds(line: string): string {
  return line.replace(BLOCK_ID_SUFFIX, '');
}

function sectionsOf(text: string): MemorySection[] {
  const sections: MemorySection[] = [];

  for (const line of text.split('\n')) {
    const section = sections.at(-1);

    if (!section || TOP_LEVEL_BULLET.test(line)) {
      sections.push({ heading: line, lines: [], memoryCount: 0 });
    } else {
      section.lines.push(line);
      if (NESTED_BULLET.test(line)) section.memoryCount += 1;
    }
  }

  return sections;
}

function countWords(lines: readonly string[]): number {
  return lines.reduce((total, line) => total + (line.replace(LEADING_BULLET, '').match(WORD)?.length ?? 0), 0);
}

/** One topic with its memories and ids, or null when there is none by that name. */
export function memoryTopicText(text: string, topic: string): string | null {
  const wanted = topic.trim().toLowerCase();
  const section = sectionsOf(text).find(
    ({ heading }) => withoutIds(heading).replace(LEADING_BULLET, '').trim().toLowerCase() === wanted,
  );
  return section ? [section.heading, ...section.lines].join('\n') : null;
}

type IndexEntry = { section: MemorySection; text: string[]; isOpen: boolean };

function indexEntry(section: MemorySection): IndexEntry {
  const { heading, lines, memoryCount } = section;
  if (memoryCount === 0) return { section, text: [heading, ...lines], isOpen: true };

  const noun = memoryCount === 1 ? 'memory' : 'memories';
  return { section, text: [`${heading} (${memoryCount} ${noun}: open with read_memory)`], isOpen: false };
}

/**
 * The index a prompt gets when memory is over its word budget: the memories without a topic and
 * every topic's name come first, then whole topics are opened in page order while they fit. The
 * first entry always goes, so a memory longer than the budget isn't dropped.
 */
export function memoryIndex(text: string, maxWords: number): string {
  const entries: IndexEntry[] = [];
  let words = 0;
  let isCut = false;

  for (const section of sectionsOf(text)) {
    const entry = indexEntry(section);
    const entryWords = countWords(entry.text);
    isCut = words + entryWords > maxWords && entries.length > 0;
    if (isCut) break;

    entries.push(entry);
    words += entryWords;
  }

  for (const entry of entries) {
    if (entry.isOpen) continue;

    const opened = [entry.section.heading, ...entry.section.lines];
    const openedWords = words - countWords(entry.text) + countWords(opened);
    if (openedWords > maxWords) continue;

    entry.text = opened;
    words = openedWords;
  }

  return [...entries.flatMap((entry) => entry.text), ...(isCut ? [MORE_ON_PAGE] : [])].join('\n');
}

export function fitsBudget(text: string, maxWords: number): boolean {
  return countWords(text.split('\n')) <= maxWords;
}
