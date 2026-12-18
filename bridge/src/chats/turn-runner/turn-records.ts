import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import type { AuditLog } from '../../observability/audit-log/index.ts';
import type { NoteContext } from '../../rag/note-sources.ts';
import type { ChatStore } from '../chat-store/index.ts';
import type { RunningTurn, StartTurnInput } from './types.ts';

/** Stores the user message with what it was sent with, and the choices the next one starts from. */
export async function storeRequest(
  store: ChatStore,
  turn: RunningTurn,
  { input, foundNotes }: { input: StartTurnInput; foundNotes: NoteContext | undefined },
): Promise<void> {
  const { chatId, turnId, provider, modelId, web, options } = turn;
  const { text, attachments = [], contextItems } = input;
  await store.append(chatId, {
    role: 'user',
    parts: [...(text === '' ? [] : [{ type: 'text' as const, text }]), ...attachments],
    meta: {
      turnId,
      provider: provider.id,
      locality: provider.locality,
      contextUuids: input.contextUuids,
      ...(contextItems ? { contextItems: contextItems.map((item) => ({ ...item })) } : {}),
      ...(foundNotes && foundNotes.sources.length > 0 ? { ragSources: foundNotes.sources } : {}),
      ...(web ? { web: true } : {}),
      ...(input.mode ? { mode: input.mode } : {}),
      ...(input.display ? { display: input.display } : {}),
    },
  });
  await store.update(chatId, {
    provider: provider.id,
    model: modelId,
    effort: input.effort,
    options: { ...options, web },
  });
}

/** Tells the panel and the audit log that a turn began, and which notes went with it. */
export async function announceTurn(
  audit: AuditLog,
  turn: RunningTurn,
  foundNotes: NoteContext | undefined,
): Promise<void> {
  const { chatId, turnId, provider, modelId, effort, web, events } = turn;
  const { locality } = provider;
  events.append(BRIDGE_EVENT.turnStart, { provider: provider.id, model: modelId, effort, locality, web }, turnId);
  if (foundNotes && foundNotes.sources.length > 0) await announceFoundNotes(audit, turn, foundNotes);

  await audit.record({
    kind: 'turn.start',
    chatId,
    turnId,
    provider: provider.id,
    model: modelId,
    effort,
    locality,
    sentUuids: [],
    ...(web ? { web: true } : {}),
  });
}

async function announceFoundNotes(
  audit: AuditLog,
  turn: RunningTurn,
  { sources, sentUuids }: NoteContext,
): Promise<void> {
  const { chatId, turnId, provider, events } = turn;
  events.append(
    BRIDGE_EVENT.ragContext,
    { state: 'ready', sources, sourceCount: sources.length, partial: false },
    turnId,
  );
  if (sentUuids.length === 0) return;

  const { locality } = provider;
  await audit.record({ kind: 'tool', chatId, turnId, tool: 'rag_context', locality, sentUuids });
}
