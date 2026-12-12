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
  for (const key of ['candidates', 'sources', 'chunks', 'dimensions', 'contextTokens', 'contextWindowTokens', 'hidden'] as const) {
    const value = finiteCount(counts[key]);
    if (value !== undefined) safe[key] = value;
  }
  return Object.keys(safe).length > 0 ? safe : undefined;
}

function onlyUsage(usage: TraceTokenUsage | undefined): TraceTokenUsage | undefined {
  if (!usage) return undefined;
  const safe: TraceTokenUsage = {};
  for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'] as const) {
    const value = finiteCount(usage[key]);
    if (value !== undefined) safe[key] = value;
  }
  return Object.keys(safe).length > 0 ? safe : undefined;
}

function safeIdentifier(value: unknown, fallback: string): string {
  // Provider model identifiers commonly include a namespace slash (for example OpenRouter).
  // The character set remains deliberately narrower than arbitrary human-facing text.
  return typeof value === 'string' && /^[a-z0-9_./:-]{1,120}$/iu.test(value) ? value : fallback;
}

/**
 * Error messages can include model input or file paths. Traces retain only a
 * compact stable reason, so they cannot become another note-text store.
 */
export function traceErrorCode(error: unknown): string {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && /^[A-Z0-9_]{2,80}$/u.test(code)) return `system_${code.toLowerCase()}`;
    const name = (error as { name?: unknown }).name;
    if (name === 'AbortError') return 'cancelled';
  }
  const message = error instanceof Error ? error.message : '';
  const status = /Ollama answered\s+(\d{3})/iu.exec(message)?.[1];
  if (status) {
    if (status === '400' && /(?:input|context).*(?:length|long|exceed)|(?:length|long|exceed).*(?:input|context)/iu.test(message)) return 'ollama_input_too_long';
    return `ollama_http_${status}`;
  }
  if (/\btimeout\b|timed out/iu.test(message)) return 'timeout';
  if (/\bECONNREFUSED\b/iu.test(message)) return 'system_econnrefused';
  if (/\bcancel(?:led|ed)?\b/iu.test(message)) return 'cancelled';
  return 'internal_error';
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
  observe(event: { type: string; turnId?: string; ts: number; data: Record<string, unknown> }): void {
    if (event.turnId !== this.#trace.turnId) return;
    const callId = safeIdentifier(event.data.callId, '');
    if (event.type === 'model.start' && callId) {
      this.start({
        id: `model:${callId}`,
        kind: 'model',
        operation: safeIdentifier(event.data.operation, 'chat'),
        ...(typeof event.data.provider === 'string' ? { provider: event.data.provider } : {}),
        ...(typeof event.data.model === 'string' ? { model: event.data.model } : {}),
        counts: {
          contextTokens: finiteCount(event.data.contextTokens),
          contextWindowTokens: finiteCount(event.data.contextWindowTokens),
        },
      });
      return;
    }
    if (event.type === 'model.first_token' && callId) {
      this.firstToken(`model:${callId}`);
      return;
    }
    if (event.type === 'model.end' && callId) {
      this.end(`model:${callId}`, {
        status: event.data.ok === false ? 'error' : 'ok',
        usage: traceUsage(event.data.usage),
        counts: {
          contextTokens: finiteCount(event.data.contextTokens),
          contextWindowTokens: finiteCount(event.data.contextWindowTokens),
        },
        ...(typeof event.data.error === 'string' ? { error: event.data.error } : {}),
      });
      return;
    }
    if (event.type === 'tool.start' && callId) {
      this.start({ id: `tool:${callId}`, kind: 'tool', operation: safeIdentifier(event.data.name, 'tool') });
      return;
    }
    if (event.type === 'tool.end' && callId) {
      this.end(`tool:${callId}`, {
        status: event.data.ok === false ? 'error' : 'ok',
        counts: { hidden: finiteCount(event.data.hiddenCount) },
        ...(event.data.ok === false ? { error: 'tool_error' } : {}),
      });
      return;
    }
    const approvalId = safeIdentifier(event.data.id, '');
    if (event.type === 'approval.request' && approvalId) {
      this.start({ id: `approval:${approvalId}`, kind: 'approval', operation: safeIdentifier(event.data.tool, 'approval') });
      return;
    }
    if (event.type === 'approval.applying' && approvalId) {
      this.end(`approval:${approvalId}`);
      return;
    }
    if (event.type === 'approval.resolved' && approvalId) {
      this.end(`approval:${approvalId}`, { status: event.data.outcome === 'rejected' ? 'rejected' : event.data.outcome === 'failed' ? 'error' : 'ok' });
    }
  }

  finish(outcome: string): TurnTrace {
    const endedAt = now();
    for (const step of this.#trace.steps) {
      if (step.status !== 'running') continue;
      step.endedAt = endedAt;
      step.durationMs = Math.max(0, endedAt - step.startedAt);
      step.status = outcome === 'cancelled' || outcome === 'timeout' ? 'cancelled' : outcome === 'end' ? 'ok' : 'error';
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
