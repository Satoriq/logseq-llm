/**
 * C0 and C1 controls (except tab and newline), soft hyphen, zero-width
 * characters, bidi embeddings and isolates, word joiners and the BOM: they can
 * hide instructions or split syntax without being visible.
 */
export const INVISIBLE_CODE_POINT_RANGES: readonly (readonly [number, number])[] = [
  [0x00, 0x08],
  [0x0b, 0x0c],
  [0x0e, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
];

export const INERT_CODE_POINT = {
  fullwidthHash: 0xff03,
  singleLeftAngleQuote: 0x2039,
  ellipsis: 0x2026,
} as const;
