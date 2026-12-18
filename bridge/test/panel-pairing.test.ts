import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdtemp, readFile, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createRuntime } from '../src/application/bridge-runtime/index.ts';
import type { Runtime } from '../src/application/bridge-runtime/index.ts';
import type { AgentController } from '../src/automation/login-agent/index.ts';
import { dataPaths, defaultConfig, ensureDataDirs } from '../src/configuration/bridge-configuration/index.ts';
import { shutdown } from '../src/http/bridge-http-server/index.ts';
import { createPanelPairing } from '../src/security/panel-pairing/index.ts';
import { loadOrCreateTokens } from '../src/security/token-authentication/index.ts';
import { PAIRING_LIFETIME_MS } from '../../core/src/contracts/bridge-pairing.ts';

const PANEL_ORIGIN = 'lsp://logseq.com';
const AGENT = { supported: true, installed: true, loaded: true, state: 'running', pid: 1, lastExit: null };
const userId = process.getuid?.();

let directory: string;
let file: string;
let secret: string;
const runtimes: Runtime[] = [];

function hashOf(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function leaveRequest(value = secret): Promise<void> {
  await writeFile(file, JSON.stringify({ secretSha256: hashOf(value) }), { mode: 0o644 });
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'lsai-pairing-'));
  file = join(directory, 'pairing-request.json');
  secret = randomBytes(32).toString('base64url');
});

after(async () => {
  for (const runtime of runtimes) await shutdown(runtime.server);
});

test('the right secret pairs once, and the request is gone afterwards', async () => {
  await leaveRequest();
  const pairing = createPanelPairing({ file, userId });
  assert.equal(await pairing.claim(secret), true);
  assert.equal(await exists(file), false);
  assert.equal(await pairing.claim(secret), false);
});

test('simultaneous claims of one request give a single winner', async () => {
  await leaveRequest();
  const pairing = createPanelPairing({ file, userId });
  const results = await Promise.all(Array.from({ length: 8 }, () => pairing.claim(secret)));
  assert.equal(results.filter(Boolean).length, 1);
});

test('a wrong guess, or the hash read from the file, does not pair and does not cancel the request', async () => {
  await leaveRequest();
  const pairing = createPanelPairing({ file, userId });
  for (const guess of [randomBytes(32).toString('base64url'), hashOf(secret), '', undefined, null, 7, [secret], {}]) {
    assert.equal(await pairing.claim(guess), false);
  }
  assert.equal(await pairing.claim(secret), true);
});

test('without a request nothing pairs', async () => {
  assert.equal(await createPanelPairing({ file, userId }).claim(secret), false);
});

test('an expired or future-dated request does not pair', async () => {
  for (const offset of [-PAIRING_LIFETIME_MS - 5_000, PAIRING_LIFETIME_MS + 5_000]) {
    await leaveRequest();
    const time = new Date(Date.now() + offset);
    await utimes(file, time, time);
    assert.equal(await createPanelPairing({ file, userId }).claim(secret), false);
  }
});

test('a request that others could have written does not pair', async () => {
  await leaveRequest();
  await chmod(file, 0o666);
  assert.equal(await createPanelPairing({ file, userId }).claim(secret), false);
  await chmod(file, 0o664);
  const { uid, gid } = await stat(file);
  // On many Linux systems the user's own group has the user's number, and new files are writable by it.
  if (uid !== gid) assert.equal(await createPanelPairing({ file, userId }).claim(secret), false);

  await chmod(file, 0o644);
  assert.equal(await createPanelPairing({ file, userId: (userId ?? 0) + 1 }).claim(secret), false);
  assert.equal(await createPanelPairing({ file, userId }).claim(secret), true);
});

test('a link, a malformed file and an oversized file do not pair', async () => {
  const target = join(directory, 'elsewhere.json');
  await writeFile(target, JSON.stringify({ secretSha256: hashOf(secret) }));
  await symlink(target, file);
  assert.equal(await createPanelPairing({ file, userId }).claim(secret), false);

  const plainFile = join(directory, 'plain.json');
  const padding = 'x'.repeat(2_000);
  const contents = ['', '{', '[]', '{"secretSha256":1}', JSON.stringify({ secretSha256: hashOf(secret), padding })];
  for (const content of contents) {
    await writeFile(plainFile, content);
    assert.equal(await createPanelPairing({ file: plainFile, userId }).claim(secret), false);
  }
});

type Reply = { status: number; body: { token?: string; error?: string; agent?: unknown } };

async function startBridge(hasPairing = true): Promise<{
  token: string;
  auditFile: string;
  call: (path: string, init?: RequestInit) => Promise<Reply>;
}> {
  const paths = dataPaths(join(directory, 'data'));
  await ensureDataDirs(paths);
  const tokens = await loadOrCreateTokens(paths.tokens);
  const agentControl = { status: async () => AGENT } as unknown as AgentController;
  const runtime = await createRuntime({
    config: defaultConfig(),
    paths,
    tokens,
    agentControl,
    ...(hasPairing ? { pairing: createPanelPairing({ file, userId }) } : {}),
  });
  runtimes.push(runtime);
  const port = await runtime.listen(0);
  return {
    token: tokens.plugin,
    auditFile: paths.audit,
    call: async (path, init) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, init);
      return { status: response.status, body: (await response.json()) as Reply['body'] };
    },
  };
}

function pairWith(value: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ secret: value }),
  };
}

test('POST /v1/pair gives the panel a token that works, once, and records it without the secret', async () => {
  const bridge = await startBridge();
  await leaveRequest();
  const paired = await bridge.call('/v1/pair', pairWith(secret, { Origin: PANEL_ORIGIN }));
  assert.deepEqual(paired, { status: 200, body: { token: bridge.token } });

  const headers = { Authorization: `Bearer ${paired.body.token}` };
  assert.deepEqual((await bridge.call('/v1/agent', { headers })).body.agent, AGENT);
  assert.equal((await bridge.call('/v1/pair', pairWith(secret))).status, 403);

  const audit = await readFile(bridge.auditFile, 'utf8');
  assert.match(audit, /panel-pairing/);
  assert.equal(audit.includes(secret) || audit.includes(bridge.token), false);
});

test('every refused pairing answers the same and never shows the token', async () => {
  const bridge = await startBridge();
  const withoutRequest = await bridge.call('/v1/pair', pairWith(secret));
  await leaveRequest(randomBytes(32).toString('base64url'));
  const withWrongSecret = await bridge.call('/v1/pair', pairWith(secret));
  assert.deepEqual(withoutRequest, { status: 403, body: { error: 'pairing was not requested' } });
  assert.deepEqual(withWrongSecret, withoutRequest);
});

test('a web page cannot pair, even with the right secret', async () => {
  const bridge = await startBridge();
  await leaveRequest();
  const fromWebsite = await bridge.call('/v1/pair', pairWith(secret, { Origin: 'https://example.com' }));
  assert.deepEqual(fromWebsite, { status: 403, body: { error: 'origin not allowed' } });
  const asPlainText = await bridge.call('/v1/pair', pairWith(secret, { 'Content-Type': 'text/plain' }));
  assert.equal(asPlainText.status, 415);
  assert.equal(await exists(file), true);
});

test('only POST pairs, an oversized body is refused, and a Bridge without pairing never pairs', async () => {
  const bridge = await startBridge();
  await leaveRequest();
  assert.equal((await bridge.call('/v1/pair')).status, 401);
  assert.equal((await bridge.call('/v1/pair', pairWith('x'.repeat(5_000)))).status, 413);
  const oneOff = await startBridge(false);
  assert.equal((await oneOff.call('/v1/pair', pairWith(secret))).status, 403);
});
