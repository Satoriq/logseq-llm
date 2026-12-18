import { createSvgElement, SVG_ATTRIBUTE } from '../dom/svg.ts';
import {
  CORNER_RADIUS,
  DIAMOND_OVERHANG,
  EDGE_LABEL_TEXT,
  FLOW_MIN_SIZE,
  FLOW_NODE_SIZE,
  HORIZONTAL_FLOW,
  LABEL_TEXT,
  MERMAID_CLASS,
  MERMAID_TEXT,
  VERTICAL_FLOW,
} from './mermaid-constants.ts';
import { renderSequence } from './mermaid-sequence.ts';
import {
  cleanLabel,
  createDiagramFrame,
  createEdgeLine,
  createNodeBox,
  labelLines,
  longestLine,
  createSvgText,
} from './mermaid-svg.ts';
import type { Point } from './mermaid-svg.ts';
import type { RenderContext } from './types';
import { CARRIAGE_RETURN_LINE_BREAK } from '../../../../core/src/shared/text-patterns.ts';

const CLASS_SUFFIX = /:::[A-Za-z0-9_-]+$/u;
const NODE = /^([A-Za-z0-9_-]+)(?:\(\((.*?)\)\)|\[(.*?)\]|\{(.*?)\}|\((.*?)\))?$/u;
const FLOWCHART_HEADER = /^\s*(?:flowchart|graph)\s+(?:TB|TD|BT|LR|RL)\b/iu;
const FLOWCHART_DIRECTION = /^\s*(?:flowchart|graph)\s+(TB|TD|BT|LR|RL)\b/iu;
const FLOWCHART_KEYWORD = /^(?:flowchart|graph)\b/iu;
const IGNORED_STATEMENT = /^(?:subgraph|end|classDef|class|style|linkStyle|click)\b/iu;
const EDGE = /^(.*?)\s*(-->|==>|-\.->)(?:\|([^|]*)\|)?\s*(.*?)$/u;

/**
 * A deliberately small, dependency-free Mermaid preview. Mermaid itself is a very large language;
 * this handles the common flowchart and sequence forms and leaves everything else as readable
 * source in the caller. All model text remains text nodes inside an SVG—never SVG/HTML markup.
 */

/** Nodes sit in the middle of their share of the space. */
const HALF = 0.5;

const MAX_FLOW_NODES = 80;
const MAX_FLOW_EDGES = 120;

type FlowDirection = 'TB' | 'TD' | 'BT' | 'LR' | 'RL';
type FlowShape = 'box' | 'round' | 'diamond' | 'circle';
type FlowNode = {
  id: string;
  label: string;
  shape: FlowShape;
  lines: string[];
  width: number;
  height: number;
  x: number;
  y: number;
};
type FlowEdge = { from: string; to: string; label: string; dashed: boolean };

/** Each bracket style fills its own capture group, so the label that matched names the shape. */
function flowShape(labels: { circle?: string; diamond?: string; round?: string }): FlowShape {
  if (labels.circle !== undefined) return 'circle';
  if (labels.diamond !== undefined) return 'diamond';

  return labels.round === undefined ? 'box' : 'round';
}

function flowNodeSize(lines: readonly string[]): { width: number; height: number } {
  const { minWidth, maxWidth, charWidth, paddingX, minHeight, paddingY } = FLOW_NODE_SIZE;
  return {
    width: Math.min(maxWidth, Math.max(minWidth, longestLine(lines) * charWidth + paddingX)),
    height: Math.max(minHeight, lines.length * LABEL_TEXT.lineHeight + paddingY),
  };
}

function flowNode(raw: string, nodes: Map<string, FlowNode>): FlowNode | null {
  const source = raw.trim().replace(CLASS_SUFFIX, '');
  const match = NODE.exec(source);
  if (!match) return null;

  const [, nodeId, circleLabel, boxLabel, diamondLabel, roundLabel] = match;
  const id = nodeId as string;
  const label = cleanLabel(circleLabel ?? boxLabel ?? diamondLabel ?? roundLabel ?? id);
  const shape = flowShape({ circle: circleLabel, diamond: diamondLabel, round: roundLabel });
  const existing = nodes.get(id);

  if (existing) {
    if (existing.label === existing.id && label !== id) {
      existing.label = label;
      existing.shape = shape;
      existing.lines = labelLines(label);
      Object.assign(existing, flowNodeSize(existing.lines));
    }

    return existing;
  }

  const lines = labelLines(label);
  const node: FlowNode = {
    id,
    label,
    shape,
    lines,
    ...flowNodeSize(lines),
    x: 0,
    y: 0,
  };
  nodes.set(id, node);
  return node;
}

type Flowchart = { direction: FlowDirection; nodes: Map<string, FlowNode>; edges: FlowEdge[] };

function flowDirection(lines: readonly string[]): FlowDirection | null {
  const header = lines.find((line) => FLOWCHART_HEADER.test(line));
  const match = header && FLOWCHART_DIRECTION.exec(header);
  return match ? ((match[1] ?? 'TD').toUpperCase() as FlowDirection) : null;
}

function isIgnoredLine(line: string): boolean {
  return line === '' || line.startsWith('%%') || FLOWCHART_KEYWORD.test(line) || IGNORED_STATEMENT.test(line);
}

/** Reads an edge and adds the nodes it names to `nodes`. */
function flowEdge(line: string, nodes: Map<string, FlowNode>): FlowEdge | null {
  const match = EDGE.exec(line);
  if (!match) return null;

  const [, fromText = '', arrow = '', label = '', toText = ''] = match;
  const from = flowNode(fromText, nodes);
  const to = flowNode(toText, nodes);
  if (!from || !to || from.id === to.id) return null;

  return { from: from.id, to: to.id, label: cleanLabel(label), dashed: arrow.includes('.') };
}

function parseFlowchart(source: string): Flowchart | null {
  const lines = source
    .replace(CARRIAGE_RETURN_LINE_BREAK, '\n')
    .split('\n')
    .flatMap((line) => line.split(';'));
  const direction = flowDirection(lines);
  if (!direction) return null;

  const nodes = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];

  for (const line of lines.map((rawLine) => rawLine.trim())) {
    const edge = isIgnoredLine(line) ? null : flowEdge(line, nodes);
    if (!edge) continue;
    if (nodes.size > MAX_FLOW_NODES || edges.length >= MAX_FLOW_EDGES) return null;

    edges.push(edge);
  }

  return edges.length > 0 ? { direction, nodes, edges } : null;
}

function levelNodes(nodes: readonly FlowNode[], edges: readonly FlowEdge[]): Map<string, number> {
  const incomingCounts = new Map(nodes.map((node) => [node.id, 0]));
  for (const edge of edges) incomingCounts.set(edge.to, (incomingCounts.get(edge.to) as number) + 1);

  const levels = new Map(nodes.map((node) => [node.id, 0]));
  const queue = nodes.map((node) => node.id).filter((id) => incomingCounts.get(id) === 0);

  // The queue grows while it is read: a node joins once every node before it has a level.
  for (const id of queue) {
    for (const edge of edges.filter((candidate) => candidate.from === id)) {
      levels.set(edge.to, Math.max(levels.get(edge.to) as number, (levels.get(id) as number) + 1));
      const remaining = (incomingCounts.get(edge.to) as number) - 1;
      incomingCounts.set(edge.to, remaining);
      if (remaining === 0) queue.push(edge.to);
    }
  }

  return levels;
}

function edgePoint(node: FlowNode, toward: FlowNode): Point {
  const dx = toward.x - node.x;
  const dy = toward.y - node.y;
  const scale =
    1 / Math.max(Math.abs(dx) / Math.max(node.width / 2, 1), Math.abs(dy) / Math.max(node.height / 2, 1), 1);
  return { x: node.x + dx * scale, y: node.y + dy * scale };
}

function diamondPoints({ x, y, width, height }: FlowNode): string {
  const halfWidth = width / 2 + DIAMOND_OVERHANG.x;
  const halfHeight = height / 2 + DIAMOND_OVERHANG.y;
  return `${x},${y - halfHeight} ${x + halfWidth},${y} ${x},${y + halfHeight} ${x - halfWidth},${y}`;
}

function createNodeShape(doc: Document, node: FlowNode): SVGElement {
  if (node.shape === 'diamond') {
    return createSvgElement(doc, 'polygon', {
      className: MERMAID_CLASS.node,
      attributes: { [SVG_ATTRIBUTE.points]: diamondPoints(node) },
    });
  }

  if (node.shape === 'circle') {
    return createSvgElement(doc, 'ellipse', {
      className: MERMAID_CLASS.node,
      attributes: {
        [SVG_ATTRIBUTE.cx]: node.x,
        [SVG_ATTRIBUTE.cy]: node.y,
        [SVG_ATTRIBUTE.rx]: node.width / 2,
        [SVG_ATTRIBUTE.ry]: node.height / 2,
      },
    });
  }

  return createNodeBox(doc, {
    center: node,
    width: node.width,
    height: node.height,
    cornerRadius: CORNER_RADIUS[node.shape],
  });
}

function groupByLevel({ nodes, edges }: Flowchart): Map<number, FlowNode[]> {
  const nodeList = [...nodes.values()];
  const levels = levelNodes(nodeList, edges);
  const groups = new Map<number, FlowNode[]>();

  for (const node of nodeList) {
    const level = levels.get(node.id) as number;
    groups.set(level, [...(groups.get(level) ?? []), node]);
  }

  return groups;
}

type FlowchartLayout = { nodes: Map<string, FlowNode>; width: number; height: number };

/** Sizes the diagram and places each node by its level (along the flow) and its place in that level (across it). */
function layOutFlowchart(flowchart: Flowchart): FlowchartLayout {
  const { direction } = flowchart;
  const groups = groupByLevel(flowchart);
  const isHorizontal = direction === 'LR' || direction === 'RL';
  const layout = isHorizontal ? HORIZONTAL_FLOW : VERTICAL_FLOW;
  const levelCount = Math.max(...groups.keys()) + 1;
  const widestLevel = Math.max(...[...groups.values()].map((group) => group.length));
  const alongFlow = layout.levelMargin + levelCount * layout.levelSpacing;
  const acrossFlow = layout.acrossMargin + widestLevel * layout.acrossSpacing;
  const width = Math.max(FLOW_MIN_SIZE.width, isHorizontal ? alongFlow : acrossFlow);
  const height = Math.max(FLOW_MIN_SIZE.height, isHorizontal ? acrossFlow : alongFlow);
  const acrossSize = (isHorizontal ? height : width) - layout.acrossInset;

  const position = (along: number, across: number): Point => {
    const x = isHorizontal ? along : across;
    const y = isHorizontal ? across : along;
    return { x: direction === 'RL' ? width - x : x, y: direction === 'BT' ? height - y : y };
  };

  const placed = [...groups].flatMap(([level, group]) =>
    group.map((node, index) => {
      const along = layout.firstLevel + level * layout.levelSpacing;
      const across = layout.acrossStart + (index + HALF) * (acrossSize / group.length);
      return { ...node, ...position(along, across) };
    }),
  );
  return { nodes: new Map(placed.map((node) => [node.id, node])), width, height };
}

function createFlowEdge(
  doc: Document,
  edge: FlowEdge,
  { from, to, markerId }: { from: FlowNode; to: FlowNode; markerId: string },
): SVGElement[] {
  const start = edgePoint(from, to);
  const end = edgePoint(to, from);
  const line = createEdgeLine(doc, { start, end, markerId, dashed: edge.dashed });
  if (edge.label === '') return [line];

  const label = createSvgText(doc, labelLines(edge.label, EDGE_LABEL_TEXT.charsPerLine), {
    center: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 - EDGE_LABEL_TEXT.offsetY },
    className: MERMAID_CLASS.edgeLabel,
    lineHeight: EDGE_LABEL_TEXT.lineHeight,
  });
  return [line, label];
}

function renderFlowchart(context: RenderContext, source: string): HTMLElement | null {
  const flowchart = parseFlowchart(source);
  if (!flowchart) return null;

  const { doc } = context;
  const { nodes, width, height } = layOutFlowchart(flowchart);
  const { figure, diagram, markerId } = createDiagramFrame(doc, { name: MERMAID_TEXT.flowchart, width, height });

  for (const edge of flowchart.edges) {
    const ends = { from: nodes.get(edge.from) as FlowNode, to: nodes.get(edge.to) as FlowNode };
    diagram.append(...createFlowEdge(doc, edge, { ...ends, markerId }));
  }

  for (const node of nodes.values()) {
    const label = createSvgText(doc, node.lines, { center: node, className: MERMAID_CLASS.label });
    diagram.append(createNodeShape(doc, node), label);
  }

  return figure;
}

/** Renders common Mermaid flowcharts and sequence diagrams, or returns null for raw-source fallback. */
export function renderMermaid(context: RenderContext, source: string): HTMLElement | null {
  return renderFlowchart(context, source) ?? renderSequence(context, source);
}
