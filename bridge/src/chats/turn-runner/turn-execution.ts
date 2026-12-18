import type { PromptReceipts } from '../../../../core/src/prompts/prompt-receipts.ts';
import type { ToolApprovalPort } from '../../../../core/src/tools/tool-runner.ts';
import { limitQuestion } from '../limit-question.ts';
import { graphReadScope } from '../../tools/logseq-cli/retry.ts';
import { BRIDGE_EVENT, providerEventBody } from '../../../../core/src/contracts/bridge-events.ts';
import type { AuditLog } from '../../observability/audit-log/index.ts';
import { log } from '../../observability/bridge-logger/index.ts';
import type { ProviderEvent } from '../../providers/provider-types.ts';
import { transcriptFor } from '../chat-store/index.ts';
import type { ChatStore, StoredMessage } from '../chat-store/index.ts';
import type { ApiWatchdogs } from './api-watchdogs.ts';
import type { RunningTurn } from './types.ts';

/** `at()` index of the message before the one this turn answers. */
const PRECEDING_MESSAGE_INDEX = -2;

export type TurnExecutionDependencies = {
  prompts: PromptReceipts;
  approvals?: ToolApprovalPort;
  store: ChatStore;
  audit: AuditLog;
  watchdogs: ApiWatchdogs;
};

export type TurnOutcome = {
  stopReason: string;
  usage?: Record<string, number> | undefined;
  fast: boolean;
};

/** Calls the provider and stores its reply, even a partial one. Never rejects: failures become the outcome. */
export async function executeTurn(
  dependencies: TurnExecutionDependencies,
  turn: RunningTurn,
  retrievalContext: string | undefined,
): Promise<TurnOutcome> {
  const replyParts: string[] = [];

  const emit = (event: ProviderEvent): void => {
    if (turn.active.controller.signal.aborted) return;
    if (event.type === 'text.delta') replyParts.push(event.text);

    reportProviderEvent(dependencies, turn, event);
  };

  const outcome = await callProvider(dependencies, turn, { emit, retrievalContext }).catch((error: unknown) =>
    failedOutcome(dependencies, turn, error),
  );
  await storeReply(dependencies, turn, { text: replyParts.join(''), outcome });
  return outcome;
}

async function callProvider(
  dependencies: TurnExecutionDependencies,
  turn: RunningTurn,
  call: { emit: (event: ProviderEvent) => void; retrievalContext: string | undefined },
): Promise<TurnOutcome> {
  const { chatId, turnId, provider, mode, active, events } = turn;
  const messages = await visibleMessages(dependencies.store, turn);
  const { signal } = active.controller;
  // Stopped before the model was called (e.g. Abort on a banned-words card): send nothing.
  if (signal.aborted) return { stopReason: 'cancelled', fast: false };

  const notice = (message: string, code: 'graph.timeout' | 'graph.retry'): void =>
    call.emit({ type: 'notice', message, code });
  const askLimit = limitQuestion(dependencies.approvals, turn);
  const result = await graphReadScope.run({ limits: turn.limits, signal, notice, askLimit }, () =>
    provider.runTurn({
      capture: (view) => dependencies.prompts.save(chatId, turnId, view),
      askLimit,
      limits: turn.limits,
      contextWindowTokens: turn.contextWindowTokens,
      chatId,
      turnId,
      messages,
      model: turn.modelId,
      effort: turn.effort,
      web: turn.web,
      ...(mode ? { mode } : {}),
      options: turn.options,
      ...(call.retrievalContext ? { retrievalContext: call.retrievalContext } : {}),
      signal,
      emit: call.emit,
    }),
  );
  const stopReason = dependencies.watchdogs.interruption(active) ?? result.stopReason;

  if (stopReason === 'error') {
    events.append(BRIDGE_EVENT.error, { message: result.error ?? 'provider error' }, turnId);
  }

  return { stopReason, usage: result.usage, fast: result.fast === true };
}

/** The transcript as this provider may see it. The chat says so when that leaves out the message before. */
async function visibleMessages(store: ChatStore, turn: RunningTurn): Promise<StoredMessage[]> {
  const { chatId, turnId, provider, events } = turn;
  const chatMessages = await store.messages(chatId);
  const chat = await store.get(chatId);
  const visible = transcriptFor(chatMessages, provider, chat?.shares?.[provider.id]?.upTo);
  const precedingMessage = chatMessages.at(PRECEDING_MESSAGE_INDEX);

  if (precedingMessage && !visible.includes(precedingMessage)) {
    const message = `${provider.label} can't see the earlier messages in this chat, because you didn't share them.`;
    events.append(BRIDGE_EVENT.notice, { message }, turnId);
  }

  return visible;
}

function reportProviderEvent(
  { audit }: TurnExecutionDependencies,
  { chatId, turnId, provider, events }: RunningTurn,
  event: ProviderEvent,
): void {
  // Hosted tools are logged as having happened, never with the query.
  if (
    event.type === 'tool.start' &&
    (event.name === 'web_search' || event.name === 'image_generation' || event.name === 'subagent')
  ) {
    void audit.record({ kind: 'tool', chatId, turnId, tool: event.name, locality: provider.locality });
  }

  const { type, data } = providerEventBody(event);
  events.append(type, data, turnId);
}

function failedOutcome(
  { watchdogs }: TurnExecutionDependencies,
  { turnId, provider, active, events }: RunningTurn,
  error: unknown,
): TurnOutcome {
  const interruption = watchdogs.interruption(active);
  if (interruption) return { stopReason: interruption, fast: false };

  // The event still gives the user the provider's message and is discarded with the chat.
  // The durable bridge log intentionally keeps neither ids nor error text from a chat.
  log.error('turn failed', { provider: provider.id });
  events.append(BRIDGE_EVENT.error, { message: (error as Error).message }, turnId);
  return { stopReason: 'error', fast: false };
}

async function storeReply(
  { store }: TurnExecutionDependencies,
  turn: RunningTurn,
  { text, outcome }: { text: string; outcome: TurnOutcome },
): Promise<void> {
  if (text === '') return;

  const { chatId, turnId, provider } = turn;

  try {
    await store.append(chatId, {
      role: 'assistant',
      parts: [{ type: 'text', text }],
      meta: {
        turnId,
        provider: provider.id,
        model: turn.modelId,
        effort: turn.effort,
        locality: provider.locality,
        stopReason: outcome.stopReason,
        ...(outcome.fast ? { fast: true } : {}),
      },
    });
  } catch {
    turn.events.append(
      BRIDGE_EVENT.error,
      { message: 'The reply could not be saved. Copy it now and check disk space and file permissions.' },
      turnId,
    );
    log.error('could not store assistant message', { provider: provider.id });
  }
}
