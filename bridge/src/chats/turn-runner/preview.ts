import { randomUUID } from 'node:crypto';
import { transcriptFor } from '../chat-store/index.ts';
import type { ChatMeta, ChatStore } from '../chat-store/index.ts';
import type { PreparedTurn, StartTurnInput } from './types.ts';
import type { FoundNotesDependencies } from './found-notes.ts';
import type { Provider } from '../../providers/provider-types.ts';

type Preview = FoundNotesDependencies & {
  chat: ChatMeta | null;
  chatId: string;
  store: ChatStore;
  input: StartTurnInput;
  prepared: PreparedTurn;
};
const PREVIEW_TIMEOUT_MS = 60_000;

async function previewMessages({ chat, chatId, input, store, prepared: { provider } }: Preview, turnId: string) {
  const messages = chat ? transcriptFor(await store.messages(chatId), provider, chat.shares?.[provider.id]?.upTo) : [];
  messages.push({
    id: turnId,
    ts: Date.now(),
    role: 'user',
    parts: [{ type: 'text', text: input.text }, ...(input.attachments ?? [])],
    meta: {
      contextUuids: input.contextUuids,
      ...(input.contextItems ? { contextItems: input.contextItems } : {}),
    },
  });

  return messages;
}

async function previewNotes(
  { chatId, input, notes: source, review, prepared: { provider } }: Preview,
  turnId: string,
  signal: AbortSignal,
) {
  const notes = input.retrieved?.length ? await source?.render(input.retrieved, provider.locality, signal) : undefined;
  const reviewed =
    notes &&
    (await review?.reviewText(notes.text, {
      chatId,
      turnId,
      preview: true,
      what: 'retrieved notes',
      sourceUuids: notes.sentUuidsBySource,
    }));
  return reviewed?.text ?? notes?.text;
}

export async function previewTurn(options: Preview, preview: NonNullable<Provider['preview']>) {
  const { prepared, chatId, input } = options;
  const turnId = randomUUID();
  const messages = await previewMessages(options, turnId);
  const warnings: string[] = [];
  const signal = AbortSignal.timeout(PREVIEW_TIMEOUT_MS);
  const retrievalContext = await previewNotes(options, turnId, signal);
  const view = await preview({
    chatId,
    turnId,
    signal,
    messages,
    preview: true,
    model: prepared.modelId,
    effort: input.effort,
    limits: prepared.limits,
    contextWindowTokens: prepared.contextWindowTokens,
    web: prepared.web,
    options: prepared.options,
    ...(retrievalContext ? { retrievalContext } : {}),
    emit: (event) => {
      if (event.type === 'notice') warnings.push(event.message);
    },
  });
  view.warnings.push(...warnings);

  return view;
}
