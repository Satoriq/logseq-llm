import { createSvgElement, SVG_ATTRIBUTE } from '../dom/svg.ts';
import {
  EDGE_LABEL_TEXT,
  MERMAID_CLASS,
  MERMAID_TEXT,
  SEQUENCE_ACTOR,
  SEQUENCE_LABEL,
  SEQUENCE_LAYOUT,
  selfMessagePath,
} from './mermaid-constants.ts';
import {
  cleanLabel,
  createDiagramFrame,
  createEdgeLine,
  createNodeBox,
  edgeAttributes,
  labelLines,
  longestLine,
  createSvgText,
} from './mermaid-svg.ts';
import type { RenderContext } from './types';
import { CARRIAGE_RETURN_LINE_BREAK } from '../../../../core/src/shared/text-patterns.ts';

const SEQUENCE_HEADER_LINE = /^\s*sequenceDiagram\b/iu;
const PARTICIPANT = /^(?:participant|actor)\s+([A-Za-z0-9_-]+)(?:\s+as\s+(.+))?$/iu;
const MESSAGE = /^([A-Za-z0-9_-]+)\s*(-{1,2}>{1,2})\s*([A-Za-z0-9_-]+)\s*:\s*(.+)$/u;

const MAX_SEQUENCE_ACTORS = 40;
const MAX_SEQUENCE_MESSAGES = 100;

type SequenceActor = { id: string; label: string };
type SequenceMessage = { from: string; to: string; label: string; dashed: boolean };

type Sequence = { actors: SequenceActor[]; messages: SequenceMessage[] };

function parseParticipant(line: string): SequenceActor | null {
  const match = PARTICIPANT.exec(line);
  if (!match) return null;

  const id = match[1] as string;
  return { id, label: cleanLabel(match[2] ?? id) };
}

function parseSequenceMessage(line: string): SequenceMessage | null {
  const match = MESSAGE.exec(line);
  if (!match) return null;

  const [, from = '', arrow = '', to = '', label = ''] = match;
  return { from, to, label: cleanLabel(label), dashed: arrow.startsWith('--') };
}

/** The first mention names the actor. */
function addActor(actors: Map<string, SequenceActor>, actor: SequenceActor): void {
  if (!actors.has(actor.id)) actors.set(actor.id, actor);
}

function parseSequence(source: string): Sequence | null {
  const lines = source.replace(CARRIAGE_RETURN_LINE_BREAK, '\n').split('\n');
  if (!lines.some((line) => SEQUENCE_HEADER_LINE.test(line))) return null;

  const actors = new Map<string, SequenceActor>();
  const messages: SequenceMessage[] = [];

  for (const line of lines.map((rawLine) => rawLine.trim())) {
    const participant = parseParticipant(line);
    const message = participant ? null : parseSequenceMessage(line);
    if (participant) addActor(actors, participant);
    if (!message) continue;

    for (const id of [message.from, message.to]) addActor(actors, { id, label: cleanLabel(id) });
    if (actors.size > MAX_SEQUENCE_ACTORS || messages.length >= MAX_SEQUENCE_MESSAGES) return null;

    messages.push(message);
  }

  return messages.length > 0 ? { actors: [...actors.values()], messages } : null;
}

/** An actor's lifeline with its labelled box on top. */
function createActor(
  doc: Document,
  label: string,
  { x, diagramHeight }: { x: number; diagramHeight: number },
): SVGElement[] {
  const lifeline = createSvgElement(doc, 'line', {
    className: MERMAID_CLASS.lifeline,
    attributes: {
      [SVG_ATTRIBUTE.x1]: x,
      [SVG_ATTRIBUTE.y1]: SEQUENCE_LAYOUT.lifelineTop,
      [SVG_ATTRIBUTE.x2]: x,
      [SVG_ATTRIBUTE.y2]: diagramHeight - SEQUENCE_LAYOUT.lifelineBottomInset,
    },
  });
  const lines = labelLines(label, SEQUENCE_ACTOR.charsPerLine);
  const textWidth = longestLine(lines) * SEQUENCE_ACTOR.charWidth + SEQUENCE_ACTOR.paddingX;
  const box = createNodeBox(doc, {
    center: { x, y: SEQUENCE_ACTOR.boxY + SEQUENCE_ACTOR.boxHeight / 2 },
    width: Math.min(SEQUENCE_ACTOR.maxWidth, Math.max(SEQUENCE_ACTOR.minWidth, textWidth)),
    height: SEQUENCE_ACTOR.boxHeight,
  });
  const text = createSvgText(doc, lines.slice(0, 1), {
    center: { x, y: SEQUENCE_ACTOR.labelY },
    className: MERMAID_CLASS.label,
  });
  return [lifeline, box, text];
}

/** `from` and `to` are the actors' x positions. */
type MessagePlacement = { from: number; to: number; y: number; markerId: string };

function createSelfMessage(doc: Document, message: SequenceMessage, placement: MessagePlacement): SVGElement[] {
  const { from, y, markerId } = placement;
  const loop = createSvgElement(doc, 'path', {
    className: MERMAID_CLASS.edge,
    attributes: {
      [SVG_ATTRIBUTE.d]: selfMessagePath(from, y),
      [SVG_ATTRIBUTE.fill]: 'none',
      ...edgeAttributes({ markerId, dashed: message.dashed }),
    },
  });
  const label = createSvgText(doc, labelLines(message.label, SEQUENCE_LABEL.selfCharsPerLine), {
    center: { x: from + SEQUENCE_LABEL.selfOffsetX, y: y - SEQUENCE_LABEL.offsetY },
    className: MERMAID_CLASS.edgeLabel,
    lineHeight: EDGE_LABEL_TEXT.lineHeight,
  });
  return [loop, label];
}

function createMessage(doc: Document, message: SequenceMessage, placement: MessagePlacement): SVGElement[] {
  const { from, to, y, markerId } = placement;
  const line = createEdgeLine(doc, {
    start: { x: from, y },
    end: { x: to, y },
    markerId,
    dashed: message.dashed,
  });
  const label = createSvgText(doc, labelLines(message.label, SEQUENCE_LABEL.charsPerLine), {
    center: { x: (from + to) / 2, y: y - SEQUENCE_LABEL.offsetY },
    className: MERMAID_CLASS.edgeLabel,
    lineHeight: EDGE_LABEL_TEXT.lineHeight,
  });
  return [line, label];
}

export function renderSequence(context: RenderContext, source: string): HTMLElement | null {
  const sequence = parseSequence(source);
  if (!sequence) return null;

  const { doc } = context;
  const { marginX, messageSpacing } = SEQUENCE_LAYOUT;
  const width = Math.max(SEQUENCE_LAYOUT.minWidth, marginX + sequence.actors.length * SEQUENCE_LAYOUT.actorSpacing);
  const height = SEQUENCE_LAYOUT.baseHeight + sequence.messages.length * messageSpacing;
  const actorGap = (width - marginX * 2) / Math.max(sequence.actors.length - 1, 1);
  const locations = new Map(sequence.actors.map((actor, index) => [actor.id, marginX + index * actorGap]));
  const { figure, diagram, markerId } = createDiagramFrame(doc, { name: MERMAID_TEXT.sequence, width, height });

  for (const actor of sequence.actors) {
    diagram.append(...createActor(doc, actor.label, { x: locations.get(actor.id) as number, diagramHeight: height }));
  }

  for (const [index, message] of sequence.messages.entries()) {
    const placement = {
      from: locations.get(message.from) as number,
      to: locations.get(message.to) as number,
      y: SEQUENCE_LAYOUT.firstMessageY + index * messageSpacing,
      markerId,
    };
    const isSelfMessage = placement.from === placement.to;
    diagram.append(...(isSelfMessage ? createSelfMessage : createMessage)(doc, message, placement));
  }

  return figure;
}
