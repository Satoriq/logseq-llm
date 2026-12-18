import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';
import { parseJson } from '../../shared/json-utils.ts';
import { BRIDGE_REQUEST_TIMEOUT_MS } from './bridge-client-constants.ts';
import { BridgeError } from './bridge-error.ts';
import { shouldUseProxy } from './transport-failure.ts';
import type { BridgeClientOptions, BridgeRequest, ConnState, HttpResult, ProxyRequest } from './types.ts';

const TIMEOUT = /timed? out|timeout/i;
const TRAILING_SLASHES = /\/+$/;

type HttpRequest = Parameters<ProxyRequest>[0];

function readRetries(request: BridgeRequest, retries = 0): number {
  return request.timeoutMs === undefined && request.method === 'GET' ? retries : 0;
}

function failedResponse({ status, json }: HttpResult): BridgeError {
  const message = (json as { error?: unknown } | null)?.error;
  return new BridgeError(status, typeof message === 'string' ? message : `HTTP ${status}`);
}

/**
 * Carries requests to the local bridge.
 * - direct: fetch from the plugin iframe to http://127.0.0.1:<port>, events streamed over SSE.
 * - proxy:  if direct fetch is blocked (e.g. Chromium's Local Network Access rules), requests
 *           go through logseq.Net (the Logseq app makes them), and events are long-polled.
 */
export class BridgeTransport {
  readonly baseUrl: string;
  mode: ConnState['mode'] = 'direct';
  readonly #token: string;
  readonly #proxy: ProxyRequest | undefined;
  readonly #fetch: typeof fetch;
  readonly #policy: BridgeClientOptions['requestPolicy'];
  readonly #onRetry: BridgeClientOptions['onRetry'];

  constructor(options: BridgeClientOptions) {
    this.baseUrl = options.baseUrl.replace(TRAILING_SLASHES, '');
    this.#token = options.token.trim();
    this.#proxy = options.proxy;
    this.#policy = options.requestPolicy;
    this.#onRetry = options.onRetry;
    this.#fetch = options.fetchImpl ?? fetch.bind(globalThis);
  }

  async request<T>(request: BridgeRequest): Promise<T> {
    const policy = this.#policy?.();
    const retries = readRetries(request, policy?.retries);
    const response = await this.#sendWithRetry(
      {
        url: `${this.baseUrl}${request.path}`,
        method: request.method,
        headers: this.#headers(request.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        timeoutMs: request.timeoutMs ?? policy?.timeoutMs ?? BRIDGE_REQUEST_TIMEOUT_MS,
      },
      retries,
    );
    const isSuccess = response.status >= HTTP_STATUS.ok && response.status < HTTP_STATUS.multipleChoices;
    if (!isSuccess) throw failedResponse(response);

    return response.json as T;
  }

  /** Opens a direct event stream. The proxy cannot stream; it long-polls with `request`. */
  async openStream(path: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const response = await this.#fetch(`${this.baseUrl}${path}`, {
      headers: this.#headers({ Accept: 'text/event-stream' }),
      signal,
    });

    if (!response.ok || !response.body) {
      throw new BridgeError(response.status, `event stream failed (HTTP ${response.status})`);
    }

    return response.body;
  }

  /**
   * A direct network policy failure never produced an HTTP answer. Use Logseq.Net, which
   * originates from the host app instead of the plugin iframe. False when that cannot help.
   */
  fallBackToProxy(error: unknown): boolean {
    if (!this.#proxy || !shouldUseProxy(error)) return false;

    this.mode = 'proxy';
    return true;
  }

  #headers(extra: Record<string, string>): Record<string, string> {
    // The browser may safely probe only `/v1/health` before a user has pasted a token. All
    // protected routes still fail server-side if a token is absent.
    return { ...(this.#token === '' ? {} : { Authorization: `Bearer ${this.#token}` }), ...extra };
  }

  async #sendWithRetry(request: HttpRequest, retries: number): Promise<HttpResult> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#send(request);
      } catch (error) {
        if (!TIMEOUT.test((error as Error).message) || attempt >= retries) throw error;

        this.#onRetry?.(`Bridge read timed out after ${request.timeoutMs} ms. Retrying ${attempt + 1} of ${retries}.`);
      }
    }
  }

  async #send(request: HttpRequest): Promise<HttpResult> {
    if (this.mode === 'proxy') return this.#sendByProxy(request);

    try {
      return await this.#sendDirect(request);
    } catch (error) {
      if (this.fallBackToProxy(error)) {
        if (request.method === 'GET') return this.#sendByProxy(request);

        throw new BridgeError(
          0,
          'Connection lost. The Bridge may have received this request. Check the result before trying again.',
        );
      }

      throw this.#unreachable(error);
    }
  }

  async #sendDirect({ url, timeoutMs, ...request }: HttpRequest): Promise<HttpResult> {
    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), timeoutMs);

    try {
      const response = await this.#fetch(url, { ...request, signal: abortController.signal });
      const responseText = await response.text();
      return { status: response.status, json: responseText ? parseJson(responseText) : null };
    } catch (error) {
      if (abortController.signal.aborted) {
        const detail =
          request.method === 'GET'
            ? 'Check the Bridge or increase the timeout in Settings.'
            : 'The Bridge may still be working. Check the chat before resending.';
        throw new BridgeError(0, `Request timed out after ${timeoutMs} ms. ${detail}`);
      }

      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async #sendByProxy(request: HttpRequest): Promise<HttpResult> {
    if (!this.#proxy) throw new BridgeError(0, 'no proxy transport');

    try {
      return await this.#proxy(request);
    } catch (error) {
      throw this.#unreachable(error);
    }
  }

  #unreachable(error: unknown): BridgeError {
    return new BridgeError(0, `cannot reach the bridge at ${this.baseUrl} (${(error as Error).message})`);
  }
}
