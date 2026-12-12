/** The CLI prints one graph per line, with `*` before its current graph. */
export function graphNamesFromList(output: string): string[] {
  return [...new Set(output.split('\n').map((line) => line.replace(/^\s*\*?\s*/, '').trim()).filter((name) => name !== '' && !/^Count:\s*\d+$/i.test(name)))].slice(0, 50);
}
