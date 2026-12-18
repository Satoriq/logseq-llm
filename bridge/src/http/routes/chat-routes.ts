import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';
import { INBOX_CHAT_ID } from '../../automation/graph-request-worker/index.ts';
import { isChatId } from '../../chats/chat-store/index.ts';
import type { ChatMeta } from '../../chats/chat-store/index.ts';
import type { StartTurnInput } from '../../chats/turn-runner/index.ts';
import { APPS_CHAT_ID } from '../../mcp/client-connections/index.ts';
import { isEffort } from '../../providers/provider-utils.ts';
import { parseChatAttachments } from '../attachment-parser.ts';
import {
  parseChatContext,
  parseChatOptions,
  parseClientRetrieved,
  parseImportedMessages,
} from '../chat-request-parsers.ts';
import { isUuid, MAX_HTTP_BODY_BYTES, optionalString, readJsonBody } from '../request-body.ts';
import { badRequest, HttpError, notFound } from '../http-error.ts';
import { sendChatEvents } from './chat-events-route.ts';
import { forgetChatLogLines } from './chat-log-scrubber.ts';
import type { RouteContext, RouteHandler, Routes } from './route-context.ts';

const MAX_CHAT_TITLE_CHARS = 200;

const MAX_STEER_CHARS = 16000;
const MAX_ID_CHARS = 64;

/** Chats the Bridge itself keeps: they are not listed with yours and can't be deleted. */
const BUILT_IN_CHAT_IDS: ReadonlySet<string> = new Set([APPS_CHAT_ID, INBOX_CHAT_ID]);

/** Chats, their messages and the turn that runs in each. */
export const CHAT_ROUTES: Routes = {
  'GET chats': listChats,
  'POST preview': async ({ request, dependencies, reply }) =>
    reply(await dependencies.turns.preview(null, turnInputFrom(await chatBody(request)))),
  'POST chats/:id/preview': forChat(async ({ request, dependencies, reply }, chat) =>
    reply(await dependencies.turns.preview(chat, turnInputFrom(await chatBody(request)))),
  ),
  'GET chats/:id/prompt': forChat(({ url, dependencies, reply }, chat) => {
    const receipt = dependencies.turns.prompts.get(chat.id, url.searchParams.get('turn') ?? '');

    if (!receipt) {
      throw notFound('Prompt expired or unavailable. Recent prompts are held in memory for up to 15 minutes.');
    }

    reply(receipt);
  }),
  'POST chats': createChat,
  'GET chats/:id': forChat(showChat),
  'GET chats/:id/events': forChat(sendChatEvents),
  'POST chats/:id/steer': forChat(async ({ request, dependencies, reply }, chat) => {
    const body = await chatBody(request);
    const text = optionalString(body, 'text', MAX_STEER_CHARS)?.trim();
    const turnId = optionalString(body, 'turnId', MAX_ID_CHARS);
    if (!text || !turnId || !isUuid(turnId)) throw badRequest('A turn ID and text are required');

    if (!(await dependencies.turns.steer(chat.id, turnId, text))) {
      throw new HttpError(
        HTTP_STATUS.conflict,
        'This Codex turn cannot accept steering. Send a regular follow-up instead.',
      );
    }

    reply({ ok: true });
  }),
  'POST chats/:id/messages': forChat(sendMessage),
  'GET chats/:id/share': forChat(showShareState),
  'POST chats/:id/share': forChat(answerShare),
  'POST chats/:id/save': forChat(saveChat),
  'POST chats/:id/delete': forChat(deleteChat),
  'POST chats/:id/compact': forChat(compactChat),
  'POST chats/:id/cancel': forChat(({ dependencies, reply }, { id }) => {
    reply({ cancelled: dependencies.turns.cancel(id) });
  }),
  'POST chats/:id/continue': forChat(continueTurn),
};

/** Loads the chat the path names, so that no handler runs for one that does not exist. */
function forChat(handler: (context: RouteContext, chat: ChatMeta) => Promise<void> | void): RouteHandler {
  return async (context) => {
    const { resourceId, dependencies } = context;
    const chat = isChatId(resourceId) ? await dependencies.store.get(resourceId) : null;
    if (!chat) throw notFound('chat not found');

    await handler(context, chat);
  };
}

async function listChats({ dependencies, reply }: RouteContext): Promise<void> {
  const chats = await dependencies.store.list();
  reply({ chats: chats.filter((chat) => !BUILT_IN_CHAT_IDS.has(chat.id)) });
}

function chatBody(request: RouteContext['request']) {
  return readJsonBody(request, Infinity);
}

async function createChat({ request, dependencies, reply }: RouteContext): Promise<void> {
  const body = await chatBody(request);
  const imported = parseImportedMessages(body.imported);
  const chat = await dependencies.store.create(optionalString(body, 'title', MAX_CHAT_TITLE_CHARS));

  // A browser-local chat handed to a Bridge model: kept local until you share it.
  for (const message of imported) {
    await dependencies.store.append(chat.id, {
      role: message.role,
      parts: [{ type: 'text', text: message.text }],
      meta: { locality: 'local', provider: 'browser-local' },
    });
  }

  if (imported.length > 0) {
    void dependencies.audit?.record({
      kind: 'settings',
      chatId: chat.id,
      tool: 'import_chat',
      outcome: `${imported.length} message(s) from a browser-local chat, kept local until shared`,
    });
  }

  reply({ chat }, HTTP_STATUS.created);
}

async function showChat({ dependencies, reply }: RouteContext, chat: ChatMeta): Promise<void> {
  const { store, turns, approvals } = dependencies;
  const { queue, ...view } = chat;
  // Take the stream cursor before awaiting disk. Activity written after this point will be
  // delivered by the subscription, rather than rendered twice from the saved receipt.
  const eventLog = turns.eventLog(chat.id);
  const { lastSeq } = eventLog;
  const [messages, activity] = await Promise.all([store.messages(chat.id), store.activities(chat.id)]);
  reply({
    chat: view,
    messages,
    activity: activity.filter((event) => event.epoch !== eventLog.epoch || event.seq <= lastSeq),
    busy: turns.isBusy(chat.id),
    queue: queue ?? [],
    lastSeq,
    epoch: eventLog.epoch,
    approvals: approvals?.pending(chat.id) ?? [],
    timeoutWarning: turns.timeoutWarning(chat.id),
  });
}

async function sendMessage({ request, dependencies, reply }: RouteContext, chat: ChatMeta): Promise<void> {
  const input = turnInputFrom(await chatBody(request));
  const { turnId, queued, queuePosition } = await dependencies.turns.start(chat.id, input);
  reply({ turnId, queued, queuePosition }, HTTP_STATUS.accepted);
}

function turnInputFrom(body: Record<string, unknown>): StartTurnInput {
  const text = optionalString(body, 'text', Number.MAX_SAFE_INTEGER) ?? '';
  const attachments = parseChatAttachments(body);
  if (text.trim() === '' && attachments.length === 0) throw badRequest('"text" or an attachment is required');

  return {
    text,
    ...(attachments.length > 0 ? { attachments } : {}),
    ...modelRequestFrom(body),
    ...noteReferencesFrom(body),
    options: parseChatOptions(body),
  };
}

/** Which model answers, how hard it thinks and whether it may search the web. */
function modelRequestFrom(
  body: Record<string, unknown>,
): Pick<StartTurnInput, 'providerId' | 'effort' | 'model' | 'web'> {
  const providerId = optionalString(body, 'provider', MAX_ID_CHARS);
  if (!providerId) throw badRequest('"provider" is required');

  const effort = body.effort ?? 'auto';
  if (!isEffort(effort)) throw badRequest('"effort" is not a known level');

  const model = optionalString(body, 'model', MAX_HTTP_BODY_BYTES);
  if (body.web !== undefined && typeof body.web !== 'boolean') throw badRequest('"web" must be true or false');

  return { providerId, effort, ...(model !== undefined ? { model } : {}), ...(body.web === true ? { web: true } : {}) };
}

/** The notes a message refers to, as ids only: those the user attached and those the panel's index found. */
function noteReferencesFrom(
  body: Record<string, unknown>,
): Pick<StartTurnInput, 'contextUuids' | 'contextItems' | 'retrieved'> {
  const context = parseChatContext(body);
  const retrieved = parseClientRetrieved(body);
  return {
    contextUuids: context.uuids,
    ...(context.items.length > 0 ? { contextItems: context.items } : {}),
    ...(retrieved !== undefined ? { retrieved } : {}),
  };
}

async function showShareState({ url, dependencies, reply }: RouteContext, { id }: ChatMeta): Promise<void> {
  reply(await dependencies.turns.shareState(id, url.searchParams.get('provider') ?? ''));
}

async function answerShare({ request, dependencies, reply }: RouteContext, { id }: ChatMeta): Promise<void> {
  const body = await readJsonBody(request);
  if (typeof body.share !== 'boolean') throw badRequest('"share" must be true or false');

  const providerId = optionalString(body, 'provider', MAX_ID_CHARS) ?? '';
  await dependencies.turns.share(id, providerId, body.share);
  reply(await dependencies.turns.shareState(id, providerId));
}

async function saveChat({ dependencies, reply }: RouteContext, chat: ChatMeta): Promise<void> {
  if (!dependencies.saveChat) throw notFound();

  if (dependencies.turns.isBusy(chat.id)) {
    throw new HttpError(HTTP_STATUS.conflict, 'a reply is still running in this chat');
  }

  reply({ messages: await dependencies.saveChat(chat) }, HTTP_STATUS.accepted);
}

async function deleteChat({ dependencies, reply }: RouteContext, { id, saved }: ChatMeta): Promise<void> {
  if (BUILT_IN_CHAT_IDS.has(id)) throw badRequest("this chat can't be deleted");

  dependencies.approvals?.rejectAll(id, 'cancelled');
  await dependencies.turns.deleteChat(id);
  await forgetChatLogLines(dependencies.logsDir, id);
  await dependencies.worker?.forgetChat(id);
  await dependencies.audit?.forget(id);
  reply({ deleted: true, ...(saved ? { savedPage: saved.page } : {}) });
}

/** The provider and model are checked by the turn runner. */
async function compactChat({ request, dependencies, reply }: RouteContext, { id }: ChatMeta): Promise<void> {
  const body = await readJsonBody(request);
  const providerId = optionalString(body, 'provider', MAX_ID_CHARS);
  const model = optionalString(body, 'model', MAX_HTTP_BODY_BYTES);
  if (!providerId || !model) throw badRequest('"provider" and "model" are required');

  reply({ compacted: await dependencies.turns.compact(id, providerId, model) });
}

async function continueTurn({ request, dependencies, reply }: RouteContext, { id }: ChatMeta): Promise<void> {
  const turnId = optionalString(await readJsonBody(request), 'turnId', MAX_ID_CHARS);
  if (!turnId || !isUuid(turnId)) throw badRequest('"turnId" must be a turn id');

  reply({ continued: dependencies.turns.continueWithoutTimeout(id, turnId.toLowerCase()) });
}
