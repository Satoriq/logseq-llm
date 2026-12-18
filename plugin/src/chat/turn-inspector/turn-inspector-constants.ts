import type { TraceCounts, TraceTokenUsage, TurnTraceStep } from '../../contracts/plugin-contracts';

export const TURN_INSPECTOR_CLASS = {
  root: 'lsai-turn-inspector',
  open: 'lsai-turn-inspector-open',
  head: 'lsai-turn-inspector-head',
  title: 'lsai-turn-inspector-title',
  summary: 'lsai-turn-inspector-summary',
  context: 'lsai-turn-context',
  contextLabel: 'lsai-turn-context-label',
  meter: 'lsai-turn-context-meter',
  fill: 'lsai-turn-context-fill',
  timeline: 'lsai-turn-timeline',
  row: 'lsai-turn-timeline-row',
  marker: 'lsai-turn-timeline-marker',
  at: 'lsai-turn-timeline-at',
  body: 'lsai-turn-timeline-body',
  top: 'lsai-turn-timeline-top',
  operation: 'lsai-turn-timeline-operation',
  duration: 'lsai-turn-timeline-duration',
  details: 'lsai-turn-timeline-details',
} as const;

/** Each timeline row carries its step's status, e.g. `lsai-turn-trace-error`. */
export const traceStatusClass = (status: TurnTraceStep['status']): string => `lsai-turn-trace-${status}`;

export const TURN_INSPECTOR_ICON_SIZE = 13;
/** Below this a duration reads in milliseconds; above it, as elapsed time. */
export const MILLISECONDS_SHOWN_BELOW = 1_000;
export const TOKENS_PER_THOUSAND = 1_000;
/** A compact count keeps one decimal below 10k ("1.2k") and none above ("12k"). */
export const COMPACT_DECIMAL_BELOW = 10;
export const PERCENT = 100;

export const TURN_INSPECTOR_TEXT = {
  title: 'Turn inspector',
  toggleTitle: 'Show or hide timing for this turn',
  meterLabel: 'Context window used',
  running: 'running',
  separator: ' · ',
  milliseconds: (value: number) => `${value} ms`,
  tokenPair: (pair: string) => `Tokens: ${pair}`,
  cachePair: (pair: string) => `Cache: ${pair}`,
  thousands: (value: string) => `${value}k`,
  offset: (duration: string) => `+${duration}`,
  firstToken: (duration: string) => `first token ${duration}`,
  context: (used: string, window: string, percent: number) => `Context ${used} / ${window} tokens (${percent}%)`,
  stepContext: (used: string, window: string) => `context ${used} / ${window}`,
  summary: {
    modelCalls: (count: number) => `${count} model ${count === 1 ? 'call' : 'calls'}`,
    tools: (count: number) => `${count} ${count === 1 ? 'tool' : 'tools'}`,
    approvals: (count: number) => `${count} ${count === 1 ? 'approval' : 'approvals'}`,
  },
  /** Fixed operation ids get a readable name; any other is shown with its separators as spaces. */
  operations: new Map<string, string>([
    ['retrieve_notes', 'Retrieve notes'],
    ['query_embedding', 'Embed question'],
    ['vector_search', 'Search note meanings'],
    ['semantic_filter', 'Apply semantic cutoff'],
    ['keyword_search', 'Search exact words'],
    ['graph_expansion', 'Expand related graph notes'],
    ['render_context', 'Build note context'],
    ['render_candidates', 'Prepare reranker candidates'],
    ['render_selected', 'Render selected notes'],
    ['rag_rerank', 'Rerank note candidates'],
    ['chat', 'Model response'],
  ]) as ReadonlyMap<string, string>,
  kindPrefix: { tool: 'Tool', approval: 'Approval' } as Partial<Record<TurnTraceStep['kind'], string>>,
  /** In this order on a step's line. */
  usage: {
    inputTokens: 'in',
    outputTokens: 'out',
    cacheReadTokens: 'cache read',
    cacheWriteTokens: 'cache write',
    reasoningTokens: 'reasoning',
  } satisfies Record<keyof TraceTokenUsage, string>,
  counts: {
    candidates: 'candidates',
    sources: 'sources',
    chunks: 'chunks',
    dimensions: 'dimensions',
    hidden: 'hidden',
  } satisfies Partial<Record<keyof TraceCounts, string>>,
} as const;
