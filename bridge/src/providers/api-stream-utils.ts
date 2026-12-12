import type { ApiRequestOptions } from './api-protocol-types.ts';

const RETRIES = 2;
const MAX_RETRY_WAIT_MS = 20_000;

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
    const retryTimer = setTimeout(resolve, delayMilliseconds);
    signal.addEventListener('abort', () => (clearTimeout(retryTimer), resolve()), { once: true });
  });
}

/** The provider's own words, if it sent any. Never includes the request, so never the key. */
async function readApiErrorMessage(httpResponse: Response): Promise<string> {
  const responseBody = await httpResponse.text().catch(() => '');
  try {
    const parsedError = JSON.parse(responseBody) as unknown;
    // Gemini's compatible endpoint wraps its error in a list.
    const errorEnvelope = (Array.isArray(parsedError) ? parsedError[0] : parsedError) as { error?: { message?: unknown } | string; message?: unknown };
    const errorMessage = typeof errorEnvelope.error === 'string' ? errorEnvelope.error : (errorEnvelope.error?.message ?? errorEnvelope.message);
    if (typeof errorMessage === 'string' && errorMessage !== '') return errorMessage.slice(0, 300);
  } catch {
    // Not JSON: the status has to do.
  }
  return `status ${httpResponse.status}`;
}

/** POSTs and returns the open stream. Rate limits, overloads and lost connections are retried; nothing else is. */
export async function openApiEventStream(requestOptions: ApiRequestOptions, requestHeaders: Record<string, string>, requestBody: unknown): Promise<Response> {
  for (let retryAttempt = 0; ; retryAttempt++) {
    let httpResponse: Response;
    try {
      httpResponse = await fetch(requestOptions.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...requestHeaders },
        body: JSON.stringify(requestBody),
        signal: requestOptions.signal,
      });
    } catch (error) {
      if (requestOptions.signal.aborted) throw error;
      if (retryAttempt >= RETRIES) throw new Error(`Could not reach ${requestOptions.label}.`);
      await waitForRetryDelay(1000 * 2 ** retryAttempt, requestOptions.signal);
      continue;
    }
    if (httpResponse.ok) return httpResponse;
    const canRetry = httpResponse.status === 429 || httpResponse.status >= 500;
    if (canRetry && retryAttempt < RETRIES) {
      const retryAfterSeconds = Number(httpResponse.headers.get('retry-after'));
      await httpResponse.body?.cancel();
      await waitForRetryDelay(Math.min(retryAfterSeconds > 0 ? retryAfterSeconds * 1000 : 1000 * 2 ** retryAttempt, MAX_RETRY_WAIT_MS), requestOptions.signal);
      continue;
    }
    if (httpResponse.status === 401 || httpResponse.status === 403) {
      throw new ApiError(httpResponse.status, `${requestOptions.label} refused the API key. Check it, then add it again (see: node bin/logseq-ai-bridge.ts keys).`);
    }
    throw new ApiError(httpResponse.status, `${requestOptions.label}: ${await readApiErrorMessage(httpResponse)}`);
  }
}

/** The JSON of each `data:` line. All three formats put one event on one line. */
export async function* iterateServerSentEvents(httpResponse: Response): AsyncGenerator<any> {
  if (!httpResponse.body) return;
  const decoder = new TextDecoder();
  let pendingEventText = '';
  for await (const responseChunk of httpResponse.body) {
    pendingEventText += decoder.decode(responseChunk as Uint8Array, { stream: true });
    let lineBreakIndex: number;
    while ((lineBreakIndex = pendingEventText.indexOf('\n')) !== -1) {
      const eventLine = pendingEventText.slice(0, lineBreakIndex).trimEnd();
      pendingEventText = pendingEventText.slice(lineBreakIndex + 1);
      if (!eventLine.startsWith('data:')) continue;
      const eventPayload = eventLine.slice(5).trim();
      if (eventPayload === '[DONE]') return;
      if (eventPayload !== '') yield JSON.parse(eventPayload);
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
