import { LimitDeclined } from '../chats/limit-question.ts';
import type { ApiRequestOptions } from './api-protocol-types.ts';
import { MS_PER_SECOND } from '../../../core/src/shared/units.ts';
import { MAX_ERROR_TEXT_CHARS } from '../../../core/src/shared/text-limits.ts';
import { HTTP_STATUS } from '../../../core/src/contracts/http-status.ts';
import { readRecord } from '../../../core/src/shared/field-readers.ts';
import type { Data } from '../../../core/src/shared/field-readers.ts';

const DATA_FIELD = 'data:';

/** Doubles with each retry, starting at one second. */
function retryBackoffMs(retryAttempt: number): number {
  return MS_PER_SECOND * 2 ** retryAttempt;
}

const RETRIES = 2;
const MAX_TIMER_MS = 2_147_483_647;

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function waitForRetryDelay(delayMilliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();

    const finish = (): void => {
      clearTimeout(retryTimer);
      signal.removeEventListener('abort', finish);
      resolve();
    };

    const retryTimer = setTimeout(finish, delayMilliseconds);
    signal.addEventListener('abort', finish, { once: true });
  });
}

/** The provider's own words, if it sent any. Never includes the request, so never the key. */
async function readApiErrorMessage(httpResponse: Response): Promise<string> {
  const responseBody = await httpResponse.text().catch(() => '');

  try {
    const parsedError = JSON.parse(responseBody) as unknown;
    // Gemini's compatible endpoint wraps its error in a list.
    const errorEnvelope = (Array.isArray(parsedError) ? parsedError[0] : parsedError) as {
      error?: { message?: unknown } | string;
      message?: unknown;
    };
    const errorMessage =
      typeof errorEnvelope.error === 'string'
        ? errorEnvelope.error
        : (errorEnvelope.error?.message ?? errorEnvelope.message);
    if (typeof errorMessage === 'string' && errorMessage !== '') return errorMessage.slice(0, MAX_ERROR_TEXT_CHARS);
  } catch {
    // Not JSON: the status has to do.
  }

  return `status ${httpResponse.status}`;
}

/** POSTs and returns the open stream. Rate limits, overloads and lost connections are retried; nothing else is. */
export async function openApiEventStream(
  { url, label, signal, retries = RETRIES, onRetry, askLimit }: ApiRequestOptions,
  requestHeaders: Record<string, string>,
  requestBody: unknown,
): Promise<Response> {
  const request = {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...requestHeaders },
    body: JSON.stringify(requestBody),
    signal,
  };

  for (let retryAttempt = 0; ; retryAttempt++) {
    signal.throwIfAborted();
    const response = await fetch(url, request).catch(() => null);
    signal.throwIfAborted();
    if (response?.ok) return response;

    await checkFailure(response, label);

    const delayMs = retryDelayMs(response, Math.min(retryAttempt, retries));
    const reason = `${label} ${failureReason(response)}.`;

    if (retryAttempt >= retries) {
      await retryDecision({ response, label, askLimit }, reason, delayMs);
    } else {
      await response?.body?.cancel();
      onRetry?.(`${reason} Retrying ${retryAttempt + 1} of ${retries} in ${delayMs / MS_PER_SECOND} s.`);
    }

    await waitForRetryDelay(delayMs, signal);
  }
}

/** The wait the provider asks for, or a growing one of our own. A lost connection has no response. */
function retryDelayMs(response: Response | null, retryAttempt: number): number {
  const header = response?.headers.get('retry-after');

  if (header) {
    const seconds = Number(header);
    const delay = Number.isFinite(seconds) ? seconds * MS_PER_SECOND : Date.parse(header) - Date.now();
    if (delay >= 0 && delay <= MAX_TIMER_MS) return delay;

    if (delay > MAX_TIMER_MS) {
      throw new Error('The provider requested a retry beyond the timer limit. Try again later.');
    }
  }

  return Math.min(retryBackoffMs(retryAttempt), MAX_TIMER_MS);
}

function failureReason(response: Response | null): string {
  return response ? `returned HTTP ${response.status}` : 'connection failed';
}

async function retryDecision(
  { response, label, askLimit }: { response: Response | null; label: string; askLimit?: ApiRequestOptions['askLimit'] },
  reason: string,
  delayMs: number,
): Promise<void> {
  if (!askLimit) {
    if (response) throw await apiErrorFrom(response, label);

    throw new Error(`Could not reach ${label}.`);
  }

  await response?.body?.cancel();
  const detail = `${reason} Automatic retries are exhausted. Retry this API call once after ${delayMs / MS_PER_SECOND} s? The previous request may already have been billed.`;
  if (!(await askLimit({ kind: 'retry', detail }))) throw new LimitDeclined();
}

async function checkFailure(response: Response | null, label: string): Promise<void> {
  if (response && !isTemporaryFailure(response.status)) throw await apiErrorFrom(response, label);
}

function isTemporaryFailure(status: number): boolean {
  return (
    status === HTTP_STATUS.requestTimeout ||
    status === HTTP_STATUS.tooManyRequests ||
    status >= HTTP_STATUS.internalServerError
  );
}

async function apiErrorFrom(response: Response, label: string): Promise<ApiError> {
  const { status } = response;

  if (status === HTTP_STATUS.unauthorized || status === HTTP_STATUS.forbidden) {
    const advice = 'Check it, then add it again (see: node bin/logseq-ai-bridge.ts keys).';
    return new ApiError(status, `${label} refused the API key. ${advice}`);
  }

  return new ApiError(status, `${label}: ${await readApiErrorMessage(response)}`);
}

/** The error for a stream that reports a failure, with a bounded part of the provider's own words. */
export function streamError(label: string, message: string): Error {
  return new Error(`${label}: ${message.slice(0, MAX_ERROR_TEXT_CHARS)}`);
}

/** The JSON object of each `data:` line. All three formats put one event on one line. */
export async function* iterateServerSentEvents(httpResponse: Response): AsyncGenerator<Data> {
  if (!httpResponse.body) return;

  const decoder = new TextDecoder();
  let pendingEventText = '';

  for await (const responseChunk of httpResponse.body) {
    pendingEventText += decoder.decode(responseChunk as Uint8Array, { stream: true });
    let lineBreakIndex: number;

    while ((lineBreakIndex = pendingEventText.indexOf('\n')) !== -1) {
      const eventLine = pendingEventText.slice(0, lineBreakIndex).trimEnd();
      pendingEventText = pendingEventText.slice(lineBreakIndex + 1);
      if (!eventLine.startsWith(DATA_FIELD)) continue;

      const eventPayload = eventLine.slice(DATA_FIELD.length).trim();
      if (eventPayload === '[DONE]') return;
      if (eventPayload !== '') yield readRecord(JSON.parse(eventPayload));
    }
  }
}

/** A tool call's arguments. Text that isn't JSON stays text, and ToolRunner tells the model so. */
export function parseToolArguments(argumentText: string): unknown {
  if (argumentText.trim() === '') return {};

  try {
    return JSON.parse(argumentText);
  } catch {
    return argumentText;
  }
}
