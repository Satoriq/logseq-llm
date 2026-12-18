import { setAttributes, setChildren } from './element.ts';
import type { AttributeValue, ElementChildren } from './element.ts';

export const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

export const SVG_ATTRIBUTE = {
  id: 'id',
  className: 'class',
  viewBox: 'viewBox',
  width: 'width',
  height: 'height',
  fill: 'fill',
  stroke: 'stroke',
  strokeWidth: 'stroke-width',
  strokeLinecap: 'stroke-linecap',
  strokeLinejoin: 'stroke-linejoin',
  strokeDasharray: 'stroke-dasharray',
  transform: 'transform',
  ariaHidden: 'aria-hidden',
  d: 'd',
  x: 'x',
  y: 'y',
  dy: 'dy',
  x1: 'x1',
  y1: 'y1',
  x2: 'x2',
  y2: 'y2',
  cx: 'cx',
  cy: 'cy',
  r: 'r',
  rx: 'rx',
  ry: 'ry',
  points: 'points',
  textAnchor: 'text-anchor',
  dominantBaseline: 'dominant-baseline',
  refX: 'refX',
  refY: 'refY',
  markerWidth: 'markerWidth',
  markerHeight: 'markerHeight',
  markerEnd: 'marker-end',
  orient: 'orient',
} as const;

export type SvgElementOptions = {
  className?: string;
  text?: string;
  attributes?: Readonly<Record<string, AttributeValue>>;
  children?: ElementChildren;
};

/** Creates an SVG element with inert attributes only, like `createElement` for HTML. */
export function createSvgElement<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  options: SvgElementOptions = {},
): SVGElementTagNameMap[K] {
  const element = doc.createElementNS(SVG_NAMESPACE, tag) as SVGElementTagNameMap[K];
  if (options.className) setAttributes(element, { [SVG_ATTRIBUTE.className]: options.className });
  if (options.text !== undefined) element.textContent = options.text;
  if (options.attributes) setAttributes(element, options.attributes);
  if (options.children) setChildren(element, options.children);

  return element;
}
