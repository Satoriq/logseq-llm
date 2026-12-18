import type { WarningCode } from './warning-codes.ts';
import type { ApprovalOutcome, ApprovalView } from './approval.ts';
import type { PlanUsage, ProviderEvent } from './provider.ts';
import type { TurnTrace } from '../observability/turn-traces.ts';
import type { Locality } from '../policy/privacy-policy.ts';
import type { RagSource } from '../rag/rag-chunker.ts';

export type { RagSource } from '../rag/rag-chunker.ts';

/**
 * The events a chat's event log carries to a panel: streamed live over SSE or long-poll, and
 * replayed from the chat's stored activity. The Bridge and the browser-local engine both emit
 * them; the panel reads them only after `parseBridgeEvent` (bridge-event-parser.ts) checked them.
 */
export const BRIDGE_EVENT = {
  logHello: 'log.hello',
  logGap: 'log.gap',
  turnQueued: 'turn.queued',
  turnDequeued: 'turn.dequeued',
  turnQueueFailed: 'turn.queue.failed',
  turnStart: 'turn.start',
  turnEnd: 'turn.end',
  turnTimeoutWarning: 'turn.timeout.warning',
  turnTimeoutContinued: 'turn.timeout.continued',
  turnTrace: 'turn.trace',
  modelStart: 'model.start',
  modelFirstToken: 'model.first_token',
  modelEnd: 'model.end',
  ragContext: 'rag.context',
  textDelta: 'text.delta',
  thinkingDelta: 'thinking.delta',
  status: 'status',
  notice: 'notice',
  error: 'error',
  toolStart: 'tool.start',
  toolEnd: 'tool.end',
  toolWaiting: 'tool.waiting',
  planUsage: 'plan.usage',
  approvalRequest: 'approval.request',
  approvalApplying: 'approval.applying',
  approvalProgress: 'approval.progress',
  approvalResolved: 'approval.resolved',
  editorOpenPage: 'editor.open_page',
  editorOpenBlock: 'editor.open_block',
  editorRenamePage: 'editor.rename_page',
  notesSearch: 'notes.search',
  inboxChanged: 'inbox.changed',
} as const;

export type BridgeEventType = (typeof BRIDGE_EVENT)[keyof typeof BRIDGE_EVENT];

export type ModelOperation = 'chat' | 'rag_rerank';

/**
 * What each event's `data` holds. Fields a producer may leave out are optional; the consumer picks
 * its own fallback text. Lifecycle events never fail to parse, so a turn always ends in the panel.
 */
export type BridgeEventPayloads = {
  [BRIDGE_EVENT.logHello]: Record<string, never>;
  [BRIDGE_EVENT.logGap]: Record<string, never>;
  [BRIDGE_EVENT.turnQueued]: {
    id: string;
    text: string;
    provider: string;
    model: string;
    queuedAt?: number;
    position?: number;
  };
  [BRIDGE_EVENT.turnDequeued]: { id: string };
  [BRIDGE_EVENT.turnQueueFailed]: { id: string; message?: string };
  [BRIDGE_EVENT.turnStart]: {
    provider: string;
    model: string;
    effort?: string;
    locality?: Locality;
    web?: boolean;
    /** Set by the browser-local engine. */
    local?: boolean;
  };
  [BRIDGE_EVENT.turnEnd]: {
    stopReason?: string;
    elapsedMs?: number;
    usage?: Record<string, number>;
    fast?: boolean;
  };
  [BRIDGE_EVENT.turnTimeoutWarning]: { elapsedMs: number; remainingMs: number; timeoutMs: number };
  [BRIDGE_EVENT.turnTimeoutContinued]: Record<string, never>;
  [BRIDGE_EVENT.turnTrace]: { trace: TurnTrace };
  /** Model-call timing for the turn trace; a panel doesn't show these. */
  [BRIDGE_EVENT.modelStart]: {
    callId: string;
    operation: ModelOperation;
    provider: string;
    model: string;
    contextTokens?: number;
    contextWindowTokens?: number;
  };
  [BRIDGE_EVENT.modelFirstToken]: { callId: string };
  [BRIDGE_EVENT.modelEnd]: {
    callId: string;
    ok: boolean;
    usage?: Record<string, number>;
    contextTokens?: number;
    contextWindowTokens?: number;
    error?: string;
  };
  [BRIDGE_EVENT.ragContext]: {
    sources: RagSource[];
    state?: string;
    sourceCount?: number;
    partial?: boolean;
    /** Set when note retrieval failed and the turn went on without it. */
    message?: string;
  };
  [BRIDGE_EVENT.textDelta]: { text: string };
  [BRIDGE_EVENT.thinkingDelta]: { text: string };
  [BRIDGE_EVENT.status]: { text?: string };
  [BRIDGE_EVENT.notice]: { message: string; code?: WarningCode };
  [BRIDGE_EVENT.error]: { message?: string };
  [BRIDGE_EVENT.toolStart]: { callId: string; name: string; label?: string };
  [BRIDGE_EVENT.toolEnd]: { callId: string; ok: boolean; summary?: string; hiddenCount?: number };
  [BRIDGE_EVENT.toolWaiting]: { callId: string; label?: string };
  [BRIDGE_EVENT.planUsage]: PlanUsage;
  [BRIDGE_EVENT.approvalRequest]: ApprovalView;
  [BRIDGE_EVENT.approvalApplying]: { id: string };
  [BRIDGE_EVENT.approvalProgress]: { id: string; done: number; total: number };
  [BRIDGE_EVENT.approvalResolved]: { id: string; outcome: ApprovalOutcome; detail: string };
  [BRIDGE_EVENT.editorOpenPage]: { title: string };
  [BRIDGE_EVENT.editorOpenBlock]: { uuid: string };
  [BRIDGE_EVENT.editorRenamePage]: {
    id: string;
    oldTitle: string;
    newTitle: string;
    pageUuid: string;
    graph?: string;
  };
  [BRIDGE_EVENT.notesSearch]: { id: string; query: string; locality: Locality; graph: string };
  [BRIDGE_EVENT.inboxChanged]: { state: string };
};

/** The fields every event carries, whatever its type. */
export type BridgeEventEnvelope = {
  seq: number;
  /** Changes every time the Bridge starts; a client that sees a new epoch reloads the chat. */
  epoch: string;
  ts: number;
  turnId?: string;
};

/** One event of a known type; `type` narrows `data`. */
export type BridgeEventOf<Type extends BridgeEventType> = BridgeEventEnvelope & {
  type: Type;
  data: BridgeEventPayloads[Type];
};

export type BridgeEvent = { [Type in BridgeEventType]: BridgeEventOf<Type> }[BridgeEventType];

/** An event's type and data, before a log gives it a place (seq, epoch, ts). */
export type BridgeEventBody = {
  [Type in BridgeEventType]: { type: Type; data: BridgeEventPayloads[Type] };
}[BridgeEventType];

/**
 * Pairs a type with its data. A generic `Type` is the one case TypeScript can't match to its union
 * member by itself; the signature already ties `data` to `type`, so the cast adds nothing unchecked.
 */
export function eventBody<Type extends BridgeEventType>(type: Type, data: BridgeEventPayloads[Type]): BridgeEventBody {
  return { type, data } as BridgeEventBody;
}

/** A provider's stream event as a log body: every provider event type is also a Bridge event type. */
export function providerEventBody(event: ProviderEvent): BridgeEventBody {
  const { type, ...data } = event;
  return eventBody(type, data as BridgeEventPayloads[typeof type]);
}

/** Emits one event of a known type into the current chat (a tool's context, the apps channel). */
export type BridgeEventEmitter = <Type extends BridgeEventType>(type: Type, data: BridgeEventPayloads[Type]) => void;

/** A chat's event log as the shared tool and approval code sees it. */
export type BridgeEventSink = {
  append<Type extends BridgeEventType>(type: Type, data: BridgeEventPayloads[Type], turnId?: string): unknown;
};

/** Gives a body its place in a log: the one cast-free way to build a `BridgeEvent`. */
export function bridgeEvent(envelope: BridgeEventEnvelope, body: BridgeEventBody): BridgeEvent {
  return { ...envelope, ...body };
}

const APPROVAL_EVENT_TYPES: ReadonlySet<string> = new Set<BridgeEventType>([
  BRIDGE_EVENT.approvalRequest,
  BRIDGE_EVENT.approvalApplying,
  BRIDGE_EVENT.approvalProgress,
  BRIDGE_EVENT.approvalResolved,
]);

export type ApprovalEvent = Extract<
  BridgeEvent,
  {
    type:
      | typeof BRIDGE_EVENT.approvalRequest
      | typeof BRIDGE_EVENT.approvalApplying
      | typeof BRIDGE_EVENT.approvalProgress
      | typeof BRIDGE_EVENT.approvalResolved;
  }
>;

/** A filter for one event type, e.g. `events.filter(isEventType(BRIDGE_EVENT.turnEnd))`. */
export function isEventType<Type extends BridgeEventType>(
  type: Type,
): (event: BridgeEvent) => event is Extract<BridgeEvent, { type: Type }> {
  return (event): event is Extract<BridgeEvent, { type: Type }> => event.type === type;
}

/** A change card's request, start, progress or result. */
export function isApprovalEvent(event: BridgeEvent): event is ApprovalEvent {
  return APPROVAL_EVENT_TYPES.has(event.type);
}
