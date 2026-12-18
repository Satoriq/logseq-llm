import type { PluginOllamaContextPassage } from '../ollama/types.ts';

const MAX_INDENT_DEPTH = 20;

/** One visible, already privacy-filtered and reference-redacted outline line. */
export type PageContextLine = { uuid: string | null; depth: number; text: string };

/** Upper bound before exact fitting; the transport trims further to the model's real limit. */
export const PAGE_CONTEXT_MAX_CHARS = 6_000;
const PASSAGE_MAX_CHARS = 1_500;
const FIRST_RADIUS = 4;

function renderLine(line: PageContextLine): string {
  return `${'  '.repeat(Math.max(0, Math.min(line.depth, MAX_INDENT_DEPTH)))}- ${line.text}`;
}

/** Indices of the request block's ancestors: each nearest earlier line with a smaller depth. */
function ancestorIndices(lines: readonly PageContextLine[], requestIndex: number): Set<number> {
  const output = new Set<number>();
  if (requestIndex < 0) return output;

  let depth = lines[requestIndex]?.depth ?? 0;

  for (let index = requestIndex - 1; index >= 0 && depth > 0; index -= 1) {
    const lineDepth = lines[index]?.depth ?? depth;

    if (lineDepth < depth) {
      output.add(index);
      depth = lineDepth;
    }
  }

  return output;
}

/** The lines that fit, in outline order, and which ones they are. */
function fillPassage(
  candidates: readonly [index: number, line: PageContextLine][],
  maxChars: number,
): { text: string; taken: Set<number> } {
  const taken = new Set<number>();
  let text = '';

  for (const [index, line] of candidates) {
    const rendered = `${renderLine(line)}\n`;
    if (text.length + rendered.length > maxChars) continue;

    text += rendered;
    taken.add(index);
  }

  return { text, taken };
}

/**
 * Page context for an @ai request as passages, closest first: the request's
 * ancestors and nearest neighbours, then wider rings of the outline. Each
 * passage keeps outline order, so the transport can drop the farthest rings
 * first and what remains still reads as an outline. The request line itself
 * is left out (it is the question).
 */
export function pageContextPassages(
  title: string,
  lines: readonly PageContextLine[],
  requestIndex: number,
): PluginOllamaContextPassage[] {
  const ancestors = ancestorIndices(lines, requestIndex);
  const center = Math.max(requestIndex, 0);
  const passages: PluginOllamaContextPassage[] = [];
  let remaining = [...lines.entries()].filter(([index]) => index !== requestIndex);
  let budget = PAGE_CONTEXT_MAX_CHARS;

  for (let radius = FIRST_RADIUS; budget > 0 && remaining.length > 0; radius *= 2) {
    const isFirst = radius === FIRST_RADIUS;
    const isInRing = (index: number): boolean =>
      Math.abs(index - center) <= radius || (isFirst && ancestors.has(index));
    const { text, taken } = fillPassage(
      remaining.filter(([index]) => isInRing(index)),
      Math.min(budget, PASSAGE_MAX_CHARS),
    );
    remaining = remaining.filter(([index]) => !taken.has(index));

    if (text !== '') {
      const place = passages.length === 0 ? 'around the @ai note' : 'further away';
      passages.push({ label: `Page "${title}", ${place}`, text: text.trimEnd() });
      budget -= text.length;
    }

    // Everything is in reach now; what is left is too long to fit.
    if (radius > lines.length * 2) break;
  }

  return passages;
}
