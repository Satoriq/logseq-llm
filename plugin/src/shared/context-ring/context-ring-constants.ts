export const CONTEXT_RING_CLASS = {
  ring: 'lsai-ring',
  track: 'lsai-ring-track',
  fill: 'lsai-ring-fill',
} as const;

/** The CSS variable the ring's stroke color mixes toward red with. */
export const CONTEXT_RING_RED_VARIABLE = '--lsai-ring-red';

/** Geometry on a 16×16 grid. */
export const RING = {
  viewBox: '0 0 16 16',
  defaultSizePx: 14,
  center: 8,
  radius: 6,
  strokeWidth: 2.4,
  startAtTop: 'rotate(-90 8 8)',
  /** The shortest visible arc, so a chat that used any context never looks empty. */
  minimumArc: 0.6,
} as const;

/** Fractions of the window: neutral up to `redFrom`, fully red at `fullFrom`. */
export const RING_LEVEL = { redFrom: 0.5, fullFrom: 0.9 } as const;

export type ContextRingLevel = 'low' | 'filling' | 'full';
