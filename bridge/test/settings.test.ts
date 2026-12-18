import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { Runtime } from '../src/application/bridge-runtime/index.ts';
import type { Tokens } from '../src/security/token-authentication/index.ts';
import type { DataPaths } from '../src/configuration/bridge-configuration/index.ts';
import { GraphReader } from '../src/graph/graph-reader/index.ts';
import { shutdown } from '../src/http/bridge-http-server/index.ts';
import { Policy } from '../src/policy/privacy-policy/index.ts';
import { autoApproveFrom, Settings } from '../src/configuration/bridge-settings/index.ts';
import type { AutoApprove } from '../src/configuration/bridge-settings/index.ts';
import type { ToolContext, ToolDef } from '../src/tools/tool-contracts/index.ts';
import { writeTools } from '../src/tools/graph-write-tools/index.ts';
import { clientRuntime } from './fixtures/client-runtime.ts';
import { FakeLogseq, sampleEntities } from './fixtures/fake-graph.ts';

const OFF: AutoApprove = { writes: false, edits: false, deletes: false };
const ALL: AutoApprove = { writes: true, edits: true, deletes: true };

let rt: Runtime;
let paths: DataPaths;
let port: number;
let tokens: Tokens;
let appToken: string;

before(async () => {
  ({ rt, paths, tokens, token: appToken } = await clientRuntime());
  port = await rt.listen(0);
});

after(async () => {
  await shutdown(rt.server);
});

function http(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; json: any }> {
  const text = body === undefined ? '' : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined
            ? {}
            : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) }),
        },
      },
      (res) => {
        let out = '';
        res.on('data', (c) => (out += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, json: out ? JSON.parse(out) : null }));
      },
    );
    req.on('error', reject);
    req.end(text);
  });
}

test('the panel reads and saves the boxes; the file is private and the change is logged', async () => {
  const first = await http('GET', '/v1/settings', tokens.plugin);
  assert.equal(first.status, 200);
  assert.deepEqual(first.json.autoApprove, OFF);
  assert.equal(first.json.graph, 'AI Sandbox');

  const value = { writes: true, edits: false, deletes: true };
  const saved = await http('POST', '/v1/settings', tokens.plugin, { autoApprove: value });
  assert.deepEqual(saved.json.autoApprove, value);
  assert.deepEqual((await http('GET', '/v1/settings', tokens.plugin)).json.autoApprove, value);
  assert.equal((await stat(paths.settings)).mode & 0o777, 0o600);
  assert.match(await readFile(paths.audit, 'utf8'), /writes=true edits=false deletes=true/);
});

test('only the panel can change them: not an unknown token, a connected app, or a tool', async () => {
  const body = { autoApprove: ALL };
  assert.equal((await http('POST', '/v1/settings', 'x'.repeat(43), body)).status, 401);
  assert.equal((await http('POST', '/v1/settings', appToken, body)).status, 401);
  const names = (
    (
      await rt.mcp.handle(
        { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        { client: 'claude-desktop', locality: 'cloud' },
      )
    ).body as any
  ).result.tools.map((t: any) => t.name);
  assert.ok(!names.some((n: string) => /setting|approve/i.test(n)));
});

test('a bad value is refused, not half saved', async () => {
  const before_ = (await http('GET', '/v1/settings', tokens.plugin)).json.autoApprove;
  for (const bad of [undefined, null, 'all', { writes: true }, { writes: 'yes', edits: false, deletes: false }]) {
    assert.equal((await http('POST', '/v1/settings', tokens.plugin, { autoApprove: bad })).status, 400);
  }
  assert.deepEqual((await http('GET', '/v1/settings', tokens.plugin)).json.autoApprove, before_);
});

test('the panel sees which Codex runs and can switch it; only the two sources are accepted', async () => {
  const first = (await http('GET', '/v1/settings', tokens.plugin)).json.codex;
  assert.ok(first.source === 'extension' || first.source === 'cli');
  assert.equal(first.picked, false);
  assert.ok(
    first.install.includes('brew install --cask codex') && first.install.includes('npm install -g @openai/codex'),
  );
  const switched = await http('POST', '/v1/settings', tokens.plugin, { codexSource: 'cli' });
  assert.equal(switched.status, 200);
  assert.equal(switched.json.codex.source, 'cli');
  assert.equal(switched.json.codex.picked, true);
  assert.equal(switched.json.codex.path, switched.json.codex.cli?.path ?? null);
  assert.match(await readFile(paths.audit, 'utf8'), /"tool":"codexSource","outcome":"cli"/);
  assert.equal((await http('POST', '/v1/settings', tokens.plugin, { codexSource: '/tmp/codex' })).status, 400);
  assert.equal((await http('POST', '/v1/settings', appToken, { codexSource: 'extension' })).status, 401);
  assert.equal((await http('GET', '/v1/settings', tokens.plugin)).json.codex.source, 'cli');
});

test('the API safety deadline defaults to one hour and accepts only whole minutes', async () => {
  const first = await http('GET', '/v1/settings', tokens.plugin);
  assert.equal(first.json.apiTimeoutMinutes, 60);
  const changed = await http('POST', '/v1/settings', tokens.plugin, { apiTimeoutMinutes: 75 });
  assert.equal(changed.status, 200);
  assert.equal(changed.json.apiTimeoutMinutes, 75);
  assert.match(await readFile(paths.audit, 'utf8'), /"tool":"apiTimeoutMinutes","outcome":"75 minutes"/);

  for (const bad of [0, 1.5, 24 * 60 + 1, '60']) {
    const result = await http('POST', '/v1/settings', tokens.plugin, { apiTimeoutMinutes: bad });
    assert.equal(result.status, 400);
  }
  assert.equal((await http('GET', '/v1/settings', tokens.plugin)).json.apiTimeoutMinutes, 75);
});

test('only the panel can request a one-turn API timeout override', async () => {
  const chat = await rt.store.create('No active API reply');
  const turnId = '11111111-1111-4111-8111-111111111111';
  const allowed = await http('POST', `/v1/chats/${chat.id}/continue`, tokens.plugin, { turnId });
  assert.deepEqual(allowed, { status: 200, json: { continued: false } });
  assert.equal((await http('POST', `/v1/chats/${chat.id}/continue`, 'x'.repeat(43), { turnId })).status, 401);
  assert.equal(
    (await http('POST', `/v1/chats/${chat.id}/continue`, tokens.plugin, { turnId: 'not-a-turn-id' })).status,
    400,
  );
});

test('boxes are per graph; a damaged file grants nothing beyond config.json', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lsai-settings-'));
  const file = join(dir, 'settings.json');
  const test_ = new Settings({ file, graph: 'Test', fallback: () => OFF });
  await test_.setAutoApprove(ALL);
  const other = new Settings({ file, graph: 'Real notes', fallback: () => OFF });
  assert.equal(await other.saved(), null, 'another graph starts unticked');
  await other.setAutoApprove({ ...OFF, edits: true });
  assert.deepEqual(await test_.saved(), ALL, 'and saving it leaves the first alone');

  await writeFile(file, JSON.stringify({ autoApprove: { Test: { writes: 'yes', edits: 1, deletes: true } } }));
  assert.equal(await test_.saved(), null);
  await writeFile(file, '{ not json');
  assert.equal(await test_.saved(), null);
  assert.deepEqual(await test_.autoApprove(), OFF);
});

test('advanced raw graph access is off by default, per graph, and can be limited to local models', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'lsai-settings-')), 'settings.json');
  const sandbox = new Settings({ file, graph: 'AI Sandbox', fallback: () => OFF });
  assert.deepEqual(await sandbox.advancedGraphTools(), { enabled: false, localOnly: false });
  assert.deepEqual(await sandbox.setAdvancedGraphTools({ enabled: true, localOnly: true }), {
    enabled: true,
    localOnly: true,
  });
  const other = new Settings({ file, graph: 'Real notes', fallback: () => OFF });
  assert.deepEqual(
    await other.advancedGraphTools(),
    { enabled: false, localOnly: false },
    'enabling a sandbox does not enable another graph',
  );
  await assert.rejects(sandbox.setAdvancedGraphTools({ enabled: true, localOnly: 'yes' }), /localOnly/);
  // Existing saved settings retain their former all-model scope when this switch is introduced.
  await writeFile(file, JSON.stringify({ advancedGraphTools: { 'AI Sandbox': { enabled: true, banWords: [] } } }));
  assert.deepEqual(await sandbox.advancedGraphTools(), { enabled: true, localOnly: false });
  await writeFile(file, JSON.stringify({ advancedGraphTools: { 'AI Sandbox': { enabled: 'yes', banWords: [] } } }));
  assert.deepEqual(
    await sandbox.advancedGraphTools(),
    { enabled: false, localOnly: false },
    'a damaged value fails closed',
  );
});

test('banned words are one global list; older per-graph raw-tool lists carry over', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'lsai-settings-')), 'settings.json');
  const sandbox = new Settings({ file, graph: 'AI Sandbox', fallback: () => OFF });
  assert.deepEqual(await sandbox.bannedWords(), []);
  await writeFile(
    file,
    JSON.stringify({
      advancedGraphTools: {
        'AI Sandbox': { enabled: true, banWords: ['secret'] },
        'Real notes': { enabled: false, banWords: ['SECRET', 'passport'] },
      },
    }),
  );
  assert.deepEqual(await sandbox.bannedWords(), ['secret', 'passport'], "both graphs' old lists, without duplicates");
  // Saving the raw-tool switch drops this graph's old words, so they move to the global list first.
  await sandbox.setAdvancedGraphTools({ enabled: false, localOnly: false });
  const other = new Settings({ file, graph: 'Real notes', fallback: () => OFF });
  assert.deepEqual(await other.bannedWords(), ['secret', 'passport'], 'one list for every graph');
  assert.deepEqual(await sandbox.setBannedWords([' bank ', 'BANK', '/паспорт\\s*\\d+/', 'account number']), [
    'bank',
    '/паспорт\\s*\\d+/',
    'account number',
  ]);
  assert.deepEqual(await other.bannedWords(), ['bank', '/паспорт\\s*\\d+/', 'account number']);
  await assert.rejects(sandbox.setBannedWords(['two\nlines']), /one line/);
  await assert.rejects(sandbox.setBannedWords(['/(unclosed/']), /isn't a valid regular expression/);
  await assert.rejects(sandbox.setBannedWords('bank'), /must be a list/);
});

test("Claude's sandbox: off until you choose, and a damaged value counts as off", async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'lsai-settings-')), 'settings.json');
  const s = new Settings({ file, graph: 'Test', fallback: () => OFF });
  assert.equal((await s.sandbox()).enabled, false);
  const on = {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: false,
  };
  assert.deepEqual(await s.setSandbox(on), on);
  assert.deepEqual(await s.sandbox(), on);
  await assert.rejects(s.setSandbox({ enabled: true }), /"sandbox" needs/);
  await writeFile(file, JSON.stringify({ sandbox: { enabled: 'yes' } }));
  assert.equal((await s.sandbox()).enabled, false);
});

test('simultaneous settings changes preserve each change', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'lsai-settings-')), 'settings.json');
  const s = new Settings({ file, graph: 'Test', fallback: () => OFF });
  const worker = { writes: false, edits: true, deletes: false };
  const sandbox = {
    enabled: true,
    failIfUnavailable: false,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: true,
  };
  await Promise.all([s.setAutoApprove(ALL), s.setWorkerAuto(worker), s.setSandbox(sandbox)]);
  assert.deepEqual(await s.autoApprove(), ALL);
  assert.deepEqual(await s.workerAuto(), worker);
  assert.deepEqual(await s.sandbox(), sandbox);
});

test('boxes start from config.json', () => {
  assert.deepEqual(autoApproveFrom('none'), OFF);
  assert.deepEqual(autoApproveFrom('additions'), { writes: true, edits: false, deletes: false });
  assert.deepEqual(autoApproveFrom('own'), { writes: true, edits: false, deletes: false });
  assert.deepEqual(autoApproveFrom('all'), ALL);
});

/** Real write tools with these boxes. Returns whether each change skipped its card. */
async function withBoxes(boxes: AutoApprove | null, autoApply: 'none' | 'additions' | 'all' = 'none') {
  const fake = new FakeLogseq();
  const reader = new GraphReader({ run: fake.run, graph: 'AI Sandbox' });
  const policy = new Policy({ deny: [], allow: [] });
  const runDir = await mkdtemp(join(tmpdir(), 'lsai-boxes-'));
  const tools = writeTools({
    run: fake.run,
    reader,
    policy,
    ensureGraph: async () => {},
    graph: 'AI Sandbox',
    writeGraphs: ['AI Sandbox'],
    runDir,
    autoApply,
    autoApprove: async () => boxes,
    memory: { title: 'AI Memory', invalidate: () => {} },
  });
  const tool = (n: string): ToolDef => tools.find((t) => t.name === n) as ToolDef;
  const seen: boolean[] = [];
  const c: ToolContext = {
    locality: 'cloud',
    chatId: 'c',
    turnId: 't',
    approve: async (req) => {
      seen.push(req.auto === true);
      return {
        view: { ...req, id: 'x', chatId: 'c', turnId: 't', createdAt: 0 },
        decision: { decision: 'reject', reason: 'user' },
      };
    },
  };
  const auto = async (name: string, args: Record<string, unknown>): Promise<boolean | undefined> => {
    seen.length = 0;
    await tool(name).run(args, c);
    return seen[0];
  };
  return { auto };
}

test('each box covers its own kind of change, and only that', async () => {
  const uuid = sampleEntities().find((e) => e.title.startsWith('Apples'))?.uuid as string;
  const add = { page: 'AI Test', markdown: '- plain text' };
  const edit = { edits: [{ uuid, content: 'Apples are green' }] };
  const del = { uuids: [uuid] };
  const delPage = { pages: ['AI Test 2'] };

  const w = await withBoxes({ ...OFF, writes: true });
  assert.deepEqual(
    [
      await w.auto('insert_blocks', add),
      await w.auto('update_blocks', edit),
      await w.auto('remove_blocks', del),
      await w.auto('remove_pages', delPage),
    ],
    [true, false, false, false],
  );
  const e = await withBoxes({ ...OFF, edits: true });
  assert.deepEqual(
    [
      await e.auto('insert_blocks', add),
      await e.auto('update_blocks', edit),
      await e.auto('remove_blocks', del),
      await e.auto('remove_pages', delPage),
    ],
    [false, true, false, false],
  );
  const d = await withBoxes({ ...OFF, deletes: true });
  assert.deepEqual(
    [
      await d.auto('insert_blocks', add),
      await d.auto('update_blocks', edit),
      await d.auto('remove_blocks', del),
      await d.auto('remove_pages', delPage),
    ],
    [false, false, true, true],
  );
});

test('saved boxes replace autoApply; nothing saved leaves it in charge', async () => {
  const add = { page: 'AI Test', markdown: '- plain text' };
  assert.equal(
    await (await withBoxes(OFF, 'additions')).auto('insert_blocks', add),
    false,
    'unticking wins over config.json',
  );
  assert.equal(await (await withBoxes(null, 'additions')).auto('insert_blocks', add), true);
});

test('a warning still gets the card, and the boxes never cover memory, even all ticked', async () => {
  const b = await withBoxes(ALL);
  assert.equal(await b.auto('insert_blocks', { page: 'AI Test', markdown: '- see https://example.com/x' }), false);
  assert.equal(
    await b.auto('insert_blocks', { page: 'AI Test', markdown: '- ![x](https://example.com/a.png)' }),
    false,
  );
  assert.equal(
    await b.auto('remove_pages', { pages: ['AI Test'] }),
    false,
    'hidden descendants keep a page delete reviewable',
  );
  assert.equal(await b.auto('remember', { text: 'Likes tea' }), false);
});

test('work limits persist and an invalid update preserves the previous settings', async () => {
  const save = (workLimits: unknown) => http('POST', '/v1/settings', tokens.plugin, { workLimits });
  assert.equal((await save({ queueSize: '120', apiToolRounds: 0 })).status, 200);
  assert.equal((await save({ memoryPercent: 100 })).status, 400);
  const { workLimits } = (await http('GET', '/v1/settings', tokens.plugin)).json;
  assert.equal(workLimits.queueSize, 120);
  assert.equal(workLimits.apiToolRounds, 0);
  assert.equal(workLimits.stopAtApiTimeout, false);
});

test('Claude source changes are limited to named installations and panel access', async () => {
  for (const claudeSource of ['desktop', 'cli']) {
    assert.equal((await http('POST', '/v1/settings', tokens.plugin, { claudeSource })).status, 200);
    assert.equal(JSON.parse(await readFile(paths.settings, 'utf8')).claudeSource, claudeSource);
  }
  assert.equal((await http('POST', '/v1/settings', tokens.plugin, { claudeSource: '/tmp/claude' })).status, 400);
  assert.equal((await http('GET', '/v1/claude-status', appToken)).status, 401);
});

test('automatic AI tagging defaults on and persists a boolean choice', async () => {
  const path = '/v1/settings';
  assert.equal((await http('GET', path, tokens.plugin)).json.aiTagEnabled, true);
  assert.equal((await http('POST', path, tokens.plugin, { aiTagEnabled: false })).status, 200);
  assert.equal((await http('GET', path, tokens.plugin)).json.aiTagEnabled, false);
  assert.equal((await http('POST', path, tokens.plugin, { aiTagEnabled: 'false' })).status, 400);
  assert.equal(JSON.parse(await readFile(paths.settings, 'utf8')).aiTagEnabled, false);
});
