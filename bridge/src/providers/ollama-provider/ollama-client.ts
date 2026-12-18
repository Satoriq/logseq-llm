import { request } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';

const REQUEST_TIMEOUT_MS = 5_000;

type OllamaCall = { method: 'GET' | 'POST'; path: string; body?: unknown };

/** Ollama's HTTP API on this Mac. The config only allows a 127.0.0.1 address. */
export class OllamaClient {
  readonly #baseUrl: string;

  constructor(baseUrl: string) {
    this.#baseUrl = baseUrl;
  }

  /** One short request with a JSON answer. Fails when Ollama does not answer in a few seconds. */
  async fetchJson<Answer>(call: OllamaCall, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Answer> {
    const response = await this.#send(call, AbortSignal.timeout(timeoutMs));
    const text = await readResponseBody(response);
    if (response.statusCode !== HTTP_STATUS.ok) throw new Error(`Ollama answered ${response.statusCode}`);

    return JSON.parse(text) as Answer;
  }

  /** Starts a chat and returns the open response, one JSON chunk per line. */
  async openChat(body: unknown, signal: AbortSignal): Promise<IncomingMessage> {
    const response = await this.#send({ method: 'POST', path: '/api/chat', body }, signal);
    if (response.statusCode === HTTP_STATUS.ok) return response;

    throw new Error(ollamaError(await readResponseBody(response), response.statusCode));
  }

  #send({ method, path, body }: OllamaCall, signal: AbortSignal): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const serializedBody = body === undefined ? undefined : JSON.stringify(body);
      const headers = serializedBody
        ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(serializedBody) }
        : {};
      // node:http rather than fetch: fetch gives up after 5 minutes without headers, and a long prompt on a laptop can take a while.
      const httpRequest = request(new URL(path, this.#baseUrl), { method, signal, headers }, resolve);
      httpRequest.on('error', reject);
      httpRequest.end(serializedBody);
    });
  }
}

async function readResponseBody(response: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of response) text += String(chunk);
  return text;
}

function ollamaError(responseBody: string, statusCode: number | undefined): string {
  try {
    const errorValue = (JSON.parse(responseBody) as { error?: unknown }).error;
    if (typeof errorValue === 'string' && errorValue !== '') return errorValue;
  } catch {
    // Not JSON: the status has to do.
  }

  return `Ollama answered ${statusCode ?? 'with an error'}`;
}
