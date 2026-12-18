/**
 * Text patterns used by several features. A pattern used in one file stays a named constant in that file.
 * The global ones are for replace, replaceAll, split and matchAll: test and exec would remember a position between calls.
 */
export const WHITESPACE_RUN = /\s+/gu;
/** A Windows (CRLF) or old Mac (CR) line break, for normalizing to a plain newline. */
export const CARRIAGE_RETURN_LINE_BREAK = /\r\n?/gu;
export const LINE_BREAK = /\r?\n/gu;
export const LINE_BREAK_CHARACTER = /[\n\r]/u;
/** A whole "[[Page]]" link; the group captures the title. */
export const PAGE_LINK_WRAPPER = /^\[\[(.*)\]\]$/u;
export const LEADING_HASH = /^#/u;
/** The "::" that ends a property name written Logseq-style. */
export const TRAILING_PROPERTY_MARKER = /::$/u;
/**
 * ASCII control characters and DEL. `\p{Cc}` also covers U+0080 to U+009F, which the lookahead leaves out.
 */
export const CONTROL_CHARACTER = /(?![\u0080-\u009F])\p{Cc}/u;
export const CONTROL_CHARACTERS = /(?![\u0080-\u009F])\p{Cc}/gu;
/** The same, except the tab and line breaks that belong in prose. */
export const UNSAFE_CONTROL_CHARACTERS = /(?![\t\n\r\u0080-\u009F])\p{Cc}/gu;
