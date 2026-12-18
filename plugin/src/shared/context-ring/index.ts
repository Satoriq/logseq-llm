import { setAttributes } from '../dom/element.ts';
import { createSvgElement, SVG_ATTRIBUTE } from '../dom/svg.ts';
import { CONTEXT_RING_CLASS, CONTEXT_RING_RED_VARIABLE, RING, RING_LEVEL } from './context-ring-constants.ts';
import type { ContextRingLevel } from './context-ring-constants.ts';

/**
 * A small ring that fills as a model's context window fills, and turns toward red near the end.
 * The same ring sits on the composer's Context button (the chat's latest turn) and on each turn's
 * context chip.
 */

export type ContextUse = { used: number; window: number };

/** 0..1 of the window used; 0 when the window is unknown. */
export function contextFraction(context: ContextUse | null | undefined): number {
  if (!context || !(context.window > 0) || !(context.used >= 0)) return 0;

  return Math.min(1, context.used / context.window);
}

/** How red the ring is, 0..1: neutral up to half full, fully red from 90%. */
export function contextRedness(fraction: number): number {
  return Math.max(0, Math.min(1, (fraction - RING_LEVEL.redFrom) / (RING_LEVEL.fullFrom - RING_LEVEL.redFrom)));
}

export function contextRingLevel(fraction: number): ContextRingLevel {
  if (fraction >= RING_LEVEL.fullFrom) return 'full';

  return fraction >= RING_LEVEL.redFrom ? 'filling' : 'low';
}

const CIRCUMFERENCE = 2 * Math.PI * RING.radius;
const PERCENT = 100;
const DASH_DECIMALS = 2;

/** Paints an existing ring (from `contextRing`) for new numbers, without replacing the element. */
export function paintContextRing(ring: SVGSVGElement, context: ContextUse | null | undefined): void {
  const fraction = contextFraction(context);
  const fill = ring.querySelector<SVGCircleElement>(`.${CONTEXT_RING_CLASS.fill}`);
  if (!fill) return;

  const arc = fraction > 0 ? Math.max(RING.minimumArc, fraction * CIRCUMFERENCE) : 0;
  setAttributes(fill, {
    [SVG_ATTRIBUTE.strokeDasharray]: `${arc.toFixed(DASH_DECIMALS)} ${CIRCUMFERENCE.toFixed(DASH_DECIMALS)}`,
  });
  ring.style.setProperty(CONTEXT_RING_RED_VARIABLE, `${Math.round(contextRedness(fraction) * PERCENT)}%`);
  const target = ring;
  target.dataset.level = contextRingLevel(fraction);
}

export function contextRing(
  doc: Document,
  context: ContextUse | null | undefined,
  size: number = RING.defaultSizePx,
): SVGSVGElement {
  const circle = (className: string, attributes: Readonly<Record<string, string>> = {}): SVGCircleElement =>
    createSvgElement(doc, 'circle', {
      className,
      attributes: {
        [SVG_ATTRIBUTE.cx]: RING.center,
        [SVG_ATTRIBUTE.cy]: RING.center,
        [SVG_ATTRIBUTE.r]: RING.radius,
        [SVG_ATTRIBUTE.fill]: 'none',
        [SVG_ATTRIBUTE.strokeWidth]: RING.strokeWidth,
        ...attributes,
      },
    });
  const ring = createSvgElement(doc, 'svg', {
    className: CONTEXT_RING_CLASS.ring,
    attributes: {
      [SVG_ATTRIBUTE.viewBox]: RING.viewBox,
      [SVG_ATTRIBUTE.width]: size,
      [SVG_ATTRIBUTE.height]: size,
      [SVG_ATTRIBUTE.ariaHidden]: 'true',
    },
    children: [
      circle(CONTEXT_RING_CLASS.track),
      // Starts at twelve o'clock and fills clockwise.
      circle(CONTEXT_RING_CLASS.fill, {
        [SVG_ATTRIBUTE.transform]: RING.startAtTop,
        [SVG_ATTRIBUTE.strokeLinecap]: 'round',
      }),
    ],
  });
  paintContextRing(ring, context);
  return ring;
}
