import type { NotePassages } from './note-passages.ts';
import type { PromptView } from '../../../core/src/contracts/prompt-view.ts';
import type { WarningCode } from '../../../core/src/contracts/warning-codes.ts';
import type { AskLimit } from '../chats/limit-question.ts';
import type { WorkLimits } from '../../../core/src/contracts/work-limits.ts';
import type { ChatMeta, ChatOptions, Locality, StoredMessage } from '../chats/chat-store/index.ts';
import type { AutoApprove } from '../configuration/bridge-settings/index.ts';
import type { Effort, ModelInfo, ProviderEvent } from '../../../core/src/contracts/provider.ts';

export type { Effort, ModelInfo, PlanUsage, ProviderEvent } from '../../../core/src/contracts/provider.ts';

/** A read-only @ai note answer, rather than an interactive chat turn. */
export type TurnMode = 'worker';

export type TurnRequest = {
  preview?: boolean;
  capture?: (view: PromptView) => void;
  askLimit?: AskLimit;
  limits?: WorkLimits;
  contextWindowTokens?: number;
  chatId: string;
  turnId: string;
  /** Full transcript including the new user message (already filtered for this provider's locality). */
  messages: StoredMessage[];
  model: string;
  effort: Effort;
  /** The user turned web search on for this message (only for providers with webSearch). */
  web: boolean;
  mode?: TurnMode;
  options?: ChatOptions;
  /** Privacy-verified RAG context kept only in memory for this provider invocation. */
  retrievalContext?: string;
  signal: AbortSignal;
  emit: (event: ProviderEvent) => void;
};

/** Who a prompt or a context block is being put together for. */
export type TurnInfo = {
  passages?: NotePassages;
  preview?: boolean;
  attachedChars?: number;
  cliMemoryWords?: number;
  memoryChars?: number;
  notice?: (message: string, code?: WarningCode) => void;
  chatId: string;
  turnId: string;
  locality: Locality;
  /** The recipient that received the attached page context; context versions never cross it. */
  providerId?: string;
  /**
   * The recipient still holds the pages attached earlier in this chat (a resumed Claude or Codex session),
   * so an unchanged page need not be sent again. Everyone else re-reads only the typed messages
   * and must get every attached page each time.
   */
  keepsContext?: boolean;
  mode?: TurnMode;
  auto?: AutoApprove;
};

export type TurnResult = {
  stopReason: 'end' | 'cancelled' | 'error';
  usage?: Record<string, number>;
  error?: string;
  /** It ran in fast mode. */
  fast?: boolean;
};

export type ConsultRequest = {
  limits?: WorkLimits;
  notice?: (message: string) => void;
  model: string;
  question: string;
  signal?: AbortSignal;
};

export interface Provider {
  readonly id: string;
  readonly label: string;
  /** 'cloud' means content leaves the Mac. Drives the privacy filter and consent cards. */
  readonly locality: Locality;
  /** A paid API-key provider. Its turn gets the configurable accidental-loop safety deadline. */
  readonly api?: true;
  /** Can search the web when the user asks for it (per message). */
  readonly webSearch?: boolean;
  /** Accepts an image attached by the user, rather than only its filename. */
  readonly imageInput?: boolean;
  readonly pdfInput?: boolean;
  /** Last discovery failure, when the model list may be incomplete. */
  readonly executablePath?: string;
  readonly catalogError?: string | undefined;
  models(): Promise<ModelInfo[]>;
  preview?(request: TurnRequest): Promise<PromptView>;
  steer?(chatId: string, turnId: string, text: string): Promise<boolean>;
  runTurn(turnRequest: TurnRequest): Promise<TurnResult>;
  /** You agreed to share a chat's earlier text with this provider. */
  onShared?(chatId: string): Promise<void>;
  /** One question and one answer: no chat, no notes, no tools. */
  consult?(consultRequest: ConsultRequest): Promise<string>;
  /** Removes what this provider keeps on disk, apart from what it still needs. */
  forget?(retainedChatMetadata: ChatMeta[]): Promise<void>;
  /**
   * Summarizes the earlier part of a chat inside the provider's own session, so later turns have
   * room. Only Claude can be asked to: Codex compresses its session by itself, and the others re-send
   * the chat each turn.
   */
  compact?(compactRequest: CompactRequest): Promise<CompactResult>;
}

export type CompactRequest = { chatId: string; model: string; signal: AbortSignal };
/** Context size before and after, as the provider reports it; absent when it doesn't say. */
export type CompactResult = { preTokens?: number; postTokens?: number };
