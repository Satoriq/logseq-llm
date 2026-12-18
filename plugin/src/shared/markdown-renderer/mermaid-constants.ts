export const MERMAID_CLASS = {
  figure: 'lsai-mermaid',
  diagram: 'lsai-mermaid-svg',
  arrowhead: 'lsai-mermaid-arrowhead',
  edge: 'lsai-mermaid-edge',
  edgeLabel: 'lsai-mermaid-edge-label',
  node: 'lsai-mermaid-node',
  label: 'lsai-mermaid-label',
  lifeline: 'lsai-mermaid-lifeline',
} as const;

export const MERMAID_TEXT = {
  flowchart: 'Mermaid flowchart',
  sequence: 'Mermaid sequence diagram',
} as const;

/** Each diagram's arrowhead marker needs its own id, because edges refer to it by URL. */
export function arrowMarkerId(diagramNumber: number): string {
  return `lsai-mermaid-arrow-${diagramNumber}`;
}

export const ARROW_MARKER = {
  viewBox: '0 0 10 10',
  refX: 8,
  refY: 5,
  size: 6,
  orient: 'auto-start-reverse',
  path: 'M 0 0 L 10 5 L 0 10 z',
} as const;
export const EDGE_DASHES = '5 4';
export const CORNER_RADIUS = { box: 6, round: 18 } as const;

export const LABEL_TEXT = { maxChars: 180, maxLines: 3, charsPerLine: 25, lineHeight: 15 } as const;
export const EDGE_LABEL_TEXT = { charsPerLine: 18, lineHeight: 13, offsetY: 9 } as const;

/** A box grows with its label between these bounds; character width is an estimate, as nothing is measured. */
export const FLOW_NODE_SIZE = {
  minWidth: 96,
  maxWidth: 240,
  charWidth: 7.1,
  paddingX: 30,
  minHeight: 38,
  paddingY: 22,
} as const;
export const DIAMOND_OVERHANG = { x: 6, y: 4 } as const;

export const FLOW_MIN_SIZE = { width: 300, height: 130 } as const;
/** Levels run along the flow's direction; the nodes of one level share the space across it. */
export const HORIZONTAL_FLOW = {
  levelSpacing: 190,
  levelMargin: 100,
  firstLevel: 95,
  acrossSpacing: 100,
  acrossMargin: 80,
  acrossStart: 48,
  acrossInset: 70,
} as const;
export const VERTICAL_FLOW = {
  levelSpacing: 112,
  levelMargin: 80,
  firstLevel: 52,
  acrossSpacing: 190,
  acrossMargin: 80,
  acrossStart: 40,
  acrossInset: 80,
} as const;

export const SEQUENCE_LAYOUT = {
  minWidth: 320,
  actorSpacing: 170,
  marginX: 80,
  baseHeight: 120,
  messageSpacing: 58,
  firstMessageY: 76,
  lifelineTop: 46,
  lifelineBottomInset: 22,
} as const;
export const SEQUENCE_ACTOR = {
  charsPerLine: 18,
  minWidth: 70,
  maxWidth: 142,
  charWidth: 7,
  paddingX: 22,
  boxY: 10,
  boxHeight: 30,
  labelY: 25,
} as const;
export const SEQUENCE_LABEL = { charsPerLine: 24, selfCharsPerLine: 22, selfOffsetX: 18, offsetY: 10 } as const;

/** A message an actor sends to itself leaves the lifeline, drops, and comes back to it. */
export function selfMessagePath(x: number, y: number): string {
  return `M ${x} ${y} h 32 v 22 h -32`;
}
