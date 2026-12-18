import { createElement, DOM_ATTRIBUTE } from '../dom/element.ts';
import type { AttributeValue } from '../dom/element.ts';
import { createSvgElement, SVG_ATTRIBUTE } from '../dom/svg.ts';
import {
  ARROW_MARKER,
  arrowMarkerId,
  CORNER_RADIUS,
  EDGE_DASHES,
  LABEL_TEXT,
  MERMAID_CLASS,
} from './mermaid-constants.ts';
import { WHITESPACE_RUN } from '../../../../core/src/shared/text-patterns.ts';

const SURROUNDING_QUOTES = /^['"]|['"]$/g;
const HTML_LINE_BREAK = /<br\s*\/?\s*>/giu;

export type Point = { x: number; y: number };

/** `markerId` names the arrowhead that this diagram's edges end with. */
export type DiagramFrame = { figure: HTMLElement; diagram: SVGSVGElement; markerId: string };

type EdgeStyle = { markerId: string; dashed: boolean };
type NodeBox = { center: Point; width: number; height: number; cornerRadius?: number };

let nextDiagramId = 0;

function createArrowMarkerId(): string {
  return arrowMarkerId(nextDiagramId++);
}

function createArrowMarker(doc: Document, markerId: string): SVGMarkerElement {
  const arrowhead = createSvgElement(doc, 'path', {
    className: MERMAID_CLASS.arrowhead,
    attributes: { [SVG_ATTRIBUTE.d]: ARROW_MARKER.path },
  });
  return createSvgElement(doc, 'marker', {
    attributes: {
      [SVG_ATTRIBUTE.id]: markerId,
      [SVG_ATTRIBUTE.viewBox]: ARROW_MARKER.viewBox,
      [SVG_ATTRIBUTE.refX]: ARROW_MARKER.refX,
      [SVG_ATTRIBUTE.refY]: ARROW_MARKER.refY,
      [SVG_ATTRIBUTE.markerWidth]: ARROW_MARKER.size,
      [SVG_ATTRIBUTE.markerHeight]: ARROW_MARKER.size,
      [SVG_ATTRIBUTE.orient]: ARROW_MARKER.orient,
    },
    children: [arrowhead],
  });
}

/** An empty, labelled diagram in its figure; callers append the edges and nodes to `diagram`. */
export function createDiagramFrame(
  doc: Document,
  { name, width, height }: { name: string; width: number; height: number },
): DiagramFrame {
  const markerId = createArrowMarkerId();
  const diagram = createSvgElement(doc, 'svg', {
    className: MERMAID_CLASS.diagram,
    attributes: {
      [SVG_ATTRIBUTE.viewBox]: `0 0 ${width} ${height}`,
      [SVG_ATTRIBUTE.width]: width,
      [SVG_ATTRIBUTE.height]: height,
      [DOM_ATTRIBUTE.role]: 'img',
      [DOM_ATTRIBUTE.ariaLabel]: name,
    },
    children: [
      createSvgElement(doc, 'title', { text: name }),
      createSvgElement(doc, 'defs', { children: [createArrowMarker(doc, markerId)] }),
    ],
  });
  const figure = createElement(doc, 'figure', { className: MERMAID_CLASS.figure, children: [diagram] });
  return { figure, diagram, markerId };
}

export function edgeAttributes({ markerId, dashed }: EdgeStyle): Record<string, AttributeValue> {
  return {
    [SVG_ATTRIBUTE.markerEnd]: `url(#${markerId})`,
    [SVG_ATTRIBUTE.strokeDasharray]: dashed ? EDGE_DASHES : null,
  };
}

export function createEdgeLine(
  doc: Document,
  { start, end, ...style }: EdgeStyle & { start: Point; end: Point },
): SVGLineElement {
  return createSvgElement(doc, 'line', {
    className: MERMAID_CLASS.edge,
    attributes: {
      [SVG_ATTRIBUTE.x1]: start.x,
      [SVG_ATTRIBUTE.y1]: start.y,
      [SVG_ATTRIBUTE.x2]: end.x,
      [SVG_ATTRIBUTE.y2]: end.y,
      ...edgeAttributes(style),
    },
  });
}

export function createNodeBox(
  doc: Document,
  { center, width, height, cornerRadius = CORNER_RADIUS.box }: NodeBox,
): SVGRectElement {
  return createSvgElement(doc, 'rect', {
    className: MERMAID_CLASS.node,
    attributes: {
      [SVG_ATTRIBUTE.x]: center.x - width / 2,
      [SVG_ATTRIBUTE.y]: center.y - height / 2,
      [SVG_ATTRIBUTE.width]: width,
      [SVG_ATTRIBUTE.height]: height,
      [SVG_ATTRIBUTE.rx]: cornerRadius,
    },
  });
}

export function cleanLabel(value: string): string {
  return value
    .trim()
    .replace(SURROUNDING_QUOTES, '')
    .replace(HTML_LINE_BREAK, ' ')
    .replace(WHITESPACE_RUN, ' ')
    .slice(0, LABEL_TEXT.maxChars);
}

export function labelLines(label: string, maxLength: number = LABEL_TEXT.charsPerLine): string[] {
  const words = cleanLabel(label).split(' ').filter(Boolean);
  if (words.length === 0) return [''];

  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current === '' ? word : `${current} ${word}`;

    if (current !== '' && candidate.length > maxLength) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }

  if (current !== '') lines.push(current);

  return lines.slice(0, LABEL_TEXT.maxLines);
}

export function longestLine(lines: readonly string[]): number {
  return Math.max(...lines.map((line) => line.length));
}

type TextPlacement = { center: Point; className: string; lineHeight?: number };

export function createSvgText(
  doc: Document,
  lines: readonly string[],
  { center, className, lineHeight = LABEL_TEXT.lineHeight }: TextPlacement,
): SVGTextElement {
  const rows = lines.map((line, index) =>
    createSvgElement(doc, 'tspan', {
      text: line,
      attributes: { [SVG_ATTRIBUTE.x]: center.x, [SVG_ATTRIBUTE.dy]: index === 0 ? 0 : lineHeight },
    }),
  );
  return createSvgElement(doc, 'text', {
    className,
    attributes: {
      [SVG_ATTRIBUTE.x]: center.x,
      [SVG_ATTRIBUTE.y]: center.y - ((lines.length - 1) * lineHeight) / 2,
      [SVG_ATTRIBUTE.textAnchor]: 'middle',
      [SVG_ATTRIBUTE.dominantBaseline]: 'middle',
    },
    children: rows,
  });
}
