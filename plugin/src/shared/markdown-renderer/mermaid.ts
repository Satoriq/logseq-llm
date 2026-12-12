import type { RenderContext } from './types';

/**
 * A deliberately small, dependency-free Mermaid preview. Mermaid itself is a very large language;
 * this handles the common flowchart and sequence forms and leaves everything else as readable
 * source in the caller. All model text remains text nodes inside an SVG—never SVG/HTML markup.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_FLOW_NODES = 80;
const MAX_FLOW_EDGES = 120;
const MAX_SEQUENCE_ACTORS = 40;
const MAX_SEQUENCE_MESSAGES = 100;
let nextDiagramId = 0;

type FlowDirection = 'TB' | 'TD' | 'BT' | 'LR' | 'RL';
type FlowShape = 'box' | 'round' | 'diamond' | 'circle';
type FlowNode = { id: string; label: string; shape: FlowShape; lines: string[]; width: number; height: number; x: number; y: number };
type FlowEdge = { from: string; to: string; label: string; dashed: boolean };
type SequenceActor = { id: string; label: string };
type SequenceMessage = { from: string; to: string; label: string; dashed: boolean };

function svg<K extends keyof SVGElementTagNameMap>(doc: Document, tag: K, className?: string): SVGElementTagNameMap[K] {
  const element = doc.createElementNS(SVG_NS, tag) as SVGElementTagNameMap[K];
  if (className) element.setAttribute('class', className);
  return element;
}

function cleanLabel(value: string): string {
  return value
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/<br\s*\/?\s*>/giu, ' ')
    .replace(/\s+/gu, ' ')
    .slice(0, 180);
}

function labelLines(label: string, maxLength = 25): string[] {
  const words = cleanLabel(label).split(' ').filter(Boolean);
  if (words.length === 0) return [''];
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const next = current === '' ? word : `${current} ${word}`;
    if (current !== '' && next.length > maxLength) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current !== '') lines.push(current);
  return lines.slice(0, 3);
}

function svgText(doc: Document, parent: SVGElement, lines: readonly string[], x: number, y: number, className: string, lineHeight = 15): void {
  const text = svg(doc, 'text', className);
  text.setAttribute('x', String(x));
  text.setAttribute('y', String(y - ((lines.length - 1) * lineHeight) / 2));
  text.setAttribute('text-anchor', 'middle');
  text.setAttribute('dominant-baseline', 'middle');
  lines.forEach((line, index) => {
    const row = svg(doc, 'tspan');
    row.setAttribute('x', String(x));
    row.setAttribute('dy', index === 0 ? '0' : String(lineHeight));
    row.textContent = line;
    text.appendChild(row);
  });
  parent.appendChild(text);
}

function flowNode(raw: string, nodes: Map<string, FlowNode>): FlowNode | null {
  const source = raw.trim().replace(/:::[A-Za-z0-9_-]+$/u, '');
  const match = /^([A-Za-z0-9_-]+)(?:\(\((.*?)\)\)|\[(.*?)\]|\{(.*?)\}|\((.*?)\))?$/u.exec(source);
  if (!match) return null;
  const id = match[1] as string;
  const label = cleanLabel(match[2] ?? match[3] ?? match[4] ?? match[5] ?? id);
  const shape: FlowShape = match[2] !== undefined ? 'circle' : match[4] !== undefined ? 'diamond' : match[5] !== undefined ? 'round' : 'box';
  const existing = nodes.get(id);
  if (existing) {
    if (existing.label === existing.id && label !== id) {
      existing.label = label;
      existing.shape = shape;
      existing.lines = labelLines(label);
      existing.width = Math.min(240, Math.max(96, Math.max(...existing.lines.map((line) => line.length)) * 7.1 + 30));
      existing.height = Math.max(38, existing.lines.length * 15 + 22);
    }
    return existing;
  }
  const lines = labelLines(label);
  const node: FlowNode = {
    id,
    label,
    shape,
    lines,
    width: Math.min(240, Math.max(96, Math.max(...lines.map((line) => line.length)) * 7.1 + 30)),
    height: Math.max(38, lines.length * 15 + 22),
    x: 0,
    y: 0,
  };
  nodes.set(id, node);
  return node;
}

function parseFlowchart(source: string): { direction: FlowDirection; nodes: Map<string, FlowNode>; edges: FlowEdge[] } | null {
  const lines = source.replace(/\r\n?/gu, '\n').split('\n').flatMap((line) => line.split(';'));
  const header = lines.find((line) => /^\s*(?:flowchart|graph)\s+(?:TB|TD|BT|LR|RL)\b/iu.test(line));
  const directionMatch = header && /^\s*(?:flowchart|graph)\s+(TB|TD|BT|LR|RL)\b/iu.exec(header);
  if (!directionMatch) return null;
  const direction = (directionMatch[1] ?? 'TD').toUpperCase() as FlowDirection;
  const nodes = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('%%') || /^(?:flowchart|graph)\b/iu.test(line) || /^(?:subgraph|end|classDef|class|style|linkStyle|click)\b/iu.test(line)) continue;
    const edge = /^(.*?)\s*(-->|==>|-\.->)(?:\|([^|]*)\|)?\s*(.*?)$/u.exec(line);
    if (!edge) continue;
    const from = flowNode(edge[1] ?? '', nodes);
    const to = flowNode(edge[4] ?? '', nodes);
    if (!from || !to || from.id === to.id) continue;
    if (nodes.size > MAX_FLOW_NODES || edges.length >= MAX_FLOW_EDGES) return null;
    edges.push({ from: from.id, to: to.id, label: cleanLabel(edge[3] ?? ''), dashed: (edge[2] ?? '').includes('.') });
  }
  return edges.length > 0 ? { direction, nodes, edges } : null;
}

function levelNodes(nodes: readonly FlowNode[], edges: readonly FlowEdge[]): Map<string, number> {
  const incoming = new Map(nodes.map((node) => [node.id, 0]));
  const outgoing = new Map<string, FlowEdge[]>();
  for (const edge of edges) {
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge);
    outgoing.set(edge.from, list);
  }
  const levels = new Map<string, number>();
  const queue = nodes.filter((node) => (incoming.get(node.id) ?? 0) === 0).map((node) => node.id);
  for (const id of queue) levels.set(id, 0);
  while (queue.length > 0) {
    const id = queue.shift() as string;
    const level = levels.get(id) ?? 0;
    for (const edge of outgoing.get(id) ?? []) {
      levels.set(edge.to, Math.max(levels.get(edge.to) ?? 0, level + 1));
      const rest = (incoming.get(edge.to) ?? 1) - 1;
      incoming.set(edge.to, rest);
      if (rest === 0) queue.push(edge.to);
    }
  }
  for (const node of nodes) if (!levels.has(node.id)) levels.set(node.id, 0);
  return levels;
}

function edgePoint(node: FlowNode, toward: FlowNode): { x: number; y: number } {
  const dx = toward.x - node.x;
  const dy = toward.y - node.y;
  const scale = 1 / Math.max(Math.abs(dx) / Math.max(node.width / 2, 1), Math.abs(dy) / Math.max(node.height / 2, 1), 1);
  return { x: node.x + dx * scale, y: node.y + dy * scale };
}

function renderFlowchart(context: RenderContext, source: string): HTMLElement | null {
  const parsed = parseFlowchart(source);
  if (!parsed) return null;
  const nodes = [...parsed.nodes.values()];
  const levels = levelNodes(nodes, parsed.edges);
  const groups = new Map<number, FlowNode[]>();
  for (const node of nodes) {
    const level = levels.get(node.id) ?? 0;
    const group = groups.get(level) ?? [];
    group.push(node);
    groups.set(level, group);
  }
  const levelCount = Math.max(...groups.keys()) + 1;
  const maxAcross = Math.max(...[...groups.values()].map((group) => group.length));
  const horizontal = parsed.direction === 'LR' || parsed.direction === 'RL';
  const width = horizontal ? Math.max(300, 100 + levelCount * 190) : Math.max(300, 80 + maxAcross * 190);
  const height = horizontal ? Math.max(130, 80 + maxAcross * 100) : Math.max(130, 80 + levelCount * 112);
  for (const [level, group] of groups) {
    group.forEach((node, index) => {
      if (horizontal) {
        node.x = 95 + level * 190;
        node.y = 48 + (index + 0.5) * ((height - 70) / group.length);
      } else {
        node.x = 40 + (index + 0.5) * ((width - 80) / group.length);
        node.y = 52 + level * 112;
      }
      if (parsed.direction === 'BT') node.y = height - node.y;
      if (parsed.direction === 'RL') node.x = width - node.x;
    });
  }

  const figure = context.doc.createElement('figure');
  figure.className = 'lsai-mermaid';
  const diagramId = `lsai-mermaid-arrow-${nextDiagramId++}`;
  const diagram = svg(context.doc, 'svg', 'lsai-mermaid-svg');
  diagram.setAttribute('viewBox', `0 0 ${width} ${height}`);
  diagram.setAttribute('width', String(width));
  diagram.setAttribute('height', String(height));
  diagram.setAttribute('role', 'img');
  diagram.setAttribute('aria-label', 'Mermaid flowchart');
  const title = svg(context.doc, 'title');
  title.textContent = 'Mermaid flowchart';
  diagram.appendChild(title);
  const defs = svg(context.doc, 'defs');
  const marker = svg(context.doc, 'marker');
  marker.setAttribute('id', diagramId);
  marker.setAttribute('viewBox', '0 0 10 10');
  marker.setAttribute('refX', '8');
  marker.setAttribute('refY', '5');
  marker.setAttribute('markerWidth', '6');
  marker.setAttribute('markerHeight', '6');
  marker.setAttribute('orient', 'auto-start-reverse');
  const arrow = svg(context.doc, 'path', 'lsai-mermaid-arrowhead');
  arrow.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
  marker.appendChild(arrow);
  defs.appendChild(marker);
  diagram.appendChild(defs);

  for (const edge of parsed.edges) {
    const from = parsed.nodes.get(edge.from) as FlowNode;
    const to = parsed.nodes.get(edge.to) as FlowNode;
    const start = edgePoint(from, to);
    const end = edgePoint(to, from);
    const line = svg(context.doc, 'line', 'lsai-mermaid-edge');
    line.setAttribute('x1', String(start.x));
    line.setAttribute('y1', String(start.y));
    line.setAttribute('x2', String(end.x));
    line.setAttribute('y2', String(end.y));
    line.setAttribute('marker-end', `url(#${diagramId})`);
    if (edge.dashed) line.setAttribute('stroke-dasharray', '5 4');
    diagram.appendChild(line);
    if (edge.label !== '') svgText(context.doc, diagram, labelLines(edge.label, 18), (start.x + end.x) / 2, (start.y + end.y) / 2 - 9, 'lsai-mermaid-edge-label', 13);
  }

  for (const node of nodes) {
    if (node.shape === 'diamond') {
      const shape = svg(context.doc, 'polygon', 'lsai-mermaid-node');
      shape.setAttribute('points', `${node.x},${node.y - node.height / 2 - 4} ${node.x + node.width / 2 + 6},${node.y} ${node.x},${node.y + node.height / 2 + 4} ${node.x - node.width / 2 - 6},${node.y}`);
      diagram.appendChild(shape);
    } else if (node.shape === 'circle') {
      const shape = svg(context.doc, 'ellipse', 'lsai-mermaid-node');
      shape.setAttribute('cx', String(node.x));
      shape.setAttribute('cy', String(node.y));
      shape.setAttribute('rx', String(node.width / 2));
      shape.setAttribute('ry', String(node.height / 2));
      diagram.appendChild(shape);
    } else {
      const shape = svg(context.doc, 'rect', 'lsai-mermaid-node');
      shape.setAttribute('x', String(node.x - node.width / 2));
      shape.setAttribute('y', String(node.y - node.height / 2));
      shape.setAttribute('width', String(node.width));
      shape.setAttribute('height', String(node.height));
      shape.setAttribute('rx', node.shape === 'round' ? '18' : '6');
      diagram.appendChild(shape);
    }
    svgText(context.doc, diagram, node.lines, node.x, node.y, 'lsai-mermaid-label');
  }
  figure.appendChild(diagram);
  return figure;
}

function parseSequence(source: string): { actors: SequenceActor[]; messages: SequenceMessage[] } | null {
  const lines = source.replace(/\r\n?/gu, '\n').split('\n');
  if (!lines.some((line) => /^\s*sequenceDiagram\b/iu.test(line))) return null;
  const actors = new Map<string, SequenceActor>();
  const messages: SequenceMessage[] = [];
  const actor = (id: string, label = id): void => {
    if (!actors.has(id)) actors.set(id, { id, label: cleanLabel(label) });
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('%%') || /^sequenceDiagram\b/iu.test(line)) continue;
    const participant = /^(?:participant|actor)\s+([A-Za-z0-9_-]+)(?:\s+as\s+(.+))?$/iu.exec(line);
    if (participant) {
      actor(participant[1] as string, participant[2] ?? (participant[1] as string));
      continue;
    }
    const message = /^([A-Za-z0-9_-]+)\s*(-{1,2}>{1,2})\s*([A-Za-z0-9_-]+)\s*:\s*(.+)$/u.exec(line);
    if (!message) continue;
    actor(message[1] as string);
    actor(message[3] as string);
    if (actors.size > MAX_SEQUENCE_ACTORS || messages.length >= MAX_SEQUENCE_MESSAGES) return null;
    messages.push({ from: message[1] as string, to: message[3] as string, label: cleanLabel(message[4] ?? ''), dashed: (message[2] ?? '').startsWith('--') });
  }
  return messages.length > 0 ? { actors: [...actors.values()], messages } : null;
}

function renderSequence(context: RenderContext, source: string): HTMLElement | null {
  const parsed = parseSequence(source);
  if (!parsed) return null;
  const width = Math.max(320, 80 + parsed.actors.length * 170);
  const height = 120 + parsed.messages.length * 58;
  const xFor = (index: number): number => 80 + index * ((width - 160) / Math.max(parsed.actors.length - 1, 1));
  const locations = new Map(parsed.actors.map((actor, index) => [actor.id, xFor(index)]));
  const figure = context.doc.createElement('figure');
  figure.className = 'lsai-mermaid';
  const diagramId = `lsai-mermaid-arrow-${nextDiagramId++}`;
  const diagram = svg(context.doc, 'svg', 'lsai-mermaid-svg');
  diagram.setAttribute('viewBox', `0 0 ${width} ${height}`);
  diagram.setAttribute('width', String(width));
  diagram.setAttribute('height', String(height));
  diagram.setAttribute('role', 'img');
  diagram.setAttribute('aria-label', 'Mermaid sequence diagram');
  const title = svg(context.doc, 'title');
  title.textContent = 'Mermaid sequence diagram';
  diagram.appendChild(title);
  const defs = svg(context.doc, 'defs');
  const marker = svg(context.doc, 'marker');
  marker.setAttribute('id', diagramId);
  marker.setAttribute('viewBox', '0 0 10 10');
  marker.setAttribute('refX', '8');
  marker.setAttribute('refY', '5');
  marker.setAttribute('markerWidth', '6');
  marker.setAttribute('markerHeight', '6');
  marker.setAttribute('orient', 'auto-start-reverse');
  const arrow = svg(context.doc, 'path', 'lsai-mermaid-arrowhead');
  arrow.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
  marker.appendChild(arrow);
  defs.appendChild(marker);
  diagram.appendChild(defs);
  for (const [index, actor] of parsed.actors.entries()) {
    const x = xFor(index);
    const lifeline = svg(context.doc, 'line', 'lsai-mermaid-lifeline');
    lifeline.setAttribute('x1', String(x));
    lifeline.setAttribute('y1', '46');
    lifeline.setAttribute('x2', String(x));
    lifeline.setAttribute('y2', String(height - 22));
    diagram.appendChild(lifeline);
    const label = labelLines(actor.label, 18);
    const actorWidth = Math.min(142, Math.max(70, Math.max(...label.map((line) => line.length)) * 7 + 22));
    const box = svg(context.doc, 'rect', 'lsai-mermaid-node');
    box.setAttribute('x', String(x - actorWidth / 2));
    box.setAttribute('y', '10');
    box.setAttribute('width', String(actorWidth));
    box.setAttribute('height', '30');
    box.setAttribute('rx', '6');
    diagram.appendChild(box);
    svgText(context.doc, diagram, label.slice(0, 1), x, 25, 'lsai-mermaid-label');
  }
  parsed.messages.forEach((message, index) => {
    const from = locations.get(message.from) as number;
    const to = locations.get(message.to) as number;
    const y = 76 + index * 58;
    if (from === to) {
      const loop = svg(context.doc, 'path', 'lsai-mermaid-edge');
      loop.setAttribute('d', `M ${from} ${y} h 32 v 22 h -32`);
      loop.setAttribute('fill', 'none');
      loop.setAttribute('marker-end', `url(#${diagramId})`);
      if (message.dashed) loop.setAttribute('stroke-dasharray', '5 4');
      diagram.appendChild(loop);
      svgText(context.doc, diagram, labelLines(message.label, 22), from + 18, y - 10, 'lsai-mermaid-edge-label', 13);
      return;
    }
    const line = svg(context.doc, 'line', 'lsai-mermaid-edge');
    line.setAttribute('x1', String(from));
    line.setAttribute('y1', String(y));
    line.setAttribute('x2', String(to));
    line.setAttribute('y2', String(y));
    line.setAttribute('marker-end', `url(#${diagramId})`);
    if (message.dashed) line.setAttribute('stroke-dasharray', '5 4');
    diagram.appendChild(line);
    svgText(context.doc, diagram, labelLines(message.label, 24), (from + to) / 2, y - 10, 'lsai-mermaid-edge-label', 13);
  });
  figure.appendChild(diagram);
  return figure;
}

/** Renders common Mermaid flowcharts and sequence diagrams, or returns null for raw-source fallback. */
export function renderMermaid(context: RenderContext, source: string): HTMLElement | null {
  return renderFlowchart(context, source) ?? renderSequence(context, source);
}
