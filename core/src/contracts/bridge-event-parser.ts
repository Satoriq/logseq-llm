import { readWarningCode } from './warning-codes.ts';
import { readFiniteNumber, readBoolean, requiredText, readText, type Data } from '../shared/field-readers.ts';
import { isRecord } from '../shared/guards.ts';
import { omitUndefined } from '../shared/objects.ts';
import { readTurnTrace } from '../observability/turn-trace-reader.ts';
import type { ApprovalOutcome } from './approval.ts';
import { readApprovalView } from './approval-view-reader.ts';
import {
  BRIDGE_EVENT,
  type BridgeEvent,
  type BridgeEventEnvelope,
  type BridgeEventPayloads,
  type BridgeEventType,
} from './bridge-events.ts';
import type { PlanUsage } from './provider.ts';
import type { Locality } from '../policy/privacy-policy.ts';
import type { RagSource } from '../rag/rag-chunker.ts';

type PayloadReader<Type extends BridgeEventType> = (
  data: Data,
  envelope: BridgeEventEnvelope,
) => BridgeEventPayloads[Type] | null;

const APPROVAL_OUTCOMES: ReadonlySet<string> = new Set<ApprovalOutcome>(['applied', 'rejected', 'failed', 'aborted']);

/** Events about one job (a card, a queued turn) are useless without its id. */
function withId<Fields extends object>(data: Data, fields: Fields): ({ id: string } & Fields) | null {
  const id = readText(data.id);
  return id ? { id, ...fields } : null;
}

function readLocality(value: unknown): Locality | undefined {
  return value === 'local' || value === 'cloud' ? value : undefined;
}

function ragSource(value: unknown): RagSource | undefined {
  if (!isRecord(value)) return undefined;

  return requiredText(value, ['uuid', 'label']) ?? undefined;
}

function planUsage(data: Data): PlanUsage {
  return {
    status: readText(data.status) ?? 'unknown',
    ...omitUndefined({
      window: readText(data.window),
      used: readFiniteNumber(data.used),
      resetsAt: readFiniteNumber(data.resetsAt),
      credits: readBoolean(data.credits),
    }),
  };
}

function numericRecord(value: unknown): Record<string, number> | undefined {
  if (!isRecord(value)) return undefined;

  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, number] => readFiniteNumber(entry[1]) !== undefined),
  );
}

const readEmptyPayload = (): Record<string, never> => ({});

const READERS: { [Type in BridgeEventType]: PayloadReader<Type> } = {
  [BRIDGE_EVENT.logHello]: readEmptyPayload,
  [BRIDGE_EVENT.logGap]: readEmptyPayload,
  [BRIDGE_EVENT.turnQueued]: (data) =>
    withId(data, {
      text: readText(data.text) ?? '',
      provider: readText(data.provider) ?? '',
      model: readText(data.model) ?? '',
      ...omitUndefined({ queuedAt: readFiniteNumber(data.queuedAt), position: readFiniteNumber(data.position) }),
    }),
  [BRIDGE_EVENT.turnDequeued]: (data) => withId(data, {}),
  [BRIDGE_EVENT.turnQueueFailed]: (data) => withId(data, omitUndefined({ message: readText(data.message) })),
  [BRIDGE_EVENT.turnStart]: (data) => ({
    provider: readText(data.provider) ?? '',
    model: readText(data.model) ?? '',
    ...omitUndefined({
      effort: readText(data.effort),
      locality: readLocality(data.locality),
      web: readBoolean(data.web),
      local: readBoolean(data.local),
    }),
  }),
  [BRIDGE_EVENT.turnEnd]: (data) =>
    omitUndefined({
      stopReason: readText(data.stopReason),
      elapsedMs: readFiniteNumber(data.elapsedMs),
      usage: numericRecord(data.usage),
      fast: readBoolean(data.fast),
    }),
  [BRIDGE_EVENT.turnTimeoutWarning]: (data) => {
    const [elapsedMs, remainingMs, timeoutMs] = [data.elapsedMs, data.remainingMs, data.timeoutMs].map(
      readFiniteNumber,
    );
    if (elapsedMs === undefined || remainingMs === undefined || timeoutMs === undefined) return null;

    return { elapsedMs, remainingMs, timeoutMs };
  },
  [BRIDGE_EVENT.turnTimeoutContinued]: readEmptyPayload,
  [BRIDGE_EVENT.turnTrace]: (data, envelope) => {
    const trace = readTurnTrace(data.trace, envelope.turnId);
    return trace ? { trace } : null;
  },
  [BRIDGE_EVENT.modelStart]: (data) => {
    const fields = requiredText(data, ['callId', 'provider', 'model']);
    const operation = data.operation === 'rag_rerank' ? 'rag_rerank' : 'chat';
    return (
      fields && {
        ...fields,
        operation,
        ...omitUndefined({
          contextTokens: readFiniteNumber(data.contextTokens),
          contextWindowTokens: readFiniteNumber(data.contextWindowTokens),
        }),
      }
    );
  },
  [BRIDGE_EVENT.modelFirstToken]: (data) => requiredText(data, ['callId']),
  [BRIDGE_EVENT.modelEnd]: (data) => {
    const fields = requiredText(data, ['callId']);
    return (
      fields && {
        ...fields,
        ok: data.ok === true,
        ...omitUndefined({
          usage: numericRecord(data.usage),
          contextTokens: readFiniteNumber(data.contextTokens),
          contextWindowTokens: readFiniteNumber(data.contextWindowTokens),
          error: readText(data.error),
        }),
      }
    );
  },
  [BRIDGE_EVENT.ragContext]: (data) => ({
    sources: Array.isArray(data.sources) ? data.sources.map(ragSource).filter((source) => source !== undefined) : [],
    ...omitUndefined({
      message: readText(data.message),
      state: readText(data.state),
      sourceCount: readFiniteNumber(data.sourceCount),
      partial: readBoolean(data.partial),
    }),
  }),
  [BRIDGE_EVENT.textDelta]: (data) => ({ text: readText(data.text) ?? '' }),
  [BRIDGE_EVENT.thinkingDelta]: (data) => ({ text: readText(data.text) ?? '' }),
  [BRIDGE_EVENT.status]: (data) => omitUndefined({ text: readText(data.text) }),
  [BRIDGE_EVENT.notice]: (data) => {
    const code = readWarningCode(data.code);
    return { message: readText(data.message) ?? '', ...(code ? { code } : {}) };
  },
  [BRIDGE_EVENT.error]: (data) => omitUndefined({ message: readText(data.message) }),
  [BRIDGE_EVENT.toolStart]: (data) => ({
    callId: readText(data.callId) ?? '',
    name: readText(data.name) ?? '',
    ...omitUndefined({ label: readText(data.label) }),
  }),
  [BRIDGE_EVENT.toolEnd]: (data) => ({
    callId: readText(data.callId) ?? '',
    ok: data.ok === true,
    ...omitUndefined({ summary: readText(data.summary), hiddenCount: readFiniteNumber(data.hiddenCount) }),
  }),
  [BRIDGE_EVENT.toolWaiting]: (data) => ({
    callId: readText(data.callId) ?? '',
    ...omitUndefined({ label: readText(data.label) }),
  }),
  [BRIDGE_EVENT.planUsage]: planUsage,
  [BRIDGE_EVENT.approvalRequest]: readApprovalView,
  [BRIDGE_EVENT.approvalApplying]: (data) => withId(data, {}),
  [BRIDGE_EVENT.approvalProgress]: (data) => {
    const [done, total] = [data.done, data.total].map(readFiniteNumber);
    return done === undefined || total === undefined ? null : withId(data, { done, total });
  },
  [BRIDGE_EVENT.approvalResolved]: (data) => {
    const outcome = readText(data.outcome);
    if (outcome === undefined || !APPROVAL_OUTCOMES.has(outcome)) return null;

    return withId(data, { outcome: outcome as ApprovalOutcome, detail: readText(data.detail) ?? '' });
  },
  [BRIDGE_EVENT.editorOpenPage]: (data) => requiredText(data, ['title']),
  [BRIDGE_EVENT.editorOpenBlock]: (data) => requiredText(data, ['uuid']),
  [BRIDGE_EVENT.editorRenamePage]: (data) => {
    const fields = requiredText(data, ['id', 'oldTitle', 'newTitle', 'pageUuid']);
    return fields && { ...fields, ...omitUndefined({ graph: readText(data.graph) }) };
  },
  [BRIDGE_EVENT.notesSearch]: (data) => {
    const fields = requiredText(data, ['id', 'query', 'graph']);
    return fields && { ...fields, locality: readLocality(data.locality) ?? 'cloud' };
  },
  [BRIDGE_EVENT.inboxChanged]: (data) => requiredText(data, ['state']),
};

function isBridgeEventType(type: string): type is BridgeEventType {
  return Object.hasOwn(READERS, type);
}

/** The envelope of a raw event, or null when it isn't one; an unknown type still has a cursor. */
export function readBridgeEventEnvelope(raw: unknown): (BridgeEventEnvelope & { type: string; data: Data }) | null {
  if (!isRecord(raw) || typeof raw.type !== 'string') return null;

  const seq = readFiniteNumber(raw.seq);
  const ts = readFiniteNumber(raw.ts);
  if (seq === undefined || ts === undefined) return null;

  const turnId = readText(raw.turnId);
  return {
    seq,
    ts,
    epoch: readText(raw.epoch) ?? '',
    type: raw.type,
    data: isRecord(raw.data) ? raw.data : {},
    ...omitUndefined({ turnId }),
  };
}

/**
 * Checks an event from the Bridge's stream or a chat's stored activity before the panel acts on
 * it. Returns null for an unknown type or a payload that fails its type's checks, so no consumer
 * ever reads an unchecked field.
 */
export function parseBridgeEvent(raw: unknown): BridgeEvent | null {
  const envelope = readBridgeEventEnvelope(raw);
  if (!envelope || !isBridgeEventType(envelope.type)) return null;

  const { type, data, ...head } = envelope;
  const reader = READERS[type] as PayloadReader<BridgeEventType>;
  const payload = reader(data, head);
  return payload ? ({ ...head, type, data: payload } as BridgeEvent) : null;
}
