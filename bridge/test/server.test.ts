import assert from 'node:assert/strict';
import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { loadOrCreateTokens } from '../src/security/token-authentication/index.ts';
import type { Tokens } from '../src/security/token-authentication/index.ts';
import { AuditLog } from '../src/observability/audit-log/index.ts';
import { ChatStore } from '../src/chats/chat-store/index.ts';
import { TurnRunner } from '../src/chats/turn-runner/index.ts';
import { dataPaths, ensureDataDirs } from '../src/configuration/bridge-configuration/index.ts';
import { createBridgeServer, listen, shutdown } from '../src/http/bridge-http-server/index.ts';
import type { Server } from 'node:http';
import { EchoProvider } from '../src/providers/echo-provider.ts';

const ORIGIN = 'lsp://logseq.com';
let server: Server;
let port: number;
let tokens: Tokens;
const agentStatus = {
  supported: true,
  installed: true,
  loaded: true,
  state: 'running',
  pid: 4242,
  lastExit: null,
  bridgeHealthy: true,
};
const agentCalls: string[] = [];

type Res = { status: number; headers: IncomingHttpHeaders; body: string; json: any };

function call(
  method: string,
  path: string,
  opts: { headers?: Record<string, string>; body?: unknown; rawBody?: string } = {},
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const payload = opts.rawBody ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined);
    const headers: Record<string, string> = { host: `127.0.0.1:${port}`, ...(opts.headers ?? {}) };
    if (payload !== undefined && !headers['content-type']) headers['content-type'] = 'application/json';
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        let json: unknown = null;
        try {
          json = JSON.parse(body);
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, json });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const auth = (): Record<string, string> => ({ authorization: `Bearer ${tokens.plugin}` });

/** Reads SSE frames until an event of type `until` arrives. */
function readSse(path: string, until: string, timeoutMs = 5000): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const events: any[] = [];
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path,
        headers: { host: `127.0.0.1:${port}`, accept: 'text/event-stream', origin: ORIGIN, ...auth() },
      },
      (res) => {
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers['access-control-allow-origin'], ORIGIN);
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buf += chunk;
          let i: number;
          while ((i = buf.indexOf('\n\n')) !== -1) {
            const frame = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = frame.split('\n').find((l) => l.startsWith('data: '));
            if (!data) continue;
            const ev = JSON.parse(data.slice(6));
            events.push(ev);
            if (ev.type === until) {
              req.destroy();
              resolve(events);
              return;
            }
          }
        });
      },
    );
    req.on('error', (err) => {
      if (events.at(-1)?.type !== until) reject(err);
    });
    setTimeout(() => {
      req.destroy();
      reject(new Error(`timeout waiting for ${until}; got ${events.map((e) => e.type).join(',')}`));
    }, timeoutMs);
    req.end();
  });
}

before(async () => {
  const root = await mkdtemp(join(tmpdir(), 'lsai-srv-'));
  const paths = dataPaths(root);
  await ensureDataDirs(paths);
  tokens = await loadOrCreateTokens(paths.tokens);
  const store = new ChatStore(paths.chats);
  const turns = new TurnRunner({
    store,
    providers: [new EchoProvider(1)],
    audit: new AuditLog(paths.audit),
    epoch: 'test-epoch',
  });
  server = createBridgeServer({
    port: 0,
    allowedOrigins: [ORIGIN],
    tokens,
    store,
    turns,
    agentControl: {
      status: async () => agentStatus,
      install: async () => {
        agentCalls.push('install');
        return {
          status: agentStatus,
          scheduled: true,
          message: 'Launch at login was installed. The bridge is restarting under launchd.',
        };
      },
      restart: async () => {
        agentCalls.push('restart');
        return { status: agentStatus, scheduled: true, message: 'The bridge is restarting.' };
      },
    },
    followGraph: async () => {},
    graphName: () => 'AI Sandbox',
  });
  port = await listen(server, 0);
});

after(async () => {
  await shutdown(server);
});

test('rejects a wrong Host header (DNS rebinding)', async () => {
  const r = await call('GET', '/v1/health', { headers: { host: `localhost:${port}` } });
  assert.equal(r.status, 403);
  const r2 = await call('GET', '/v1/health', { headers: { host: `evil.example:${port}` } });
  assert.equal(r2.status, 403);
});

test('rejects unknown origins, accepts the plugin origin', async () => {
  const bad = await call('GET', '/v1/health', { headers: { origin: 'https://evil.example', ...auth() } });
  assert.equal(bad.status, 403);
  assert.equal(bad.headers['access-control-allow-origin'], undefined);
  const nul = await call('GET', '/v1/health', { headers: { origin: 'null', ...auth() } });
  assert.equal(nul.status, 403);
  const ok = await call('GET', '/v1/health', { headers: { origin: ORIGIN, ...auth() } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['access-control-allow-origin'], ORIGIN);
});

test('preflight only for allowed origins, includes private-network header', async () => {
  const ok = await call('OPTIONS', '/v1/chats', {
    headers: {
      origin: ORIGIN,
      'access-control-request-method': 'POST',
      'access-control-request-private-network': 'true',
    },
  });
  assert.equal(ok.status, 204);
  assert.equal(ok.headers['access-control-allow-private-network'], 'true');
  assert.match(String(ok.headers['access-control-allow-headers']), /Authorization/);
  const bad = await call('OPTIONS', '/v1/chats', { headers: { origin: 'https://evil.example' } });
  assert.equal(bad.status, 403);
});

test('health without a token is minimal; everything else needs one', async () => {
  const h = await call('GET', '/v1/health');
  assert.equal(h.status, 200);
  assert.deepEqual(Object.keys(h.json).sort(), ['name', 'ok']);
  assert.equal((await call('GET', '/v1/chats')).status, 401);
  assert.equal(
    (await call('GET', '/v1/chats', { headers: { authorization: `Bearer ${'x'.repeat(43)}` } })).status,
    401,
  );
  const full = await call('GET', '/v1/health', { headers: auth() });
  assert.equal(full.json.scope, 'plugin');
});

test('an unknown token cannot use plugin routes', async () => {
  const r = await call('GET', '/v1/chats', { headers: { authorization: `Bearer ${'x'.repeat(43)}` } });
  assert.equal(r.status, 401);
});

test('only the plugin can inspect or invoke fixed login-agent controls', async () => {
  agentCalls.length = 0;
  assert.equal(
    (await call('GET', '/v1/agent', { headers: { authorization: `Bearer ${'x'.repeat(43)}` } })).status,
    401,
  );
  const shown = await call('GET', '/v1/agent', { headers: auth() });
  assert.equal(shown.status, 200);
  assert.deepEqual(shown.json.agent, agentStatus);

  assert.equal((await call('POST', '/v1/agent', { headers: auth(), body: { action: 'install' } })).status, 400);
  assert.equal(
    (await call('POST', '/v1/agent', { headers: auth(), body: { action: 'shell', command: 'anything' } })).status,
    400,
  );
  assert.deepEqual(agentCalls, []);

  const installed = await call('POST', '/v1/agent', { headers: auth(), body: { action: 'install', confirm: true } });
  assert.equal(installed.status, 202);
  assert.equal(installed.json.agent.scheduled, true);
  const restarted = await call('POST', '/v1/agent', { headers: auth(), body: { action: 'restart' } });
  assert.equal(restarted.status, 202);
  assert.deepEqual(agentCalls, ['install', 'restart']);
  // Removing the start at login needs the same clear yes as adding it, and macOS does it without the Bridge.
  assert.equal((await call('POST', '/v1/agent', { headers: auth(), body: { action: 'uninstall' } })).status, 400);
  const unavailable = await call('POST', '/v1/agent', { headers: auth(), body: { action: 'stop' } });
  assert.equal(unavailable.status, 400);
  assert.match(String(unavailable.json.error), /not available on this system/);
});

test('the removed migration and read-comparison routes are gone', async () => {
  for (const path of [
    '/v1/plugin-engine/privacy-snapshot?graph=AI%20Sandbox',
    '/v1/plugin-engine/user-instructions',
    '/v1/plugin-engine/rule-override',
  ]) {
    assert.equal((await call('GET', path, { headers: auth() })).status, 404, path);
  }
  assert.equal((await call('POST', '/v1/graph-parity', { headers: auth(), body: { ids: [1] } })).status, 404);
});

test('body checks: content type, size, JSON shape', async () => {
  assert.equal(
    (await call('POST', '/v1/chats', { headers: { ...auth(), 'content-type': 'text/plain' }, rawBody: '{}' })).status,
    415,
  );
  assert.equal((await call('POST', '/v1/chats', { headers: auth(), rawBody: '{nope' })).status, 400);
  assert.equal((await call('POST', '/v1/chats', { headers: auth(), rawBody: '[1,2]' })).status, 400);
  const big = await call('POST', '/v1/chats', {
    headers: auth(),
    body: { imported: [{ role: 'user', text: 'x'.repeat(13 * 1024 * 1024) }] },
  });
  assert.equal(big.status, 201);
  assert.equal((await call('GET', '/v1/health')).status, 200, 'server still healthy');
});

test('chat ids are validated (no path traversal)', async () => {
  assert.equal((await call('GET', '/v1/chats/..%2F..%2Fsecrets%2Ftokens', { headers: auth() })).status, 404);
  assert.equal((await call('GET', '/v1/chats/not-a-uuid', { headers: auth() })).status, 404);
  assert.equal((await call('GET', '/v1/chats/00000000-0000-4000-8000-000000000000', { headers: auth() })).status, 404);
});

test('end to end: create chat, stream an echo turn over SSE, transcript stored', async () => {
  const created = await call('POST', '/v1/chats', { headers: auth(), body: { title: 'Test' } });
  assert.equal(created.status, 201);
  const chatId: string = created.json.chat.id;

  const streamed = readSse(`/v1/chats/${chatId}/events?after=0`, 'turn.end');
  await new Promise((r) => setTimeout(r, 50));
  const sent = await call('POST', `/v1/chats/${chatId}/messages`, {
    headers: auth(),
    body: {
      text: 'hello there',
      provider: 'echo',
      effort: 'auto',
      context: { items: [{ uuid: '6F9619FF-8B86-D011-B42D-00C04FC964FF', metadata: true, text: false }] },
    },
  });
  assert.equal(sent.status, 202, sent.body);
  // The first frame gives the bridge's epoch, so a panel notices a restart even in a quiet chat.
  const [hello, ...events] = await streamed;
  assert.equal(hello.type, 'log.hello');
  assert.equal(hello.epoch, created.json.epoch ?? hello.epoch);
  assert.ok(hello.epoch);
  const types = events.map((e) => e.type);
  assert.equal(types[0], 'turn.start');
  assert.equal(types.at(-1), 'turn.end');
  const text = events
    .filter((e) => e.type === 'text.delta')
    .map((e) => e.data.text)
    .join('');
  assert.equal(text, 'You said: hello there');
  assert.ok(events.every((e, i) => i === 0 || e.seq > events[i - 1].seq));

  const chat = await call('GET', `/v1/chats/${chatId}`, { headers: auth() });
  assert.equal(chat.json.messages.length, 2);
  assert.equal(chat.json.messages[0].role, 'user');
  assert.deepEqual(chat.json.messages[0].meta.contextUuids, ['6f9619ff-8b86-d011-b42d-00c04fc964ff']);
  assert.deepEqual(chat.json.messages[0].meta.contextItems, [
    { uuid: '6f9619ff-8b86-d011-b42d-00c04fc964ff', metadata: true, text: false },
  ]);
  assert.equal(chat.json.messages[1].parts[0].text, 'You said: hello there');
  assert.ok(chat.json.activity.some((event: { type: string }) => event.type === 'turn.start'));
  assert.ok(chat.json.activity.some((event: { type: string }) => event.type === 'turn.end'));
  assert.ok(
    !chat.json.activity.some((event: { type: string }) => event.type === 'text.delta'),
    'response text stays in messages, not the activity receipt',
  );

  // Long-poll fallback returns the same events.
  const polled = await call('GET', `/v1/chats/${chatId}/events?after=0`, { headers: auth() });
  assert.equal(polled.json.events.length, events.length);
  const tail = await call('GET', `/v1/chats/${chatId}/events?after=${polled.json.lastSeq}&wait=1`, { headers: auth() });
  assert.equal(tail.json.events.length, 0);
});

test('text attachments are stored with the message, and image/type limits are enforced', async () => {
  const created = await call('POST', '/v1/chats', { headers: auth(), body: { title: 'Attachments' } });
  const chatId: string = created.json.chat.id;
  const streamed = readSse(`/v1/chats/${chatId}/events?after=0`, 'turn.end');
  const sent = await call('POST', `/v1/chats/${chatId}/messages`, {
    headers: auth(),
    body: {
      text: 'Use the attached notes.',
      attachments: [{ type: 'file', name: 'notes.md', text: '# Local notes\nOnly this message gets these.' }],
      provider: 'echo',
      effort: 'auto',
    },
  });
  assert.equal(sent.status, 202, sent.body);
  await streamed;
  const stored = await call('GET', `/v1/chats/${chatId}`, { headers: auth() });
  assert.deepEqual(stored.json.messages[0].parts, [
    { type: 'text', text: 'Use the attached notes.' },
    { type: 'file', name: 'notes.md', text: '# Local notes\nOnly this message gets these.' },
  ]);

  // Text is constrained by the request transport boundary, not a smaller arbitrary character cap.
  const large = await call('POST', `/v1/chats/${chatId}/messages`, {
    headers: auth(),
    body: {
      attachments: [{ type: 'file', name: 'long-notes.md', text: 'x'.repeat(100_001) }],
      provider: 'echo',
      effort: 'auto',
    },
  });
  assert.equal(large.status, 202, large.body);

  const badName = await call('POST', `/v1/chats/${chatId}/messages`, {
    headers: auth(),
    body: { attachments: [{ type: 'file', name: 'notes.pdf', text: 'nope' }], provider: 'echo', effort: 'auto' },
  });
  assert.equal(badName.status, 400);

  // This is a real one-pixel PNG. Echo deliberately has no vision input, so validation succeeds
  // and the provider-level capability check gives the useful error.
  const image = await call('POST', `/v1/chats/${chatId}/messages`, {
    headers: auth(),
    body: {
      attachments: [
        {
          type: 'image',
          name: 'pixel.png',
          mediaType: 'image/png',
          data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL6ZwAAAABJRU5ErkJggg==',
        },
      ],
      provider: 'echo',
      effort: 'auto',
    },
  });
  assert.equal(image.status, 400);
  assert.match(image.json.error, /cannot receive image attachments/);

  const malformed = await call('POST', `/v1/chats/${chatId}/messages`, {
    headers: auth(),
    body: {
      attachments: [{ type: 'image', name: 'bad.png', mediaType: 'image/png', data: 'not base64!' }],
      provider: 'echo',
      effort: 'auto',
    },
  });
  assert.equal(malformed.status, 400);
});

test('validation: unknown provider, bad effort, bad context, queued chat, cancel', async () => {
  const chatId: string = (await call('POST', '/v1/chats', { headers: auth(), body: {} })).json.chat.id;
  const base = { headers: auth() };
  assert.equal(
    (await call('POST', `/v1/chats/${chatId}/messages`, { ...base, body: { text: 'x', provider: 'nope' } })).status,
    400,
  );
  assert.equal(
    (
      await call('POST', `/v1/chats/${chatId}/messages`, {
        ...base,
        body: { text: 'x', provider: 'echo', effort: 'ultra' },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call('POST', `/v1/chats/${chatId}/messages`, {
        ...base,
        body: { text: 'x', provider: 'echo', effort: 'high' },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call('POST', `/v1/chats/${chatId}/messages`, {
        ...base,
        body: { text: 'x', provider: 'echo', context: { blockUuids: ['../x'] } },
      })
    ).status,
    400,
  );
  assert.equal(
    (await call('POST', `/v1/chats/${chatId}/messages`, { ...base, body: { text: '   ', provider: 'echo' } })).status,
    400,
  );

  const long = 'word '.repeat(400);
  assert.equal(
    (await call('POST', `/v1/chats/${chatId}/messages`, { ...base, body: { text: long, provider: 'echo' } })).status,
    202,
  );
  const queued = await call('POST', `/v1/chats/${chatId}/messages`, {
    ...base,
    body: { text: 'again', provider: 'echo' },
  });
  assert.deepEqual(
    { status: queued.status, queued: queued.json.queued, position: queued.json.queuePosition },
    { status: 202, queued: true, position: 1 },
  );
  assert.deepEqual(
    (await call('GET', `/v1/chats/${chatId}`, base)).json.queue.map((item: { text: string }) => item.text),
    ['again'],
  );
  const cancel = await call('POST', `/v1/chats/${chatId}/cancel`, { ...base, body: {} });
  assert.equal(cancel.json.cancelled, true);
  let state: any = null;
  for (let i = 0; i < 400; i++) {
    state = (await call('GET', `/v1/chats/${chatId}`, base)).json;
    if (
      !state.busy &&
      state.queue.length === 0 &&
      state.messages.some(
        (message: { role: string; parts: { text: string }[] }) =>
          message.role === 'user' && message.parts[0]?.text === 'again',
      )
    ) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(state.busy, false);
  assert.deepEqual(state.queue, []);
  const events = (await call('GET', `/v1/chats/${chatId}/events?after=0`, base)).json.events;
  assert.ok(events.some((event: { type: string }) => event.type === 'turn.queued'));
  assert.ok(
    events.some(
      (event: { type: string; data: { stopReason?: string } }) =>
        event.type === 'turn.end' && event.data.stopReason === 'cancelled',
    ),
  );
});

test('POST /v1/chats can carry a browser-local chat over, always labeled local', async () => {
  const created = await call('POST', '/v1/chats', {
    headers: { ...auth(), origin: ORIGIN, 'content-type': 'application/json' },
    body: {
      title: 'Carried over',
      imported: [
        { role: 'user', text: 'hi' },
        { role: 'assistant', text: 'hello', locality: 'cloud' },
      ],
    },
  });
  assert.equal(created.status, 201);
  const chatId = (created.json as { chat: { id: string } }).chat.id;
  const state = (await call('GET', `/v1/chats/${chatId}`, { headers: { ...auth(), origin: ORIGIN } })).json as {
    messages: { role: string; meta?: { locality?: string } }[];
  };
  assert.deepEqual(
    state.messages.map((message) => [message.role, message.meta?.locality]),
    [
      ['user', 'local'],
      ['assistant', 'local'],
    ],
    'the panel cannot mark them cloud',
  );
  for (const imported of ['x', [{ role: 'system', text: 'x' }], [{ role: 'user', text: '  ' }]]) {
    assert.equal(
      (
        await call('POST', '/v1/chats', {
          headers: { ...auth(), origin: ORIGIN, 'content-type': 'application/json' },
          body: { title: 'bad', imported },
        })
      ).status,
      400,
    );
  }
});
