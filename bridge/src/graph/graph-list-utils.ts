const CURRENT_GRAPH_MARKER = /^\s*\*?\s*/;
const GRAPH_COUNT_LINE = /^Count:\s*\d+$/i;

const MAX_LISTED_GRAPHS = 50;

/** The CLI prints one graph per line, with `*` before its current graph. */
export function graphNamesFromList(output: string, limit = MAX_LISTED_GRAPHS): string[] {
  return [
    ...new Set(
      output
        .split('\n')
        .map((line) => line.replace(CURRENT_GRAPH_MARKER, '').trim())
        .filter((name) => name !== '' && !GRAPH_COUNT_LINE.test(name)),
    ),
  ].slice(0, limit);
}
