import type { WarningCode } from './warning-codes.ts';
/** Picker levels shared by provider catalogs in the Companion and future plugin engine. */
export type Effort = 'auto' | 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';

export type ModelInfo = {
  contextWindowTokens?: number;
  id: string;
  label: string;
  efforts: Effort[];
};

/** How much of a provider plan is used, without any prompt or reply text. */
export type PlanUsage = {
  status: string;
  window?: string;
  /** 0 to 1. */
  used?: number;
  /** Seconds since 1970. */
  resetsAt?: number;
  /** False when there are no usage credits to go past the plan with. */
  credits?: boolean;
};

/**
 * Browser- and Node-safe provider lifecycle vocabulary. A runtime owns routing,
 * persistence and tool execution; this contract carries no prompt/note content
 * except deltas that the receiving runtime explicitly elects to display/store.
 */
export type ProviderEvent<TUsage = Record<string, number>> =
  | { type: 'text.delta'; text: string }
  | { type: 'thinking.delta'; text: string }
  | {
      type: 'model.start';
      callId: string;
      operation: 'chat' | 'rag_rerank';
      provider: string;
      model: string;
      contextTokens?: number;
      contextWindowTokens?: number;
    }
  | { type: 'model.first_token'; callId: string }
  | {
      type: 'model.end';
      callId: string;
      ok: boolean;
      usage?: TUsage;
      contextTokens?: number;
      contextWindowTokens?: number;
      error?: string;
    }
  | { type: 'tool.start'; callId: string; name: string; label: string }
  | { type: 'tool.end'; callId: string; ok: boolean; summary: string; hiddenCount?: number }
  | { type: 'notice'; message: string; code?: WarningCode }
  | { type: 'status'; text: string }
  | ({ type: 'plan.usage' } & PlanUsage);
