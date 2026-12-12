import type { PluginOllamaContextPassage } from '../ollama/types.ts';

/** One visible, already privacy-filtered and reference-redacted outline line. */
export type PageContextLine = { uuid: string | null; depth: number; text: string };

/** Upper bound before exact fitting; the transport trims further to the model's real limit. */
export const PAGE_CONTEXT_MAX_CHARS = 6_000;
const PASSAGE_MAX_CHARS = 1_500;
const FIRST_RADIUS = 4;

function render(line: PageContextLine): string {
  return `${'  '.repeat(Math.max(0, Math.min(line.depth, 20)))}- ${line.text}`;
}

/** Indices of the request block's ancestors: each nearest earlier line with a smaller depth. */
function ancestorIndices(lines: readonly PageContextLine[], requestIndex: number): Set<number> {
  const output = new Set<number>();
  if (requestIndex < 0) return output;
  let depth = lines[requestIndex]!.depth;
  for (let index = requestIndex - 1; index >= 0 && depth > 0; index -= 1) {
    if (lines[index]!.depth < depth) {
      output.add(index);
      depth = lines[index]!.depth;
    }
  }
  return output;
}

/**
 * Page context for an @ai request as passages, closest first: the request's
 * ancestors and nearest neighbours, then wider rings of the outline. Each
 * passage keeps outline order, so the transport can drop the farthest rings
 * first and what remains still reads as an outline. The request line itself
 * is left out (it is the question).
 */
export function pageContextPassages(title: string, lines: readonly PageContextLine[], requestIndex: number, maxChars = PAGE_CONTEXT_MAX_CHARS): PluginOllamaContextPassage[] {
  const candidates = lines.length - (requestIndex >= 0 && requestIndex < lines.length ? 1 : 0);
  if (candidates <= 0 || maxChars <= 0) return [];
  const center = requestIndex >= 0 ? requestIndex : 0;
  const ancestors = ancestorIndices(lines, requestIndex);
  const included = new Set<number>();
  const passages: PluginOllamaContextPassage[] = [];
  let budget = maxChars;
  for (let radius = FIRST_RADIUS; budget > 0 && included.size < candidates; radius *= 2) {
    let text = '';
    for (let index = 0; index < lines.length; index += 1) {
      if (index === requestIndex || included.has(index)) continue;
      const inRing = Math.abs(index - center) <= radius || (radius === FIRST_RADIUS && ancestors.has(index));
      if (!inRing) continue;
      const line = render(lines[index]!);
      if (text.length + line.length + 1 > Math.min(budget, PASSAGE_MAX_CHARS)) continue;
      text += `${line}\n`;
      included.add(index);
    }
    if (text !== '') {
      passages.push({ label: passages.length === 0 ? `Page "${title}", around the @ai note` : `Page "${title}", further away`, text: text.trimEnd() });
      budget -= text.length;
    }
    if (radius > lines.length * 2) break;
  }
  return passages;
}
