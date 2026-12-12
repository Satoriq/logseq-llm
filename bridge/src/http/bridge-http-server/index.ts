import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bearerFrom, scopeForToken } from '../../security/token-authentication/index.ts';
import type { Scope } from '../../security/token-authentication/index.ts';
import { isChatId } from '../../chats/chat-store/index.ts';
import { TurnError } from '../../chats/turn-runner/index.ts';
import { BRIDGE_NAME, BRIDGE_VERSION } from '../../configuration/bridge-configuration/index.ts';
import { sseFrame } from '../../chats/chat-event-log/index.ts';
import { log } from '../../observability/bridge-logger/index.ts';
import { isEffort } from '../../providers/provider-utils.ts';
import { APPS_CHAT_ID } from '../../mcp/client-connections/index.ts';
import { SettingsError } from '../../configuration/bridge-settings/index.ts';
import { INBOX_CHAT_ID } from '../../automation/graph-request-worker/index.ts';
import { InstructionsError, MAX_INSTRUCTION_CHARS, MAX_RULES_CHARS } from '../../prompts/custom-instructions.ts';
import { HttpError } from '../http-error.ts';
import { corsHeaders, sendJson as send } from '../http-response-utils.ts';
import { isUuid, MAX_HTTP_BODY_BYTES as MAX_BODY, optionalString, parseChatAttachments as parseAttachments, parseImportedMessages, parseChatContext as parseContext, parseChatOptions as parseOptions, parseClientRetrieved, parseFoundNotes, readJsonBody as readJson } from '../chat-request-parsers.ts';
import type { ServerDeps } from './types.ts';

export type { ServerDeps } from './types.ts';

/**
 * HTTP API on 127.0.0.1. Checks, in order, for every request:
 *  1. Host header must be exactly 127.0.0.1:<port>  (DNS-rebinding defense)
 *  2. Origin, when present, must be in allowedOrigins (exact match)
 *  3. CORS preflight answered only for allowed origins
 *  4. Bearer token with the right scope (except the minimal /v1/health)
 *  5. JSON bodies only, max 12 MB (enough for bounded image attachments)
 */

const SSE_HEARTBEAT_MS = 15000;
const MAX_LONG_POLL_S = 25;
const MAX_GRAPH_EVENTS = 200;

/**
 * Older bridge builds wrote chat ids to bridge.log. Keep the same inode (launchd may have it
 * open) and remove only complete lines that identify the deleted chat.
 */
async function forgetChatLogLines(logDirectory: string | undefined, chatId: string): Promise<void> {
  if (!logDirectory) return;
  const logFile = join(logDirectory, 'bridge.log');
  let logText: string;
  try {
    logText = await readFile(logFile, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!logText.includes(chatId)) return;
  const endedWithNewline = logText.endsWith('\n');
  const retainedLines = logText.split('\n').filter((line) => !line.includes(chatId)).join('\n');
  await writeFile(logFile, endedWithNewline && retainedLines !== '' && !retainedLines.endsWith('\n') ? `${retainedLines}\n` : retainedLines, { mode: 0o600 });
}

export function createBridgeServer(dependencies: ServerDeps): Server {
  const allowedOrigins = new Set(dependencies.allowedOrigins);

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      const status = error instanceof HttpError || error instanceof TurnError ? error.status : 500;
      // Request URLs can include a chat id and an error can echo user-controlled input. Neither
      // belongs in the persistent LaunchAgent log, especially after that chat is deleted.
      if (status === 500) log.error('request failed', { method: request.method, status });
      if (!response.headersSent) {
        const headers = corsHeaders(allowedOrigin(request));
        // If we stopped before reading the whole body, don't let the client reuse this socket.
        if (!request.complete) headers.Connection = 'close';
        send(response, status, { error: status === 500 ? 'internal error' : (error as Error).message }, headers);
      } else {
        response.end();
      }
    });
  });

  function actualPort(): number {
    const listeningAddress = server.address() as AddressInfo | null;
    return listeningAddress ? listeningAddress.port : dependencies.port;
  }

  function allowedOrigin(request: IncomingMessage): string | undefined {
    const origin = request.headers.origin;
    return origin !== undefined && allowedOrigins.has(origin) ? origin : undefined;
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const started = Date.now();
    response.on('finish', () => {
      // Do not retain paths: chat ids occur in normal message/event endpoints.
      log.debug('http', { method: request.method, status: response.statusCode, ms: Date.now() - started });
    });

    // 1. Host
    if (request.headers.host !== `127.0.0.1:${actualPort()}`) {
      throw new HttpError(403, 'bad host');
    }
    // 2. Origin
    const origin = request.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      log.warn('rejected origin', { origin });
      throw new HttpError(403, 'origin not allowed');
    }
    const cors = corsHeaders(origin);

    // 3. Preflight
    if (request.method === 'OPTIONS') {
      if (!origin) throw new HttpError(403, 'preflight without origin');
      const headers: Record<string, string> = {
        ...cors,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
        'Access-Control-Max-Age': '600',
      };
      // Chromium's Private/Local Network Access preflight.
      if (request.headers['access-control-request-private-network'] === 'true') {
        headers['Access-Control-Allow-Private-Network'] = 'true';
      }
      response.writeHead(204, headers);
      response.end();
      return;
    }

    const url = new URL(request.url ?? '/', `http://127.0.0.1:${actualPort()}`);
    const pathSegments = url.pathname.split('/').filter((segment) => segment !== '');

    // MCP endpoint for claude and connected apps: its own tokens, never reachable from a browser page.
    if (url.pathname === '/mcp') {
      if (origin !== undefined) throw new HttpError(403, 'no browser access to /mcp');
      const token = bearerFrom(request.headers.authorization);
      const session = dependencies.mcp?.sessions.find(token) ?? (await dependencies.mcp?.client(token)) ?? null;
      if (!dependencies.mcp || !session) throw new HttpError(401, 'missing or invalid token');
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' });
        response.end();
        return;
      }
      const reply = await dependencies.mcp.handle(await readJson(request), session);
      if (reply.body === undefined) {
        response.writeHead(reply.status);
        response.end();
      } else {
        send(response, reply.status, reply.body);
      }
      return;
    }

    // Minimal health check without a token (no graph data, no chat data).
    if (request.method === 'GET' && url.pathname === '/v1/health' && !request.headers.authorization) {
      send(response, 200, { ok: true, name: BRIDGE_NAME }, cors);
      return;
    }

    // 4. Token
    const scope = scopeForToken(bearerFrom(request.headers.authorization), dependencies.tokens);
    if (!scope) throw new HttpError(401, 'missing or invalid token');

    await route(request, response, url, pathSegments, scope, cors);
  }

  function requireScope(scope: Scope, needed: Scope): void {
    if (scope !== needed) throw new HttpError(403, 'token scope does not allow this');
  }

  async function route(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    parts: string[],
    scope: Scope,
    cors: Record<string, string>,
  ): Promise<void> {
    const method = request.method ?? 'GET';
    const [apiVersion, resource, resourceId, action] = parts;
    if (apiVersion !== 'v1') throw new HttpError(404, 'not found');

    if (method === 'GET' && resource === 'health' && parts.length === 2) {
      send(response, 200, { ok: true, name: BRIDGE_NAME, version: BRIDGE_VERSION, epoch: dependencies.turns.epoch, scope }, cors);
      return;
    }

    if (resource === 'agent' && parts.length === 2 && (method === 'GET' || method === 'POST')) {
      requireScope(scope, 'plugin');
      const agentControl = dependencies.agentControl;
      if (!agentControl) throw new HttpError(404, 'Login-agent control is unavailable in this bridge process.');
      if (method === 'GET') {
        send(response, 200, { agent: await agentControl.status() }, cors);
        return;
      }
      const body = await readJson(request);
      const action = body.action;
      if (action !== 'install' && action !== 'restart') throw new HttpError(400, '"action" must be "install" or "restart"');
      // Installing a login agent changes macOS startup state. The visible panel button has to
      // include this acknowledgement; a model and any other client cannot reach this route.
      if (action === 'install' && body.confirm !== true) throw new HttpError(400, 'installing the login agent requires "confirm": true');
      try {
        const result = action === 'install' ? await agentControl.install() : await agentControl.restart();
        void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'agent', outcome: action });
        send(response, 202, { agent: result }, cors);
      } catch (error) {
        throw new HttpError(409, error instanceof Error ? error.message : 'could not control the login agent');
      }
      return;
    }

    if (method === 'GET' && resource === 'providers' && parts.length === 2) {
      requireScope(scope, 'plugin');
      const providers = [];
      for (const provider of dependencies.turns.providers()) {
        const models = await provider.models();
        // Ollama not running: nothing to pick, so it isn't offered.
        if (models.length > 0) providers.push({ id: provider.id, label: provider.label, locality: provider.locality, webSearch: provider.webSearch === true, imageInput: provider.imageInput === true, consult: provider.consult !== undefined, compact: provider.compact !== undefined, models });
      }
      send(response, 200, { providers }, cors);
      return;
    }

    if (resource === 'settings' && parts.length === 2 && (method === 'GET' || method === 'POST')) {
      requireScope(scope, 'plugin');
      const settings = dependencies.settings;
      if (!settings) throw new HttpError(404, 'not found');
      // What's shown and saved here is per graph. With nothing open, it stays on the last one.
      await dependencies.followGraph?.().catch(() => undefined);
      if (method === 'POST') {
        const body = await readJson(request);
        try {
          if (body.advancedGraphTools !== undefined) {
            const advancedGraphTools = await settings.setAdvancedGraphTools(body.advancedGraphTools);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'advancedGraphTools', outcome: advancedGraphTools.enabled ? `on${advancedGraphTools.localOnly ? ', local models only' : ''}` : 'off' });
          } else if (body.bannedWords !== undefined) {
            const bannedWords = await settings.setBannedWords(body.bannedWords);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'bannedWords', outcome: `${bannedWords.length} banned word(s)` });
          } else if (body.workerAuto !== undefined) {
            const autoApprove = await settings.setWorkerAuto(body.workerAuto);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'workerAuto', outcome: `writes=${autoApprove.writes} edits=${autoApprove.edits} deletes=${autoApprove.deletes}` });
          } else if (body.apiTimeoutMinutes !== undefined) {
            const timeoutMinutes = await settings.setApiTimeoutMinutes(body.apiTimeoutMinutes);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'apiTimeoutMinutes', outcome: `${timeoutMinutes} minutes` });
          } else if (body.workerWeb !== undefined) {
            const webSearchEnabled = await settings.setWorkerWeb(body.workerWeb);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'workerWeb', outcome: webSearchEnabled ? 'on' : 'off' });
          } else if (body.memoryWords !== undefined) {
            const memoryWords = await settings.setMemoryWords(body.memoryWords);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'memoryWords', outcome: `${memoryWords} words` });
          } else if (body.codexSource !== undefined) {
            const codexSource = await settings.setCodexSource(body.codexSource);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'codexSource', outcome: codexSource });
          } else if (body.worker !== undefined && dependencies.worker) {
            const workerModel = await dependencies.worker.set(body.worker);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'worker', outcome: workerModel ? `${workerModel.provider} ${workerModel.model}` : 'off' });
          } else if (body.writeGraphs !== undefined && dependencies.privacy) {
            const writableGraphs = await dependencies.privacy.setWriteGraphs(body.writeGraphs);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'writeGraphs', outcome: `${writableGraphs.length} graphs` });
          } else if (body.sandbox !== undefined) {
            const sandbox = await settings.setSandbox(body.sandbox);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'sandbox', outcome: sandbox.enabled ? 'on' : 'off' });
          } else if (body.privacySync !== undefined && dependencies.privacy) {
            // The panel's lists for one graph, sent before every chat and after every edit.
            const sync = body.privacySync as Record<string, unknown> | null;
            if (sync === null || typeof sync !== 'object' || Array.isArray(sync)) throw new HttpError(400, '"privacySync" needs graph, rules and bannedWords');
            const privacyRules = await dependencies.privacy.setForGraph(sync.graph, sync.rules);
            // Banned words are kept per graph in settings, which follow the open graph.
            const bannedWords = sync.bannedWords !== undefined && settings.graph === sync.graph ? await settings.setBannedWords(sync.bannedWords) : null;
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'privacy', outcome: `synced from the panel: local=${privacyRules.local.length} cloud=${privacyRules.cloud.length} none=${privacyRules.none.length}${bannedWords ? `, ${bannedWords.length} banned word(s)` : ''}` });
          } else if (body.privacy !== undefined && dependencies.privacy) {
            const privacyRules = await dependencies.privacy.set(body.privacy);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'privacy', outcome: `local=${privacyRules.local.length} cloud=${privacyRules.cloud.length} none=${privacyRules.none.length}` });
          } else if (body.consult !== undefined && dependencies.consult) {
            const consultationModel = await dependencies.consult.set(body.consult);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'consult', outcome: consultationModel ? `${consultationModel.provider} ${consultationModel.model}` : 'off' });
          } else {
            const autoApprove = await settings.setAutoApprove(body.autoApprove);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'autoApprove', outcome: `writes=${autoApprove.writes} edits=${autoApprove.edits} deletes=${autoApprove.deletes}` });
          }
        } catch (error) {
          if (error instanceof SettingsError) throw new HttpError(400, error.message);
          throw error;
        }
      }
      const consultationTarget = await dependencies.consult?.target();
      const workerTarget = await dependencies.worker?.target();
      send(response, 200, {
        graph: settings.graph,
        writable: dependencies.writable === true,
        autoApprove: await settings.autoApprove(),
        advancedGraphTools: await settings.advancedGraphTools(),
        bannedWords: await settings.bannedWords(),
        consult: consultationTarget ? { provider: consultationTarget.provider.id, model: consultationTarget.model } : null,
        worker: workerTarget ? { provider: workerTarget.provider.id, model: workerTarget.model } : null,
        workerAuto: await settings.workerAuto(),
        workerWeb: await settings.workerWeb(),
        apiTimeoutMinutes: await settings.apiTimeoutMinutes(),
        sandbox: await settings.sandbox(),
        memoryWords: await settings.memoryWords(),
        ...(dependencies.codex ? { codex: await dependencies.codex.status() } : {}),
        ...(dependencies.privacy ? { privacy: dependencies.privacy.state() } : {}),
      }, cors);
      return;
    }

    if (resource === 'keys' && parts.length === 2 && (method === 'GET' || method === 'POST')) {
      // Only the panel's token. The response says which keys are set, never a key.
      requireScope(scope, 'plugin');
      const apiKeys = dependencies.apiKeys;
      if (!apiKeys) throw new HttpError(404, 'not found');
      if (method === 'POST') {
        const body = await readJson(request);
        const providerId = optionalString(body, 'provider', 40);
        if (!providerId) throw new HttpError(400, '"provider" is required');
        if (body.remove === true) {
          const outcome = await apiKeys.remove(providerId);
          if (outcome === 'unknown') throw new HttpError(400, `unknown provider "${providerId}"`);
          if (outcome === 'failed') throw new HttpError(502, "The Keychain didn't remove that key.");
          void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'apiKey', outcome: `removed ${providerId}` });
        } else {
          const outcome = await apiKeys.save(providerId, typeof body.key === 'string' ? body.key.trim() : '');
          if (outcome === 'unknown') throw new HttpError(400, `unknown provider "${providerId}"`);
          // Never echo the key back, even in an error.
          if (outcome === 'invalid') throw new HttpError(400, "That doesn't look like an API key: paste it as one line, without spaces.");
          if (outcome === 'failed') throw new HttpError(502, "The Keychain didn't save that key.");
          void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'apiKey', outcome: `saved ${providerId}` });
        }
      }
      send(response, 200, { keys: await apiKeys.list() }, cors);
      return;
    }

    if (resource === 'instructions' && parts.length === 2 && (method === 'GET' || method === 'POST')) {
      requireScope(scope, 'plugin');
      const instructions = dependencies.instructions;
      if (!instructions) throw new HttpError(404, 'not found');
      if (method === 'POST') {
        const body = await readJson(request);
        try {
          // Length only: the audit log never holds text.
          if (body.rules !== undefined) {
            const savedRules = await instructions.setRules(body.rules);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'rules', outcome: savedRules.edited ? `saved ${savedRules.text.length} chars` : 'default' });
          } else {
            const savedInstructions = await instructions.set(body.text);
            void dependencies.audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'instructions', outcome: `saved ${savedInstructions.text.length} chars` });
          }
        } catch (error) {
          if (error instanceof InstructionsError) throw new HttpError(400, error.message);
          throw error;
        }
      }
      const currentInstructions = await instructions.get();
      const currentRules = await instructions.rules();
      send(response, 200, { text: currentInstructions.text, updatedAt: currentInstructions.updatedAt, maxChars: MAX_INSTRUCTION_CHARS, builtIn: instructions.builtIn, rules: currentRules.text, rulesEdited: currentRules.edited, maxRules: MAX_RULES_CHARS, memoryPage: dependencies.memoryPage ?? null }, cors);
      return;
    }

    if (resource === 'graph-events' && parts.length === 2 && method === 'POST') {
      requireScope(scope, 'plugin');
      if (!dependencies.worker) throw new HttpError(404, 'not found');
      const body = await readJson(request);
      const blockUuids = body.uuids ?? [];
      if (!Array.isArray(blockUuids) || blockUuids.length > MAX_GRAPH_EVENTS || !blockUuids.every((blockUuid) => typeof blockUuid === 'string' && isUuid(blockUuid))) {
        throw new HttpError(400, `"uuids" must be a list of at most ${MAX_GRAPH_EVENTS} block ids`);
      }
      const aiUuids = body.aiUuids ?? blockUuids;
      if (!Array.isArray(aiUuids) || aiUuids.length > MAX_GRAPH_EVENTS || !aiUuids.every((blockUuid) => typeof blockUuid === 'string' && isUuid(blockUuid))) {
        throw new HttpError(400, `"aiUuids" must be a list of at most ${MAX_GRAPH_EVENTS} block ids`);
      }
      // What the panel's note index found for each @ai note (ids only; the Bridge re-reads them).
      const found = parseFoundNotes(body.found, aiUuids as string[]);
      // A request can take a while, and whoever reported it doesn't wait for the answer.
      void dependencies.worker?.changed(aiUuids as string[], found);
      if (body.scan === true && dependencies.worker) void dependencies.worker.scan().catch(() => log.warn('could not scan for @ai requests'));
      send(response, 202, { ok: true }, cors);
      return;
    }

    // The plugin knows the active graph's local directory; the bridge keeps it only in memory
    // so MCP read results can carry safely bounded images from that graph's own assets folder.
    if (resource === 'graph-assets' && parts.length === 2 && method === 'POST') {
      requireScope(scope, 'plugin');
      const graphAssets = dependencies.graphAssets;
      if (!graphAssets) throw new HttpError(404, 'local asset images are unavailable in this bridge');
      const body = await readJson(request);
      const graph = optionalString(body, 'graph', 300);
      const graphPath = optionalString(body, 'path', 4096);
      if (!graph || !graphPath) throw new HttpError(400, '"graph" and "path" are required');
      try {
        await dependencies.followGraph?.(graph);
      } catch {
        throw new HttpError(409, 'Logseq changed graphs; try again once it has finished switching.');
      }
      if (dependencies.graphName?.() !== graph) throw new HttpError(409, 'Logseq changed graphs; try again once it has finished switching.');
      try {
        await graphAssets.setGraph(graph, graphPath);
      } catch {
        // Never echo a local path into the response or bridge log.
        throw new HttpError(400, 'Logseq did not provide a usable local graph path.');
      }
      send(response, 200, { ok: true }, cors);
      return;
    }

    if (resource === 'inbox') {
      requireScope(scope, 'plugin');
      if (!dependencies.worker) throw new HttpError(404, 'not found');
      if (parts.length === 2 && method === 'GET') {
        send(response, 200, { jobs: await dependencies.worker.inbox() }, cors);
        return;
      }
      if (parts.length === 3 && method === 'POST') {
        if (resourceId === undefined || !isUuid(resourceId)) throw new HttpError(404, 'that request is no longer in the Inbox');
        const { decision } = await readJson(request);
        if (decision !== 'apply' && decision !== 'reject' && decision !== 'run') throw new HttpError(400, '"decision" must be "apply", "reject" or "run"');
        await dependencies.worker.decide(resourceId.toLowerCase(), decision);
        send(response, 200, { jobs: await dependencies.worker.inbox() }, cors);
        return;
      }
    }

    if (resource === 'approvals' && parts.length === 3 && method === 'POST') {
      requireScope(scope, 'plugin');
      if (resourceId === undefined || !isUuid(resourceId)) throw new HttpError(404, 'approval not found');
      const body = await readJson(request);
      const decision = body.decision;
      if (decision !== 'apply' && decision !== 'reject' && decision !== 'apply-all' && decision !== 'abort') {
        throw new HttpError(400, '"decision" must be "apply", "reject", "apply-all" or "abort"');
      }
      const note = optionalString(body, 'note', 2000);
      // A banned-words card: the ids of the blocks you accepted (the rest are denied).
      const accepted = body.accepted;
      if (accepted !== undefined && (!Array.isArray(accepted) || accepted.length > 200 || accepted.some((itemId) => typeof itemId !== 'string' || itemId.length > 64))) {
        throw new HttpError(400, '"accepted" must be a list of item ids');
      }
      if (!dependencies.approvals?.decide(resourceId.toLowerCase(), decision, note, accepted as string[] | undefined)) throw new HttpError(404, 'approval not found (already answered or finished)');
      send(response, 200, { ok: true }, cors);
      return;
    }

    // The panel's answer to a search_knowledge request: block refs from its note index, or why not.
    if (resource === 'note-search' && parts.length === 3 && method === 'POST') {
      requireScope(scope, 'plugin');
      if (resourceId === undefined || !isUuid(resourceId) || !dependencies.noteSearch) throw new HttpError(404, 'note search not found');
      const body = await readJson(request);
      const result = body.ok === true ? { refs: parseClientRetrieved({ retrieved: body.refs ?? [] }) ?? [] } : { error: optionalString(body, 'message', 300) ?? 'The panel could not search its note index.' };
      if (!dependencies.noteSearch.complete(resourceId.toLowerCase(), result)) throw new HttpError(404, 'note search not found or already finished');
      send(response, 200, { ok: true }, cors);
      return;
    }

    if (resource === 'editor-actions' && parts.length === 3 && method === 'POST') {
      requireScope(scope, 'plugin');
      if (resourceId === undefined || !isUuid(resourceId)) throw new HttpError(404, 'editor action not found');
      const body = await readJson(request);
      if (typeof body.ok !== 'boolean') throw new HttpError(400, '"ok" must be true or false');
      const message = optionalString(body, 'message', 500);
      if (!dependencies.editorActions?.complete(resourceId.toLowerCase(), body.ok, message)) throw new HttpError(404, 'editor action not found or already finished');
      send(response, 200, { ok: true }, cors);
      return;
    }

    if (resource === 'chats') {
      requireScope(scope, 'plugin');
      if (parts.length === 2) {
        if (method === 'GET') {
          const visibleChats = (await dependencies.store.list()).filter((chat) => chat.id !== APPS_CHAT_ID && chat.id !== INBOX_CHAT_ID);
          send(response, 200, { chats: visibleChats }, cors);
          return;
        }
        if (method === 'POST') {
          const body = await readJson(request);
          const imported = parseImportedMessages(body.imported);
          const chat = await dependencies.store.create(optionalString(body, 'title', 200));
          // A browser-local chat handed to a Bridge model: kept local until you share it.
          for (const message of imported) await dependencies.store.append(chat.id, { role: message.role, parts: [{ type: 'text', text: message.text }], meta: { locality: 'local', provider: 'browser-local' } });
          if (imported.length > 0) void dependencies.audit?.record({ kind: 'settings', chatId: chat.id, tool: 'import_chat', outcome: `${imported.length} message(s) from a browser-local chat, kept local until shared` });
          send(response, 201, { chat }, cors);
          return;
        }
      }
      if (resourceId === undefined || !isChatId(resourceId)) throw new HttpError(404, 'chat not found');
      const chat = await dependencies.store.get(resourceId);
      if (!chat) throw new HttpError(404, 'chat not found');

      if (parts.length === 3 && method === 'GET') {
        const { queue, ...view } = chat;
        // Take the stream cursor before awaiting disk. Activity written after this point will be
        // delivered by the subscription, rather than rendered twice from the saved receipt.
        const eventLog = dependencies.turns.eventLog(resourceId);
        const lastSeq = eventLog.lastSeq;
        const [messages, activity] = await Promise.all([dependencies.store.messages(resourceId), dependencies.store.activities(resourceId)]);
        send(response, 200, {
          chat: view,
          messages,
          activity: activity.filter((event) => event.epoch !== eventLog.epoch || event.seq <= lastSeq),
          busy: dependencies.turns.isBusy(resourceId),
          queue: queue ?? [],
          lastSeq,
          epoch: eventLog.epoch,
          approvals: dependencies.approvals?.pending(resourceId) ?? [],
          timeoutWarning: dependencies.turns.timeoutWarning(resourceId),
        }, cors);
        return;
      }
      if (parts.length === 4 && action === 'messages' && method === 'POST') {
        const body = await readJson(request);
        const text = optionalString(body, 'text', MAX_BODY);
        const attachments = parseAttachments(body);
        if ((!text || text.trim() === '') && attachments.length === 0) throw new HttpError(400, '"text" or an attachment is required');
        const providerId = optionalString(body, 'provider', 64);
        if (!providerId) throw new HttpError(400, '"provider" is required');
        const effort = body.effort ?? 'auto';
        if (!isEffort(effort)) throw new HttpError(400, '"effort" is not a known level');
        const model = optionalString(body, 'model', 128);
        if (body.web !== undefined && typeof body.web !== 'boolean') throw new HttpError(400, '"web" must be true or false');
        const context = parseContext(body);
        const retrieved = parseClientRetrieved(body);
        const started = await dependencies.turns.start(resourceId, {
          text: text ?? '',
          ...(attachments.length > 0 ? { attachments } : {}),
          providerId,
          effort,
          contextUuids: context.uuids,
          ...(context.items.length > 0 ? { contextItems: context.items } : {}),
          ...(retrieved !== undefined ? { retrieved } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(body.web === true ? { web: true } : {}),
          options: parseOptions(body),
        });
        send(response, 202, { turnId: started.turnId, queued: started.queued, queuePosition: started.queuePosition }, cors);
        return;
      }
      if (parts.length === 4 && action === 'share' && method === 'GET') {
        send(response, 200, await dependencies.turns.shareState(resourceId, url.searchParams.get('provider') ?? ''), cors);
        return;
      }
      if (parts.length === 4 && action === 'share' && method === 'POST') {
        const body = await readJson(request);
        if (typeof body.share !== 'boolean') throw new HttpError(400, '"share" must be true or false');
        await dependencies.turns.share(resourceId, optionalString(body, 'provider', 64) ?? '', body.share);
        send(response, 200, await dependencies.turns.shareState(resourceId, optionalString(body, 'provider', 64) ?? ''), cors);
        return;
      }
      if (parts.length === 4 && action === 'save' && method === 'POST') {
        if (!dependencies.saveChat) throw new HttpError(404, 'not found');
        if (dependencies.turns.isBusy(resourceId)) throw new HttpError(409, 'a reply is still running in this chat');
        send(response, 202, { messages: await dependencies.saveChat(chat) }, cors);
        return;
      }
      if (parts.length === 4 && action === 'delete' && method === 'POST') {
        if (resourceId === APPS_CHAT_ID || resourceId === INBOX_CHAT_ID) throw new HttpError(400, "this chat can't be deleted");
        dependencies.approvals?.rejectAll(resourceId, 'cancelled');
        await dependencies.turns.deleteChat(resourceId);
        await forgetChatLogLines(dependencies.logsDir, resourceId);
        await dependencies.worker?.forgetChat(resourceId);
        await dependencies.audit?.forget(resourceId);
        send(response, 200, { deleted: true, ...(chat.saved ? { savedPage: chat.saved.page } : {}) }, cors);
        return;
      }
      if (parts.length === 4 && action === 'compact' && method === 'POST') {
        // Only the panel reaches chat routes. The provider and model are checked by the turn runner.
        const body = await readJson(request);
        const providerId = optionalString(body, 'provider', 64);
        const model = optionalString(body, 'model', 128);
        if (!providerId || !model) throw new HttpError(400, '"provider" and "model" are required');
        send(response, 200, { compacted: await dependencies.turns.compact(resourceId, providerId, model) }, cors);
        return;
      }
      if (parts.length === 4 && action === 'cancel' && method === 'POST') {
        send(response, 200, { cancelled: dependencies.turns.cancel(resourceId) }, cors);
        return;
      }
      if (parts.length === 4 && action === 'continue' && method === 'POST') {
        const turnId = optionalString(await readJson(request), 'turnId', 64);
        if (!turnId || !isUuid(turnId)) throw new HttpError(400, '"turnId" must be a turn id');
        send(response, 200, { continued: dependencies.turns.continueWithoutTimeout(resourceId, turnId.toLowerCase()) }, cors);
        return;
      }
      if (parts.length === 4 && action === 'events' && method === 'GET') {
        await events(request, response, url, resourceId, cors);
        return;
      }
    }

    throw new HttpError(404, 'not found');
  }

  async function events(request: IncomingMessage, response: ServerResponse, url: URL, chatId: string, cors: Record<string, string>): Promise<void> {
    const afterRaw = url.searchParams.get('after') ?? '0';
    if (!/^\d{1,12}$/.test(afterRaw)) throw new HttpError(400, '"after" must be a non-negative integer');
    const after = Number(afterRaw);
    const eventLog = dependencies.turns.eventLog(chatId);
    const wantsSse = (request.headers.accept ?? '').includes('text/event-stream');
    // Panels that can show approval cards say so; without one, approvals fail fast instead of hanging.
    const canApprove = (url.searchParams.get('caps') ?? '').split(',').includes('approvals');

    if (!wantsSse) {
      // Long-poll fallback (works through logseq.Request, which can't stream).
      const waitRaw = url.searchParams.get('wait') ?? '0';
      if (!/^\d{1,3}$/.test(waitRaw)) throw new HttpError(400, '"wait" must be seconds');
      const wait = Math.min(Number(waitRaw), MAX_LONG_POLL_S);
      if (canApprove) dependencies.approvals?.uiSeen(chatId);
      if (wait > 0) {
        const abortController = new AbortController();
        request.on('close', () => abortController.abort());
        await eventLog.waitForNew(after, wait * 1000, abortController.signal);
      }
      const { events: eventsSinceCursor, gap } = eventLog.since(after);
      send(response, 200, { epoch: eventLog.epoch, events: eventsSinceCursor, gap, lastSeq: eventLog.lastSeq }, cors);
      return;
    }

    response.writeHead(200, {
      ...cors,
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

  return server;
}

/** Stops accepting requests and ends open SSE streams and keep-alive connections. */
export function shutdown(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

/** Starts listening on 127.0.0.1 only. */
export function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}
