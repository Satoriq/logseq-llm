const SAFE_METADATA_VALUE = /^[a-z0-9_./:-]{1,120}$/iu;
const SYSTEM_ERROR_CODE = /^[A-Z0-9_]{2,80}$/u;
const OLLAMA_HTTP_STATUS = /Ollama answered\s+(\d{3})/iu;
const CONTEXT_LENGTH_ERROR = /(?:input|context).*(?:length|long|exceed)|(?:length|long|exceed).*(?:input|context)/iu;
const TIMEOUT_ERROR = /\btimeout\b|timed out/iu;
const CONNECTION_REFUSED_ERROR = /\bECONNREFUSED\b/iu;
const CANCELLATION_ERROR = /\bcancel(?:led|ed)?\b/iu;

/** A deliberately content-free timing record for one user-visible turn. */
export type TraceStepKind = 'retrieval' | 'model' | 'tool' | 'approval';

/** A failed/rejected step stays visible rather than disappearing from a trace. */
export type TraceStepStatus = 'running' | 'ok' | 'error' | 'cancelled' | 'rejected' | 'skipped';

/** Token names mirror useful OpenTelemetry GenAI totals without exporting telemetry. */
export type TraceTokenUsage = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
};

/** Numeric-only facts about one part of a turn. Never add prompts, note text, labels, or output. */
export type TraceCounts = {
  candidates?: number;
  sources?: number;
  chunks?: number;
  dimensions?: number;
  contextTokens?: number;
  contextWindowTokens?: number;
  hidden?: number;
};

export type TurnTraceStep = {
  /** Stable only within its turn, for example `model:1` or `tool:<call id>`. */
  id: string;
  kind: TraceStepKind;
  /** A fixed operation identifier, never a user/model-provided label. */
  operation: string;
  status: TraceStepStatus;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  /** Time from this model request beginning to its first streamed token, when available. */
  ttftMs?: number;
  provider?: string;
  model?: string;
  usage?: TraceTokenUsage;
  counts?: TraceCounts;
  /** A privacy-safe machine reason such as `ollama_http_400`, never an exception message. */
  error?: string;
};

/** One finished or currently-running trace. It contains identifiers and numeric measurements only. */
export type TurnTrace = {
  version: 1;
  chatId: string;
  turnId: string;
  provider: string;
  model: string;
  locality: 'local' | 'cloud';
  effort: string;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  outcome?: string;
  steps: TurnTraceStep[];
};

export type TraceStepStart = Pick<TurnTraceStep, 'id' | 'kind' | 'operation'> &
  Partial<Pick<TurnTraceStep, 'provider' | 'model' | 'counts'>>;

export type TraceStepEnd = {
  status?: Exclude<TraceStepStatus, 'running'>;
  usage?: TraceTokenUsage;
  counts?: TraceCounts;
  error?: string;
};

function now(): number {
  return Date.now();
}

function finiteCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

function onlyCounts(counts: TraceCounts | undefined): TraceCounts | undefined {
  if (!counts) return undefined;

  const safe: TraceCounts = {};

  for (const key of [
    'candidates',
    'sources',
    'chunks',
    'dimensions',
    'contextTokens',
    'contextWindowTokens',
    'hidden',
  ] as const) {
    const value = finiteCount(counts[key]);
    if (value !== undefined) safe[key] = value;
  }

  return Object.keys(safe).length > 0 ? safe : undefined;
}

function onlyUsage(usage: TraceTokenUsage | undefined): TraceTokenUsage | undefined {
  if (!usage) return undefined;

  const safe: TraceTokenUsage = {};

  for (const key of [
    'inputTokens',
    'outputTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'reasoningTokens',
  ] as const) {
    const value = finiteCount(usage[key]);
    if (value !== undefined) safe[key] = value;
  }

  return Object.keys(safe).length > 0 ? safe : undefined;
}

function safeIdentifier(value: unknown, fallback: string): string {
  // Provider model identifiers commonly include a namespace slash (for example OpenRouter).
  // The character set remains deliberately narrower than arbitrary human-facing text.
  return typeof value === 'string' && SAFE_METADATA_VALUE.test(value) ? value : fallback;
}

function codeFromErrorFields(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;

  const { code, name } = error as { code?: unknown; name?: unknown };
  if (typeof code === 'string' && SYSTEM_ERROR_CODE.test(code)) return `system_${code.toLowerCase()}`;

  return name === 'AbortError' ? 'cancelled' : null;
}

function ollamaErrorCode(message: string): string | null {
  const status = OLLAMA_HTTP_STATUS.exec(message)?.[1];
  if (!status) return null;

  return status === '400' && CONTEXT_LENGTH_ERROR.test(message) ? 'ollama_input_too_long' : `ollama_http_${status}`;
}

function codeFromMessage(message: string): string {
  if (TIMEOUT_ERROR.test(message)) return 'timeout';
  if (CONNECTION_REFUSED_ERROR.test(message)) return 'system_econnrefused';
  if (CANCELLATION_ERROR.test(message)) return 'cancelled';

  return 'internal_error';
}

/**
 * Error messages can include model input or file paths. Traces retain only a
 * compact stable reason, so they cannot become another note-text store.
 */
export function traceErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return codeFromErrorFields(error) ?? ollamaErrorCode(message) ?? codeFromMessage(message);
}

/** Normalizes provider usage into safe, numeric GenAI-style totals. */
export function traceUsage(raw: unknown): TraceTokenUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;

  const value = raw as Record<string, unknown>;

  const first = (...keys: string[]): number | undefined => {
    for (const key of keys) {
      const result = finiteCount(value[key]);
      if (result !== undefined) return result;
    }

    return undefined;
  };

  return onlyUsage({
    inputTokens: first('inputTokens', 'input_tokens', 'prompt_eval_count', 'prompt_tokens'),
    outputTokens: first('outputTokens', 'output_tokens', 'eval_count', 'completion_tokens'),
    cacheReadTokens: first('cacheReadTokens', 'cache_read_input_tokens', 'cached_tokens'),
    cacheWriteTokens: first('cacheWriteTokens', 'cache_creation_input_tokens', 'cache_write_input_tokens'),
    reasoningTokens: first('reasoningTokens', 'reasoning_tokens'),
  });
}

function approvalStepStatus(outcome: unknown): TraceStepEnd['status'] {
  if (outcome === 'rejected') return 'rejected';

  return outcome === 'failed' ? 'error' : 'ok';
}

/** The status of a step still running when its turn ended. */
function unfinishedStepStatus(outcome: string): TraceStepStatus {
  if (outcome === 'cancelled' || outcome === 'timeout') return 'cancelled';

  return outcome === 'end' ? 'ok' : 'error';
}

export type TraceableEvent = { type: string; turnId?: string; ts: number; data: Record<string, unknown> };

type EventData = TraceableEvent['data'];
type EventObserver = {
  idField: 'callId' | 'id';
  observe: (recorder: TurnTraceRecorder, id: string, data: EventData) => void;
};

function contextCounts(data: EventData): TraceCounts {
  return {
    contextTokens: finiteCount(data.contextTokens),
    contextWindowTokens: finiteCount(data.contextWindowTokens),
  };
}

function modelStart(id: string, data: EventData): TraceStepStart {
  return {
    id: `model:${id}`,
    kind: 'model',
    operation: safeIdentifier(data.operation, 'chat'),
    ...(typeof data.provider === 'string' ? { provider: data.provider } : {}),
    ...(typeof data.model === 'string' ? { model: data.model } : {}),
    counts: contextCounts(data),
  };
}

function modelEnd(data: EventData): TraceStepEnd {
  return {
    status: data.ok === false ? 'error' : 'ok',
    usage: traceUsage(data.usage),
    counts: contextCounts(data),
    ...(typeof data.error === 'string' ? { error: data.error } : {}),
  };
}

function toolEnd(data: EventData): TraceStepEnd {
  return {
    status: data.ok === false ? 'error' : 'ok',
    counts: { hidden: finiteCount(data.hiddenCount) },
    ...(data.ok === false ? { error: 'tool_error' } : {}),
  };
}

/** The events that open or close a step, and which of their fields names that step. */
const EVENT_OBSERVERS: ReadonlyMap<string, EventObserver> = new Map<string, EventObserver>([
  ['model.start', { idField: 'callId', observe: (recorder, id, data) => recorder.start(modelStart(id, data)) }],
  ['model.first_token', { idField: 'callId', observe: (recorder, id) => recorder.firstToken(`model:${id}`) }],
  ['model.end', { idField: 'callId', observe: (recorder, id, data) => recorder.end(`model:${id}`, modelEnd(data)) }],
  [
    'tool.start',
    {
      idField: 'callId',
      observe: (recorder, id, data) =>
        recorder.start({ id: `tool:${id}`, kind: 'tool', operation: safeIdentifier(data.name, 'tool') }),
    },
  ],
  ['tool.end', { idField: 'callId', observe: (recorder, id, data) => recorder.end(`tool:${id}`, toolEnd(data)) }],
  [
    'approval.request',
    {
      idField: 'id',
      observe: (recorder, id, data) =>
        recorder.start({ id: `approval:${id}`, kind: 'approval', operation: safeIdentifier(data.tool, 'approval') }),
    },
  ],
  ['approval.applying', { idField: 'id', observe: (recorder, id) => recorder.end(`approval:${id}`) }],
  [
    'approval.resolved',
    {
      idField: 'id',
      observe: (recorder, id, data) => recorder.end(`approval:${id}`, { status: approvalStepStatus(data.outcome) }),
    },
  ],
]);

/**
 * Builds a trace in memory while a turn runs. Its public API accepts only fixed
 * operation ids, numeric counts and safe error codes, making it difficult for
 * a call site to leak note text.
 */
export class TurnTraceRecorder {
  #trace: TurnTrace;
  #steps = new Map<string, TurnTraceStep>();

  constructor(info: Omit<TurnTrace, 'version' | 'startedAt' | 'steps'> & { startedAt?: number }) {
    this.#trace = {
      version: 1,
      chatId: safeIdentifier(info.chatId, 'unknown'),
      turnId: safeIdentifier(info.turnId, 'unknown'),
      provider: safeIdentifier(info.provider, 'unknown'),
      model: safeIdentifier(info.model, 'unknown'),
      locality: info.locality,
      effort: safeIdentifier(info.effort, 'unknown'),
      startedAt: info.startedAt ?? now(),
      steps: [],
    };
  }

  start(step: TraceStepStart): void {
    const id = safeIdentifier(step.id, `step:${this.#trace.steps.length + 1}`);
    const existing = this.#steps.get(id);
    if (existing && existing.status === 'running') return;

    const startedAt = now();
    const counts = onlyCounts(step.counts);
    const record: TurnTraceStep = {
      id,
      kind: step.kind,
      operation: safeIdentifier(step.operation, 'unknown'),
      status: 'running',
      startedAt,
      ...(step.provider ? { provider: safeIdentifier(step.provider, 'unknown') } : {}),
      ...(step.model ? { model: safeIdentifier(step.model, 'unknown') } : {}),
      ...(counts ? { counts } : {}),
    };
    this.#steps.set(record.id, record);
    this.#trace.steps.push(record);
  }

  end(id: string, end: TraceStepEnd = {}): void {
    const safeId = safeIdentifier(id, '');
    const step = this.#steps.get(safeId);
    if (!step || step.status !== 'running') return;

    const endedAt = now();
    step.endedAt = endedAt;
    step.durationMs = Math.max(0, endedAt - step.startedAt);
    step.status = end.status ?? 'ok';
    const usage = onlyUsage(end.usage);
    if (usage) step.usage = usage;

    const counts = onlyCounts(end.counts);
    if (counts) step.counts = { ...(step.counts ?? {}), ...counts };
    if (end.error) step.error = safeIdentifier(end.error, 'internal_error');
  }

  firstToken(id: string): void {
    const step = this.#steps.get(safeIdentifier(id, ''));
    if (!step || step.kind !== 'model' || step.ttftMs !== undefined) return;

    step.ttftMs = Math.max(0, now() - step.startedAt);
  }

  /** Events are read field-by-field: their payloads can contain human-facing text. */
  observe(event: TraceableEvent): void {
    if (event.turnId !== this.#trace.turnId) return;

    const observer = EVENT_OBSERVERS.get(event.type);
    const id = observer ? safeIdentifier(event.data[observer.idField], '') : '';
    if (observer && id) observer.observe(this, id, event.data);
  }

  finish(outcome: string): TurnTrace {
    const endedAt = now();

    for (const step of this.#trace.steps) {
      if (step.status !== 'running') continue;

      step.endedAt = endedAt;
      step.durationMs = Math.max(0, endedAt - step.startedAt);
      step.status = unfinishedStepStatus(outcome);
      if (step.status === 'error' && !step.error) step.error = 'turn_error';
    }

    this.#trace.endedAt = endedAt;
    this.#trace.durationMs = Math.max(0, endedAt - this.#trace.startedAt);
    this.#trace.outcome = safeIdentifier(outcome, 'error');
    return this.snapshot();
  }

  snapshot(): TurnTrace {
    return JSON.parse(JSON.stringify(this.#trace)) as TurnTrace;
  }
}
