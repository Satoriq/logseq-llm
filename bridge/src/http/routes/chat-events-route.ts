import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';
import { MS_PER_SECOND } from '../../../../core/src/shared/units.ts';
import { sseFrame } from '../../chats/chat-event-log/index.ts';
import type { EventLog } from '../../chats/chat-event-log/index.ts';
import type { ChatMeta } from '../../chats/chat-store/index.ts';
import { badRequest } from '../http-error.ts';
import type { RouteContext } from './route-context.ts';

const EVENT_SEQUENCE_NUMBER = /^\d{1,12}$/;
const WAIT_SECONDS = /^\d{1,3}$/;
const SSE_HEARTBEAT_MS = 15_000;
const MAX_LONG_POLL_S = 25;

type EventSubscription = {
  chatId: string;
  eventLog: EventLog;
  /** The last event the panel already has. */
  after: number;
  /** Panels that can show approval cards say so; without one, approvals fail fast instead of hanging. */
  canApprove: boolean;
};

export async function sendChatEvents(context: RouteContext, { id: chatId }: ChatMeta): Promise<void> {
  const { request, url, dependencies } = context;
  const after = url.searchParams.get('after') ?? '0';
  if (!EVENT_SEQUENCE_NUMBER.test(after)) throw badRequest('"after" must be a non-negative integer');

  const subscription: EventSubscription = {
    chatId,
    eventLog: dependencies.turns.eventLog(chatId),
    after: Number(after),
    canApprove: (url.searchParams.get('caps') ?? '').split(',').includes('approvals'),
  };
  const wantsStream = (request.headers.accept ?? '').includes('text/event-stream');
  if (wantsStream) streamEvents(context, subscription);
  else await sendNewEvents(context, subscription);
}

/** Long-poll fallback (works through logseq.Request, which can't stream). */
async function sendNewEvents(
  { request, url, dependencies, reply }: RouteContext,
  { chatId, eventLog, after, canApprove }: EventSubscription,
): Promise<void> {
  const requestedWait = url.searchParams.get('wait') ?? '0';
  if (!WAIT_SECONDS.test(requestedWait)) throw badRequest('"wait" must be seconds');

  const wait = Math.min(Number(requestedWait), MAX_LONG_POLL_S);
  if (canApprove) dependencies.approvals?.uiSeen(chatId);

  if (wait > 0) {
    const abortController = new AbortController();
    request.on('close', () => abortController.abort());
    await eventLog.waitForNew(after, wait * MS_PER_SECOND, abortController.signal);
  }

  const { events, gap } = eventLog.since(after);
  reply({ epoch: eventLog.epoch, events, gap, lastSeq: eventLog.lastSeq });
}

function streamEvents(
  { request, response, corsHeaders, dependencies }: RouteContext,
  { chatId, eventLog, after, canApprove }: EventSubscription,
): void {
  response.writeHead(HTTP_STATUS.ok, {
    ...corsHeaders,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const { events: backlog, gap } = eventLog.since(after);
  response.write(`retry: 2000\n\n`);
  // A panel that was following the previous bridge sees the new epoch here, even in a quiet chat.
  response.write(sseFrame({ seq: 0, epoch: eventLog.epoch, type: 'log.hello', ts: Date.now(), data: {} }));
  if (gap) response.write(`data: ${JSON.stringify({ type: 'log.gap', epoch: eventLog.epoch, seq: 0 })}\n\n`);

  for (const event of backlog) response.write(sseFrame(event));
  const unsubscribe = eventLog.subscribe((event) => {
    response.write(sseFrame(event));
  });
  const heartbeat = setInterval(() => response.write(': ping\n\n'), SSE_HEARTBEAT_MS);
  const detach = canApprove && dependencies.approvals ? dependencies.approvals.uiAttach(chatId) : () => undefined;

  const closeStream = (): void => {
    clearInterval(heartbeat);
    detach();
    unsubscribe();
  };

  request.on('close', closeStream);
  response.on('close', closeStream);
}
