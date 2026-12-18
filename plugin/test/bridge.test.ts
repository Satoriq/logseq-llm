import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BridgeClient } from '../src/transport/bridge-client/index.ts';

test('an Electron local-network abort falls back to Logseq.Net', async () => {
  const aborted = Object.assign(new Error('signal is aborted without reason'), { name: 'AbortError' });
  let proxyCalls = 0;
  const client = new BridgeClient({
    baseUrl: 'http://127.0.0.1:47615',
    token: 'test-token',
    fetchImpl: (async () => {
      throw aborted;
    }) as unknown as typeof fetch,
    proxy: async ({ url, method, headers, timeoutMs }) => {
      proxyCalls += 1;
      assert.equal(url, 'http://127.0.0.1:47615/v1/health');
      assert.equal(method, 'GET');
      assert.equal(headers.Authorization, 'Bearer test-token');
      assert.equal(timeoutMs, 20_000);
      return { status: 200, json: { ok: true, name: 'logseq-ai-bridge' } };
    },
  });

  assert.deepEqual(await client.health(), { ok: true, name: 'logseq-ai-bridge' });
  assert.equal(client.mode, 'proxy');
  assert.equal(proxyCalls, 1);
});

test('an unauthenticated health probe sends no empty bearer token', async () => {
  let seenHeaders: HeadersInit | undefined;
  const client = new BridgeClient({
    baseUrl: 'http://127.0.0.1:47615',
    token: '',
    fetchImpl: (async (_url, init) => {
      seenHeaders = init?.headers;
      return { status: 200, text: async () => JSON.stringify({ ok: true, name: 'logseq-ai-bridge' }) } as Response;
    }) as typeof fetch,
  });

  assert.deepEqual(await client.health(), { ok: true, name: 'logseq-ai-bridge' });
  assert.deepEqual(seenHeaders, {});
});

test('the active graph root is reported only to the bridge asset endpoint', async () => {
  let seen: { url?: string; method?: string; body?: string } = {};
  const client = new BridgeClient({
    baseUrl: 'http://127.0.0.1:47615',
    token: 'test-token',
    fetchImpl: (async (url, init) => {
      seen = { url: String(url), method: init?.method, body: String(init?.body) };
      return { status: 200, text: async () => JSON.stringify({ ok: true }) } as Response;
    }) as typeof fetch,
  });

  assert.deepEqual(await client.graphAssets('AI Sandbox', '/Users/test/AI Sandbox'), { ok: true });
  assert.deepEqual(seen, {
    url: 'http://127.0.0.1:47615/v1/graph-assets',
    method: 'POST',
    body: JSON.stringify({ graph: 'AI Sandbox', path: '/Users/test/AI Sandbox' }),
  });
});

test('Continue without a time limit is scoped to the warned chat and turn', async () => {
  let seen: { url?: string; method?: string; body?: string } = {};
  const client = new BridgeClient({
    baseUrl: 'http://127.0.0.1:47615',
    token: 'test-token',
    fetchImpl: (async (url, init) => {
      seen = { url: String(url), method: init?.method, body: String(init?.body) };
      return { status: 200, text: async () => JSON.stringify({ continued: true }) } as Response;
    }) as typeof fetch,
  });

  assert.deepEqual(await client.continueWithoutTimeout('chat-id', 'turn-id'), { continued: true });
  assert.equal(seen.url, 'http://127.0.0.1:47615/v1/chats/chat-id/continue');
  assert.equal(seen.method, 'POST');
  assert.equal(seen.body, JSON.stringify({ turnId: 'turn-id' }));
});

test('note search answers, @ai found notes and @ai web search use their Bridge endpoints, with block refs only', async () => {
  const calls: { url: string; method?: string; body?: string }[] = [];
  const client = new BridgeClient({
    baseUrl: 'http://127.0.0.1:47615',
    token: 'test-token',
    fetchImpl: (async (url, init) => {
      calls.push({
        url: String(url),
        method: init?.method,
        body: init?.body === undefined ? undefined : String(init.body),
      });
      return { status: 200, text: async () => JSON.stringify({ ok: true }) } as Response;
    }) as typeof fetch,
  });
  const ref = { uuid: '00000000-0000-4000-8000-0000000000a1', ordinal: 2 };
  await client.completeNoteSearch('search-1', { refs: [ref] });
  await client.completeNoteSearch('search-2', { error: 'No note index yet.' });
  await client.graphEvents(['note-1'], { 'note-1': [ref] });
  await client.graphEvents(['note-2'], {});
  await client.saveWorkerWeb(true);
  assert.deepEqual(calls, [
    {
      url: 'http://127.0.0.1:47615/v1/note-search/search-1',
      method: 'POST',
      body: JSON.stringify({ ok: true, refs: [ref] }),
    },
    {
      url: 'http://127.0.0.1:47615/v1/note-search/search-2',
      method: 'POST',
      body: JSON.stringify({ ok: false, message: 'No note index yet.' }),
    },
    {
      url: 'http://127.0.0.1:47615/v1/graph-events',
      method: 'POST',
      body: JSON.stringify({ uuids: ['note-1'], found: { 'note-1': [ref] } }),
    },
    { url: 'http://127.0.0.1:47615/v1/graph-events', method: 'POST', body: JSON.stringify({ uuids: ['note-2'] }) },
    { url: 'http://127.0.0.1:47615/v1/settings', method: 'POST', body: JSON.stringify({ workerWeb: true }) },
  ]);
});

test('bridge launcher controls use only the fixed local agent endpoint', async () => {
  const calls: { url: string; method?: string; body?: string }[] = [];
  const status = {
    supported: true,
    installed: true,
    loaded: true,
    state: 'running',
    pid: 4242,
    lastExit: null,
    bridgeHealthy: true,
  };
  const client = new BridgeClient({
    baseUrl: 'http://127.0.0.1:47615',
    token: 'test-token',
    fetchImpl: (async (url, init) => {
      calls.push({
        url: String(url),
        method: init?.method,
        body: init?.body === undefined ? undefined : String(init.body),
      });
      return {
        status: init?.method === 'POST' ? 202 : 200,
        text: async () =>
          JSON.stringify(
            init?.method === 'POST'
              ? { agent: { status, scheduled: true, message: 'The bridge is restarting.' } }
              : { agent: status },
          ),
      } as Response;
    }) as typeof fetch,
  });

  assert.deepEqual(await client.agentStatus(), status);
  assert.equal((await client.agentAction('restart')).scheduled, true);
  assert.equal((await client.agentAction('install', true)).message, 'The bridge is restarting.');
  assert.deepEqual(calls, [
    { url: 'http://127.0.0.1:47615/v1/agent', method: 'GET', body: undefined },
    { url: 'http://127.0.0.1:47615/v1/agent', method: 'POST', body: JSON.stringify({ action: 'restart' }) },
    {
      url: 'http://127.0.0.1:47615/v1/agent',
      method: 'POST',
      body: JSON.stringify({ action: 'install', confirm: true }),
    },
  ]);
});

test('timed-out reads announce a retry but timed-out posts never replay through the proxy', async () => {
  const notices: string[] = [];
  let calls = 0;
  const client = new BridgeClient({
    baseUrl: 'http://127.0.0.1:47615',
    token: 'test-token',
    requestPolicy: () => ({ timeoutMs: 10, retries: 1 }),
    onRetry: (message) => notices.push(message),
    fetchImpl: async (_url, init) => {
      if (++calls === 2) return Response.json({ ok: true });
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new TypeError('failed to fetch')), { once: true }),
      );
    },
    proxy: async () => assert.fail('must not replay a timed-out request'),
  });
  assert.equal((await client.health()).ok, true);
  assert.match(notices[0], /Retrying 1 of 1/);
  await assert.rejects(client.graphAssets('test', '/example'), /timed out/);
  assert.equal(calls, 3);
  assert.equal(notices.length, 1);
});
