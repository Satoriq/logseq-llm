/** A single request's reviewed text. References always point to an earlier, complete passage.
 * Preserve IDs, indentation, properties and source headers for subsequent reads and edits. */
const BODY = /^(\s*(?:- |Block: ))(.+?)( {2}\[id:[\da-f-]+\])?$/iu;
const EXCERPT_CHARS = 24;
const MIN_BODY = 80;
export class NotePassages {
  readonly #first = new Map<string, string>();
  compact(text: string, source: string, remember = true): string {
    const additions = new Map<string, string>();
    const result = text
      .split('\n')
      .map((line, index) => {
        const match = BODY.exec(line);
        const [, prefix, body, suffix] = match ?? [];
        if (!match || !body || body.length < MIN_BODY) return line;

        const location = this.#first.get(body);

        if (location) {
          return `${prefix}[Same text as ${location} · ${body.slice(0, EXCERPT_CHARS)}…]${suffix ?? ''}`;
        }

        if (remember) additions.set(body, `${source} line ${index + 1}`);

        return line;
      })
      .join('\n');
    for (const [body, location] of additions) this.#first.set(body, location);
    return result;
  }
}
