import { INERT_CODE_POINT, INVISIBLE_CODE_POINT_RANGES } from './inert-text-constants.ts';
import { CARRIAGE_RETURN_LINE_BREAK } from '../../../../core/src/shared/text-patterns.ts';

const MARKDOWN_IMAGE = /!\[([^\]\n]*)\]\([^)\n]*\)/gu;
const MARKDOWN_LINK = /\[([^\]\n]+)\]\(([^)\n]+)\)/gu;
const PAGE_LINK = /\[\[([^[\]\n]*)\]\]/gu;
const PAGE_LINK_OPENING = /\[\[/gu;
const PAGE_LINK_CLOSING = /\]\]/gu;
const BLOCK_REF_OPENING = /\(\(/gu;
const BLOCK_REF_CLOSING = /\)\)/gu;
const TAG_HASH = /#(?=\S)/gu;
const MACRO_OPENING = /\{\{/gu;
const MACRO_CLOSING = /\}\}/gu;
const PROPERTY_MARKER = /:{2,}/gu;
const DOUBLE_AT_SIGN = /@@/gu;
const HICCUP_OPENING = /\[:/gu;
const HTML_TAG_OPENING = /<(?=[A-Za-z/!?])/gu;
const AI_MENTION = /@ai(?![\w@.-]*\w)/giu;
const TRAILING_LINE_WHITESPACE = /[ \t]+\n/gu;
const EXTRA_BLANK_LINES = /\n{3,}/gu;

/** Deeper [[a [[b]] c]] nesting than this is neutralized rather than unwrapped. */
const MAX_LINK_NESTING = 4;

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
const range = ([from, to]: readonly [number, number]): string => `${char(from)}-${char(to)}`;

const INVISIBLE = new RegExp(`[${INVISIBLE_CODE_POINT_RANGES.map(range).join('')}]`, 'gu');
const BLOCK_REF = /\(\(\s*[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\s*\)\)/giu;
/** Fullwidth number sign (U+FF03): reads like `#` but never starts a Logseq tag. */
const INERT_HASH = char(INERT_CODE_POINT.fullwidthHash);
/** Single left-pointing angle quotation mark (U+2039): reads like `<` but opens no HTML tag. */
const INERT_ANGLE = char(INERT_CODE_POINT.singleLeftAngleQuote);
const ELLIPSIS = char(INERT_CODE_POINT.ellipsis);

export function inertGraphText(text: string, maxChars = INERT_TEXT_MAX_CHARS): string {
  let value = String(text ?? '')
    .replace(CARRIAGE_RETURN_LINE_BREAK, '\n')
    .replace(INVISIBLE, '');
  // Images first, so their URL never reaches a renderer; the alt text stays.
  value = value.replace(MARKDOWN_IMAGE, (_match, alt: string) => (alt.trim() === '' ? 'image' : alt));
  // Inline links keep their words and show the destination as plain text.
  value = value.replace(MARKDOWN_LINK, '$1 ($2)');

  // [[Page]] keeps its title; repeat for nested references.
  for (let pass = 0; pass < MAX_LINK_NESTING; pass += 1) {
    const unwrapped = value.replace(PAGE_LINK, '$1');
    if (unwrapped === value) break;

    value = unwrapped;
  }

  value = value
    .replace(BLOCK_REF, '')
    .replace(PAGE_LINK_OPENING, '[ [')
    .replace(PAGE_LINK_CLOSING, '] ]')
    .replace(BLOCK_REF_OPENING, '( (')
    .replace(BLOCK_REF_CLOSING, ') )')
    // Every # directly before a character would start a tag (or #+BEGIN).
    .replace(TAG_HASH, INERT_HASH)
    .replace(MACRO_OPENING, '{ {')
    .replace(MACRO_CLOSING, '} }')
    .replace(PROPERTY_MARKER, ':')
    .replace(DOUBLE_AT_SIGN, '@ @')
    .replace(HICCUP_OPENING, '[ :')
    .replace(HTML_TAG_OPENING, INERT_ANGLE)
    // The trigger word itself, so a reply can never start another @ai run.
    .replace(AI_MENTION, 'AI');
  value = value.replace(TRAILING_LINE_WHITESPACE, '\n').replace(EXTRA_BLANK_LINES, '\n\n').trim();
  return value.length > maxChars ? `${value.slice(0, maxChars).trimEnd()}${ELLIPSIS}` : value;
}
