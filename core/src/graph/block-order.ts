/** Plain code-unit order, the same as Logseq's own block/order comparison; locale rules would reorder the keys. */
export function compareText(first: string, second: string): number {
  if (first < second) return -1;

  return first > second ? 1 : 0;
}

/** Sibling order as Logseq shows it, with the id as a stable tie-break. */
export function compareByOrder(first: { order: string; id: number }, second: { order: string; id: number }): number {
  return compareText(first.order, second.order) || first.id - second.id;
}
