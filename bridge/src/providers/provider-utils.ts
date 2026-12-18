import { isLowercaseUuid } from '../../../core/src/shared/guards.ts';
import { messageText } from '../chats/chat-store/index.ts';
import type { StoredMessage } from '../chats/chat-store/index.ts';
import type { Effort, Provider } from './provider-types.ts';

/** Picker levels. Each model lists the ones it supports (see docs/PLAN.md §2, Q3). */
export const EFFORTS = [
  'auto',
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
] as const satisfies readonly Effort[];

export function isEffort(value: unknown): value is Effort {
  return typeof value === 'string' && (EFFORTS as readonly string[]).includes(value);
}

/** The first line in every provider prompt. Providers choose the wording of their web-search state. */
export function formatTodayLine(currentTime: Date, webSearchState: string): string {
  const padDateComponent = (dateComponent: number): string => String(dateComponent).padStart(2, '0');
  const weekday = currentTime.toLocaleDateString('en-US', { weekday: 'long' });
  const formattedDate = `${weekday} ${currentTime.getFullYear()}-${padDateComponent(currentTime.getMonth() + 1)}-${padDateComponent(currentTime.getDate())}, ${padDateComponent(currentTime.getHours())}:${padDateComponent(currentTime.getMinutes())} local time`;
  return `(Today is ${formattedDate}. Web search: ${webSearchState}.)`;
}

/** Both CLIs name sessions with a UUID. Anything else never reaches a command line or a path. */
export function isSessionId(value: string | undefined): value is string {
  return value !== undefined && isLowercaseUuid(value);
}

/** Where the messages start that a provider's saved session hasn't seen: after its own last reply. */
export function firstUnseenIndex(conversationMessages: readonly StoredMessage[], providerId: string): number {
  const lastReplyIndex = conversationMessages
    .slice(0, -1)
    .findLastIndex((message) => message.role === 'assistant' && message.meta?.provider === providerId);
  return lastReplyIndex + 1;
}

/** Formats earlier messages, leaving the newest message to the caller's prompt. */
export function formatPriorConversation(conversationMessages: readonly StoredMessage[], startingIndex = 0): string {
  const priorMessages = conversationMessages.slice(startingIndex, -1);
  if (priorMessages.length === 0) return '';

  const transcriptLines = priorMessages.map(
    (storedMessage) => `${storedMessage.role === 'user' ? 'User' : 'Assistant'}: ${messageText(storedMessage)}`,
  );
  return `Conversation so far (earlier turns):\n${transcriptLines.join('\n\n')}\n\n`;
}

/** Keeps only numeric usage fields from untrusted provider event data. */
export function readNumericUsage(usageValue: unknown): Record<string, number> | undefined {
  if (!usageValue || typeof usageValue !== 'object' || Array.isArray(usageValue)) return undefined;

  const numericUsageFields: Record<string, number> = {};

  for (const [usageKey, fieldValue] of Object.entries(usageValue as Record<string, unknown>)) {
    if (typeof fieldValue === 'number') numericUsageFields[usageKey] = fieldValue;
  }

  return Object.keys(numericUsageFields).length > 0 ? numericUsageFields : undefined;
}

/** The requested model, or the first available non-test model when none is requested. */
export async function pickModel(
  availableProviders: Provider[],
  requestedModel?: { provider: string; model: string },
): Promise<{ provider: Provider; model: string } | null> {
  for (const provider of availableProviders) {
    if (provider.id === 'echo' && !requestedModel) continue;
    if (requestedModel && provider.id !== requestedModel.provider) continue;

    const providerModels = await provider.models();
    const matchingModel = requestedModel
      ? providerModels.find((modelInfo) => modelInfo.id === requestedModel.model)
      : providerModels[0];
    if (matchingModel) return { provider, model: matchingModel.id };
  }

  return null;
}
