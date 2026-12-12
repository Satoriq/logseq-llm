/**
 * Model output that Logseq stores as block content must stay words. Logseq
 * parses content on insert, so markup in a reply would become graph structure
 * (tags, pages, block references, properties) or render something that loads
 * remote content (Markdown images, `{{iframe}}`/`{{video}}` macros, hiccup,
 * inline HTML) - an exfiltration path a prompt-injected note could steer the
 * model into. This keeps the text readable and neutralizes each construct.
 *
 * Non-ASCII characters are built from code points so this source stays plain
 * ASCII and every invisible character it handles is explicit.
 */
export const INERT_TEXT_MAX_CHARS = 4_000;

const char = (codePoint: number): string => String.fromCodePoint(codePoint);
const range = (from: number, to: number): string => `${char(from)}-${char(to)}`;

/**
 * C0 and C1 controls (except tab and newline), soft hyphen, zero-width
 * characters, bidi embeddings and isolates, word joiners and the BOM: they can
 * hide instructions or split syntax without being visible.
 */
const INVISIBLE = new RegExp(`[${[
  range(0x00, 0x08), range(0x0b, 0x0c), range(0x0e, 0x1f), range(0x7f, 0x9f), char(0xad),
  range(0x200b, 0x200f), range(0x202a, 0x202e), range(0x2060, 0x2064), range(0x2066, 0x2069), char(0xfeff),
].join('')}]`, 'gu');
const BLOCK_REF = /\(\(\s*[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\s*\)\)/giu;
/** Fullwidth number sign (U+FF03): reads like `#` but never starts a Logseq tag. */
const INERT_HASH = char(0xff03);
/** Single left-pointing angle quotation mark (U+2039): reads like `<` but opens no HTML tag. */
const INERT_ANGLE = char(0x2039);
const ELLIPSIS = char(0x2026);

export function inertGraphText(text: string, maxChars = INERT_TEXT_MAX_CHARS): string {
  let value = String(text ?? '').replace(/\r\n?/gu, '\n').replace(INVISIBLE, '');
  // Images first, so their URL never reaches a renderer; the alt text stays.
  value = value.replace(/!\[([^\]\n]*)\]\([^)\n]*\)/gu, (_match, alt: string) => (alt.trim() === '' ? 'image' : alt));
  // Inline links keep their words and show the destination as plain text.
  value = value.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/gu, '$1 ($2)');
  // [[Page]] keeps its title; repeat for nested references.
  for (let pass = 0; pass < 4; pass += 1) {
    const next = value.replace(/\[\[([^[\]\n]*)\]\]/gu, '$1');
    if (next === value) break;
    value = next;
  }
  value = value
    .replace(BLOCK_REF, '')
    .replace(/\[\[/gu, '[ [')
    .replace(/\]\]/gu, '] ]')
    .replace(/\(\(/gu, '( (')
    .replace(/\)\)/gu, ') )')
    // Every # directly before a character would start a tag (or #+BEGIN).
    .replace(/#(?=\S)/gu, INERT_HASH)
    .replace(/\{\{/gu, '{ {')
    .replace(/\}\}/gu, '} }')
    .replace(/:{2,}/gu, ':')
    .replace(/@@/gu, '@ @')
    .replace(/\[:/gu, '[ :')
    .replace(/<(?=[A-Za-z/!?])/gu, INERT_ANGLE)
    // The trigger word itself, so a reply can never start another @ai run.
    .replace(/@ai(?![\w@.-]*\w)/giu, 'AI');
  value = value.replace(/[ \t]+\n/gu, '\n').replace(/\n{3,}/gu, '\n\n').trim();
  return value.length > maxChars ? `${value.slice(0, maxChars).trimEnd()}${ELLIPSIS}` : value;
}
