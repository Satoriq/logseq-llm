import type { IncomingMessage, ServerResponse } from 'node:http';
import { PAIRING_PATH } from '../../../../core/src/contracts/bridge-pairing.ts';
import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';
import { TurnError } from '../../chats/turn-runner/index.ts';
import { BRIDGE_NAME } from '../../configuration/bridge-configuration/index.ts';
import { log } from '../../observability/bridge-logger/index.ts';
import { bearerFrom, scopeForToken } from '../../security/token-authentication/index.ts';
import { readJsonBody } from '../request-body.ts';
import { HttpError } from '../http-error.ts';
import { pairingReply } from '../pairing-route.ts';
import { corsHeaders, sendJson } from '../http-response-utils.ts';
import { routeRequest } from '../routes/api-router.ts';
import type { ServerDeps } from './types.ts';

const MCP_PATH = '/mcp';
const HEALTH_PATH = '/v1/health';

/**
 * Checks, in order, for every request:
 *  1. Host header must be exactly 127.0.0.1:<port>  (DNS-rebinding defense)
 *  2. Origin, when present, must be in allowedOrigins (exact match)
 *  3. CORS preflight answered only for allowed origins
 *  4. Bearer token with the right scope (except the minimal /v1/health, and /v1/pair with its one-time secret)
 *  5. JSON bodies only, max 12 MB (enough for bounded image attachments)
 */
export class RequestHandler {
  readonly #dependencies: ServerDeps;
  readonly #allowedOrigins: ReadonlySet<string>;
  /** The port in use, which differs from the configured one when that is 0. */
  readonly #port: () => number;

  constructor(dependencies: ServerDeps, port: () => number) {
    this.#dependencies = dependencies;
    this.#allowedOrigins = new Set(dependencies.allowedOrigins);
    this.#port = port;
  }

  async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    logWhenFinished(request, response);

    const host = `127.0.0.1:${this.#port()}`;
    if (request.headers.host !== host) throw new HttpError(HTTP_STATUS.forbidden, 'bad host');

    const origin = this.#requireAllowedOrigin(request);

    if (request.method === 'OPTIONS') {
      sendPreflight(request, response);
      return;
    }

    const url = new URL(request.url ?? '/', `http://${host}`);

    if (url.pathname === MCP_PATH) {
      await this.#handleMcp(request, response);
      return;
    }

    const headers = corsHeaders(origin);
    const tokenlessBody = await this.#answerWithoutToken(request, url.pathname);

    if (tokenlessBody) {
      sendJson(response, { status: HTTP_STATUS.ok, body: tokenlessBody, headers });
      return;
    }

    const scope = scopeForToken(bearerFrom(request.headers.authorization), this.#dependencies.tokens);
    if (!scope) throw new HttpError(HTTP_STATUS.unauthorized, 'missing or invalid token');

    await routeRequest({ request, response, url, scope, corsHeaders: headers }, this.#dependencies);
  }

  /** The two routes a panel without a token needs. Null sends the request on to the token check. */
  async #answerWithoutToken(request: IncomingMessage, path: string): Promise<Record<string, unknown> | null> {
    if (request.method === 'POST' && path === PAIRING_PATH) return pairingReply(request, this.#dependencies);

    // Minimal health check (no graph data, no chat data).
    const isMinimalHealth = request.method === 'GET' && path === HEALTH_PATH && !request.headers.authorization;
    return isMinimalHealth ? { ok: true, name: BRIDGE_NAME } : null;
  }

  #requireAllowedOrigin({ headers: { origin } }: IncomingMessage): string | undefined {
    if (origin !== undefined && !this.#allowedOrigins.has(origin)) {
      log.warn('rejected origin', { origin });
      throw new HttpError(HTTP_STATUS.forbidden, 'origin not allowed');
    }

    return origin;
  }

  /** MCP endpoint for claude and connected apps: its own tokens, never reachable from a browser page. */
  async #handleMcp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.headers.origin !== undefined) throw new HttpError(HTTP_STATUS.forbidden, 'no browser access to /mcp');

    const { mcp } = this.#dependencies;
    const token = bearerFrom(request.headers.authorization);
    const session = mcp?.sessions.find(token) ?? (await mcp?.client(token)) ?? null;
    if (!mcp || !session) throw new HttpError(HTTP_STATUS.unauthorized, 'missing or invalid token');

    if (request.method !== 'POST') {
      response.writeHead(HTTP_STATUS.methodNotAllowed, { Allow: 'POST' });
      response.end();
      return;
    }

    const { status, body } = await mcp.handle(await readJsonBody(request), session);

    if (body === undefined) {
      response.writeHead(status);
      response.end();
    } else {
      sendJson(response, { status, body });
    }
  }

  /** Answers a request that failed. Only errors meant for the client say why. */
  fail(request: IncomingMessage, response: ServerResponse, error: unknown): void {
    const isClientError = error instanceof HttpError || error instanceof TurnError;
    const status = isClientError ? error.status : HTTP_STATUS.internalServerError;
    const isInternal = status === HTTP_STATUS.internalServerError;
    // Request URLs can include a chat id and an error can echo user-controlled input. Neither
    // belongs in the persistent LaunchAgent log, especially after that chat is deleted.
    if (isInternal) log.error('request failed', { method: request.method, status });

    if (response.headersSent) {
      response.end();
      return;
    }

    const { origin } = request.headers;
    const headers = corsHeaders(origin !== undefined && this.#allowedOrigins.has(origin) ? origin : undefined);
    // If we stopped before reading the whole body, don't let the client reuse this socket.
    if (!request.complete) headers.Connection = 'close';

    const message = isInternal ? 'internal error' : (error as Error).message;
    sendJson(response, { status, body: { error: message }, headers });
  }
}

function logWhenFinished(request: IncomingMessage, response: ServerResponse): void {
  const started = Date.now();
  response.on('finish', () => {
    // Do not retain paths: chat ids occur in normal message/event endpoints.
    log.debug('http', { method: request.method, status: response.statusCode, ms: Date.now() - started });
  });
}

function sendPreflight({ headers }: IncomingMessage, response: ServerResponse): void {
  if (!headers.origin) throw new HttpError(HTTP_STATUS.forbidden, 'preflight without origin');

  // Chromium's Private/Local Network Access preflight.
  const asksForPrivateNetwork = headers['access-control-request-private-network'] === 'true';
  response.writeHead(HTTP_STATUS.noContent, {
    ...corsHeaders(headers.origin),
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
    'Access-Control-Max-Age': '600',
    ...(asksForPrivateNetwork ? { 'Access-Control-Allow-Private-Network': 'true' } : {}),
  });
  response.end();
}
