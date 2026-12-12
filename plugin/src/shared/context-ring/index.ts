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
  return Math.max(0, Math.min(1, (fraction - 0.5) / 0.4));
}

const RADIUS = 6;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** Paints an existing ring (from `contextRing`) for new numbers, without replacing the element. */
export function paintContextRing(ring: SVGSVGElement, context: ContextUse | null | undefined): void {
  const fraction = contextFraction(context);
  const fill = ring.querySelector<SVGCircleElement>('.lsai-ring-fill');
  if (!fill) return;
  // A visible sliver for any use at all, so a used chat never looks empty.
  const length = fraction > 0 ? Math.max(0.6, fraction * CIRCUMFERENCE) : 0;
  fill.setAttribute('stroke-dasharray', `${length.toFixed(2)} ${CIRCUMFERENCE.toFixed(2)}`);
  ring.style.setProperty('--lsai-ring-red', `${Math.round(contextRedness(fraction) * 100)}%`);
  ring.dataset.level = fraction >= 0.9 ? 'full' : fraction >= 0.5 ? 'filling' : 'low';
}

export function contextRing(doc: Document, context: ContextUse | null | undefined, size = 14): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const ring = doc.createElementNS(ns, 'svg');
  ring.setAttribute('viewBox', '0 0 16 16');
  ring.setAttribute('width', String(size));
  ring.setAttribute('height', String(size));
  ring.setAttribute('aria-hidden', 'true');
  ring.classList.add('lsai-ring');
  const track = doc.createElementNS(ns, 'circle');
  const fill = doc.createElementNS(ns, 'circle');
  for (const circle of [track, fill]) {
    circle.setAttribute('cx', '8');
    circle.setAttribute('cy', '8');
    circle.setAttribute('r', String(RADIUS));
    circle.setAttribute('fill', 'none');
    circle.setAttribute('stroke-width', '2.4');
  }
  track.classList.add('lsai-ring-track');
  fill.classList.add('lsai-ring-fill');
  // Start at twelve o'clock and fill clockwise.
  fill.setAttribute('transform', 'rotate(-90 8 8)');
  fill.setAttribute('stroke-linecap', 'round');
  ring.append(track, fill);
  paintContextRing(ring, context);
  return ring;
}
