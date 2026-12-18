import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { ApprovalRequest } from '../src/approvals/approval-queue/index.ts';
import { enableKnownGraphsByDefault } from '../src/application/bridge-runtime/index.ts';
import type { Graph, Runtime } from '../src/application/bridge-runtime/index.ts';
import type { Tokens } from '../src/security/token-authentication/index.ts';
import type { DataPaths } from '../src/configuration/bridge-configuration/index.ts';
import type { GNode } from '../src/graph/graph-entities/index.ts';
import { GraphReader } from '../src/graph/graph-reader/index.ts';
import { shutdown } from '../src/http/bridge-http-server/index.ts';
import { PrivacyRules } from '../src/policy/privacy-levels/index.ts';
import { Policy, visibleTo } from '../src/policy/privacy-policy/index.ts';
import { parsePill, parseRules, RuleError } from '../src/policy/privacy-rules/index.ts';
import { SettingsError } from '../src/configuration/bridge-settings/index.ts';
import type { ToolContext, ToolDef } from '../src/tools/tool-contracts/index.ts';
import { modeAllows, ToolRunner } from '../src/tools/tool-runner/index.ts';
import { graphWrites, MARK_TOOL } from '../src/tools/graph-write-tools/index.ts';
import { clientRuntime } from './fixtures/client-runtime.ts';
import { AI_ACCESS, FakeLogseq } from './fixtures/fake-graph.ts';

const blank: GNode = {
  id: 1,
  uuid: null,
  title: 'Note',
  name: 'note',
  ident: null,
  pageId: null,
  parentId: null,
  order: '',
  journalDay: null,
  status: null,
  tags: [],
  refs: [],
  props: new Map(),
  properties: [],
  createdAt: null,
  updatedAt: null,
  createdFromProperty: null,
  parent: null,
};
const tagged = (...tags: string[]): GNode['tags'] =>
  tags.map((title, i) => ({ id: i + 10, title, ident: `user.class/${title}` }));

function policy(lists: { local?: string[]; cloud?: string[]; none?: string[] }): Policy {
  const p = new Policy({ deny: [], allow: [] });
  p.setLevels({
    local: (lists.local ?? []).map(parsePill),
    cloud: (lists.cloud ?? []).map(parsePill),
    none: (lists.none ?? []).map(parsePill),
  });
  return p;
}
const level = (p: Policy, page: Partial<GNode>): string =>
  p.evaluate({ node: { ...blank, ...page }, chain: [] }).visibility;

test('a pill: tag, page, property, regex or a config rule', () => {
  assert.deepEqual(parsePill(' #Work '), { kind: 'tag', tag: 'work', source: '#Work' });
  assert.deepEqual(parsePill('#[[My Tag]]'), { kind: 'tag', tag: 'my tag', source: '#[[My Tag]]' });
  assert.deepEqual(parsePill('Diary'), { kind: 'page', title: 'diary', source: 'Diary' });
  assert.deepEqual(parsePill('[[#odd]]'), { kind: 'page', title: '#odd', source: '[[#odd]]' });
  assert.deepEqual(parsePill('Client::'), { kind: 'property', name: 'client', value: null, source: 'Client::' });
  assert.deepEqual(parsePill('Client:: ACME'), {
    kind: 'property',
    name: 'client',
    value: 'acme',
    source: 'Client:: ACME',
  });
  assert.equal(parsePill('/^work/').kind, 'regex');
  assert.equal(parsePill('/^work/i').kind, 'regex');
  assert.deepEqual(parsePill('journal:..2025-12-31'), {
    kind: 'journal',
    from: null,
    to: 20251231,
    source: 'journal:..2025-12-31',
  });
  // A page that happens to read like a rule type stays a page.
  assert.deepEqual(parsePill('Page: notes'), { kind: 'page', title: 'page: notes', source: 'Page: notes' });
});

test('a pill that would not do what it looks like is refused', () => {
  for (const bad of ['', '   ', '#', '/(/', '/a/g', '/a/gi', 'journal:2026-13-01..', 'x'.repeat(201)]) {
    assert.throws(() => parsePill(bad), RuleError, bad);
  }
});

test('None hides from every model, Local from cloud models, and the strictest list wins', () => {
  const p = policy({ local: ['#secret', 'Both'], none: ['Diary', 'Both'] });
  assert.equal(level(p, { title: 'Diary', name: 'diary' }), 'hidden');
  assert.equal(level(p, { tags: tagged('secret') }), 'local');
  assert.equal(level(p, { title: 'Both', name: 'both' }), 'hidden');
  assert.equal(level(p, {}), 'cloud');
});

test('a list reaches every block of a page and everything under a block', () => {
  const p = policy({ local: ['#secret'] });
  const page = { ...blank, tags: tagged('secret') };
  const block = { ...blank, id: 2, name: null, pageId: 1 };
  assert.equal(p.evaluate({ node: block, chain: [page] }).visibility, 'local');
});

test('Cloud: empty changes nothing; with rules, cloud models read only what matches', () => {
  assert.equal(level(policy({}), {}), 'cloud');
  const p = policy({ cloud: ['#public', 'Shared'] });
  assert.equal(level(p, {}), 'local');
  assert.equal(visibleTo('local', 'local'), true, 'the rest stays readable for local models');
  assert.equal(level(p, { tags: tagged('public') }), 'cloud');
  assert.equal(level(p, { title: 'Shared', name: 'shared' }), 'cloud');
});

test('Cloud can never loosen the stricter lists or a mark in the note', () => {
  const p = policy({ cloud: ['#public'], local: ['#secret'], none: ['#hide'] });
  assert.equal(level(p, { tags: tagged('public', 'secret') }), 'local');
  assert.equal(level(p, { tags: tagged('public', 'hide') }), 'hidden');
  assert.equal(level(p, { tags: tagged('public'), props: new Map([['ai-access', ['none']]]) }), 'hidden');
  assert.equal(level(p, { tags: tagged('public'), props: new Map([['ai-access', ['local-only']]]) }), 'local');
  assert.equal(level(p, { tags: tagged('public'), props: new Map([['ai-access', ['typo']]]) }), 'hidden');
});

test('#private works out of the box and stops when you remove it, while ai-access keeps working', () => {
  const on = new Policy({ deny: [], allow: [] });
  assert.equal(level(on, { tags: tagged('private') }), 'local');
  const off = policy({});
  assert.equal(level(off, { tags: tagged('private') }), 'cloud');
  assert.equal(level(off, { props: new Map([['ai-access', ['local-only']]]) }), 'local');
  assert.equal(level(off, { props: new Map([['ai-access', ['none']]]) }), 'hidden');
});

test('config.json rules stay in force whatever the lists say', () => {
  const p = new Policy({ deny: parseRules(['page:Diary']), allow: [] });
  p.setLevels({ local: [], cloud: [parsePill('Diary')], none: [] });
  assert.equal(level(p, { title: 'Diary', name: 'diary' }), 'hidden');
});

test("a regex matches page titles, tags and property names, but not Logseq's own tags", () => {
  const p = policy({ local: ['/^(client|acme)/'] });
  assert.equal(level(p, { title: 'Client notes', name: 'client notes' }), 'local');
  assert.equal(level(p, { tags: tagged('acme-2026') }), 'local');
  assert.equal(level(p, { props: new Map([['client-id', ['7']]]) }), 'local');
  assert.equal(level(p, { title: 'Other', name: 'other' }), 'cloud');
  const wide = policy({ none: ['/^p/'] });
  const builtIn = [{ id: 3, title: 'Page', ident: 'logseq.class/Page' }];
  assert.equal(level(wide, { title: 'Other', name: 'other', tags: builtIn }), 'cloud', 'every page has #Page');
});

test('what a list names belongs to you, including what a regex names', () => {
  const p = policy({ cloud: ['#public', 'share:: yes'], none: ['/^client/'] });
  for (const t of ['public', 'PUBLIC', 'client-a', 'private']) assert.equal(p.isProtectedTag(t), true, t);
  assert.equal(p.isProtectedTag('work'), false);
  for (const name of ['share', 'ai-access', 'client-id']) assert.equal(p.isProtectedProperty(name), true, name);
  assert.equal(p.isProtectedProperty('priority'), false);
  assert.equal(policy({}).isProtectedTag('private'), true, "even off the list, models still can't touch it");
});

test('the lists start with #private, save privately and load again', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'lsai-lists-')), 'privacy.json');
  const p = new Policy({ deny: [], allow: [] });
  const rules = new PrivacyRules({ file, policy: p, fixed: 2 });
  assert.deepEqual(rules.state(), {
    rules: { local: ['#private'], cloud: [], none: [] },
    fixed: 2,
    writeGraphs: [],
    syncedGraphs: [],
  });
  let changed = 0;
  const live = new PrivacyRules({ file, policy: p, fixed: 0, changed: () => (changed += 1) });
  assert.deepEqual(await live.set({ local: [' #a ', '#A', 'Diary'], cloud: [], none: ['/^x/'] }), {
    local: ['#a', 'Diary'],
    cloud: [],
    none: ['/^x/'],
  });
  assert.equal(changed, 1);
  assert.equal(level(p, { tags: tagged('private') }), 'cloud', 'in force at once');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const again = new Policy({ deny: [], allow: [] });
  new PrivacyRules({ file, policy: again, fixed: 0 });
  assert.equal(level(again, { title: 'xy', name: 'xy' }), 'hidden');
});

test('a bad list changes nothing', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'lsai-lists-')), 'privacy.json');
  const p = new Policy({ deny: [], allow: [] });
  const rules = new PrivacyRules({ file, policy: p, fixed: 0 });
  for (const bad of [
    null,
    'x',
    {},
    { local: [], cloud: [] },
    { local: ['/(/'], cloud: [], none: [] },
    { local: [1], cloud: [], none: [] },
    { local: Array(201).fill('#a'), cloud: [], none: [] },
  ]) {
    await assert.rejects(rules.set(bad), SettingsError);
  }
  assert.deepEqual(rules.state().rules.local, ['#private']);
  await assert.rejects(readFile(file), /ENOENT/);
  assert.equal(level(p, { tags: tagged('private') }), 'local');
});

test('a damaged file stops the bridge rather than dropping rules', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'lsai-lists-')), 'privacy.json');
  for (const text of ['{ nope', '[]', JSON.stringify({ local: ['/(/'], cloud: [], none: [] })]) {
    await writeFile(file, text);
    assert.throws(
      () => new PrivacyRules({ file, policy: new Policy({ deny: [], allow: [] }), fixed: 0 }),
      /privacy\.json/,
    );
  }
});

test('the graphs the AI may change: config.json until you choose, then your choice', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'lsai-lists-')), 'privacy.json');
  const live = ['AI Sandbox'];
  const p = new Policy({ deny: [], allow: [] });
  const rules = new PrivacyRules({ file, policy: p, fixed: 0, writeGraphs: live });
  assert.deepEqual(rules.state().writeGraphs, ['AI Sandbox']);
  assert.equal(rules.hasWriteGraphChoice, false, 'the initial selection may still receive the default all-graphs list');
  await rules.set({ local: ['#a'], cloud: [], none: [] });
  assert.equal(
    JSON.parse(await readFile(file, 'utf8')).writeGraphs,
    undefined,
    'saving the lists decides nothing about writes',
  );

  assert.deepEqual(await rules.setWriteGraphs(['Logseq DB']), ['Logseq DB']);
  assert.equal(rules.hasWriteGraphChoice, true, 'removing a graph later must not cause it to return on restart');
  assert.deepEqual(live, ['Logseq DB'], 'the same list the CLI and the write tools hold, so it holds at once');
  await rules.set({ local: ['#b'], cloud: [], none: [] });
  assert.deepEqual(
    JSON.parse(await readFile(file, 'utf8')).writeGraphs,
    ['Logseq DB'],
    'saving the lists keeps your choice',
  );

  const restarted = ['AI Sandbox'];
  new PrivacyRules({ file, policy: p, fixed: 0, writeGraphs: restarted });
  assert.deepEqual(restarted, ['Logseq DB'], 'it replaces config.json after a restart');

  await rules.setWriteGraphs([]);
  const off = ['AI Sandbox'];
  new PrivacyRules({ file, policy: p, fixed: 0, writeGraphs: off });
  assert.deepEqual(off, [], 'an empty choice is a choice');
});

test('an untouched settings state enables every graph Logseq knows, then respects removals', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'lsai-lists-')), 'privacy.json');
  const live: string[] = [];
  const rules = new PrivacyRules({ file, policy: new Policy({ deny: [], allow: [] }), fixed: 0, writeGraphs: live });
  const graph = {
    cli: { runDiagnostic: async () => ({ ok: true, stdout: '  AI Sandbox\n* Logseq DB\n  Archive\nCount: 3\n' }) },
  } as unknown as Graph;
  await enableKnownGraphsByDefault(graph, rules);
  assert.deepEqual(live, ['AI Sandbox', 'Logseq DB', 'Archive']);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).writeGraphs, live);

  await rules.setWriteGraphs(['Logseq DB']);
  await enableKnownGraphsByDefault(graph, rules);
  assert.deepEqual(live, ['Logseq DB'], 'a graph the user removed must not return');
});

test('a bad graph list changes nothing, and a damaged one stops the bridge', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'lsai-lists-')), 'privacy.json');
  const live = ['AI Sandbox'];
  const rules = new PrivacyRules({ file, policy: new Policy({ deny: [], allow: [] }), fixed: 0, writeGraphs: live });
  for (const bad of [null, 'x', [1], [''], ['a\nb'], Array(51).fill('x')]) {
    await assert.rejects(rules.setWriteGraphs(bad), SettingsError);
  }
  assert.deepEqual(live, ['AI Sandbox']);
  await writeFile(file, JSON.stringify({ local: [], cloud: [], none: [], writeGraphs: 'everything' }));
  assert.throws(
    () => new PrivacyRules({ file, policy: new Policy({ deny: [], allow: [] }), fixed: 0 }),
    /privacy\.json/,
  );
});

/** Real write tools on the fake graph, answering every card with Apply. */
async function writes(lists: { local?: string[]; cloud?: string[]; none?: string[] } = { local: ['#private'] }) {
  const fake = new FakeLogseq();
  const reader = new GraphReader({ run: fake.run, graph: 'AI Sandbox' });
  const p = policy(lists);
  const runDir = await mkdtemp(join(tmpdir(), 'lsai-mark-'));
  const all = graphWrites({
    run: fake.run,
    reader,
    policy: p,
    ensureGraph: async () => {},
    graph: 'AI Sandbox',
    writeGraphs: ['AI Sandbox'],
    runDir,
  });
  const cards: ApprovalRequest[] = [];
  const ctx = (locality: 'local' | 'cloud', answer: 'apply' | 'reject' = 'apply'): ToolContext => ({
    locality,
    chatId: 'c',
    turnId: 't',
    approve: async (req) => {
      cards.push(req);
      return {
        view: { ...req, id: 'a', chatId: 'c', turnId: 't', createdAt: 0 },
        decision: { decision: answer, reason: 'user' },
      };
    },
  });
  const mark = all.localTools.find((t) => t.name === MARK_TOOL) as ToolDef;
  const tool = (n: string): ToolDef => all.tools.find((t) => t.name === n) as ToolDef;
  const page = (title: string) => [...fake.byId.values()].find((e) => e.title === title && e.name);
  const access = (title: string) => fake.byId.get(page(title)?.props?.[AI_ACCESS] as number)?.title;
  const tags = (title: string) => (page(title)?.tags ?? []).map((t) => fake.byId.get(t)?.title);
  return { fake, p, mark, tool, cards, ctx, page, access, tags, all };
}

test('a local model can mark a page each of the three ways, after a card no setting skips', async () => {
  const w = await writes();
  assert.match((await w.mark.run({ page: 'AI Test 2', mark: 'private' }, w.ctx('local'))).text, /^Applied/);
  assert.ok(w.tags('AI Test 2').includes('private'));
  assert.equal(w.cards[0]?.alwaysAsk, true);
  assert.equal(w.cards[0]?.body.kind === 'text' && w.cards[0].body.text, '#private');
  assert.match(String(w.cards[0]?.warnings), /Only you can undo/);

  const local = await writes();
  await local.mark.run({ page: 'AI Test 2', mark: 'local-only' }, local.ctx('local'));
  assert.equal(local.access('AI Test 2'), 'local-only');

  const none = await writes();
  await none.mark.run({ page: 'AI Test 2', mark: 'none' }, none.ctx('local'));
  assert.equal(none.access('AI Test 2'), 'none');
  assert.match(String(none.cards[0]?.warnings), /including this one/);
  assert.equal(none.cards[0]?.alwaysAsk, true);
});

test('saying no to the card changes nothing', async () => {
  const w = await writes();
  await w.mark.run({ page: 'AI Test 2', mark: 'none' }, w.ctx('local', 'reject'));
  assert.equal(w.access('AI Test 2'), undefined);
});

test("a cloud model can't mark a page, even by calling the tool directly", async () => {
  const w = await writes();
  await assert.rejects(w.mark.run({ page: 'AI Test 2', mark: 'private' }, w.ctx('cloud')), /Only a local model/);
  assert.deepEqual(w.tags('AI Test 2'), []);
  assert.equal(w.cards.length, 0);
});

test('only local chats get the tool: not cloud models or @ai', async () => {
  const w = await writes();
  const tool = { ...w.mark };
  const runner = new ToolRunner({
    tools: [],
    localOnly: w.all.localTools,
    audit: { record: async () => {} } as never,
    events: () => ({ append: () => undefined }) as never,
    approvals: {} as never,
  });
  assert.deepEqual(
    (await runner.toolsFor('local')).map((t) => t.name),
    [MARK_TOOL],
  );
  assert.deepEqual(await runner.toolsFor('cloud'), []);
  assert.equal(modeAllows('worker', tool), false);
  assert.match(
    (
      await runner.call(
        MARK_TOOL,
        { page: 'AI Test 2', mark: 'private' },
        { locality: 'cloud', chatId: 'c', turnId: 't' },
      )
    ).text,
    /no tool called/,
  );
});

test('the tool only offers the three marks, and never a way to loosen or remove', async () => {
  const w = await writes();
  for (const mark of ['cloud-ok', 'remove', '', undefined]) {
    await assert.rejects(w.mark.run({ page: 'AI Test 2', mark }, w.ctx('local')), /must be private/);
  }
  assert.equal(w.cards.length, 0);
});

test("a page the model can't see stays out of reach, and a mark it already has is refused", async () => {
  const w = await writes({ local: ['#private'], none: ['AI Test 2'] });
  await assert.rejects(w.mark.run({ page: 'AI Test 2', mark: 'none' }, w.ctx('local')), /No page named/);
  const twice = await writes();
  await twice.mark.run({ page: 'AI Test 2', mark: 'private' }, twice.ctx('local'));
  await assert.rejects(
    twice.mark.run({ page: 'AI Test 2', mark: 'private' }, twice.ctx('local')),
    /already has this mark/,
  );
});

test('with #private off the list the tool says so, because the tag would protect nothing', async () => {
  const w = await writes({});
  await assert.rejects(w.mark.run({ page: 'AI Test 2', mark: 'private' }, w.ctx('local')), /Use "local-only"/);
  await w.mark.run({ page: 'AI Test 2', mark: 'local-only' }, w.ctx('local'));
  assert.equal(w.access('AI Test 2'), 'local-only');
});

test('a graph without ai-access gets the property when it is first needed', async () => {
  const w = await writes();
  w.fake.byId.delete(196);
  await w.mark.run({ page: 'AI Test 2', mark: 'local-only' }, w.ctx('local'));
  const value = Object.entries(w.page('AI Test 2')?.props ?? {}).find(([k]) => k.startsWith('user.property/ai-access'));
  assert.equal(w.fake.byId.get(value?.[1] as number)?.title, 'local-only');
});

test('models may add restrictive privacy tags, but never expose or remove privacy controls', async () => {
  const w = await writes({ local: ['#private'], none: ['/^client/'] });
  for (const locality of ['local', 'cloud'] as const) {
    for (const markdown of ['- note #private', '- x #[[private]]', '- client-a #client-a', '- a\n  - b #Private.']) {
      assert.match(
        (await w.tool('insert_blocks').run({ page: 'AI Test 2', markdown }, w.ctx(locality))).text,
        /^Applied/,
        markdown,
      );
    }
  }
  const exposure = await writes({ local: ['#private'], cloud: ['#public', 'share:: yes'], none: ['/^client/'] });
  for (const markdown of ['- #public', '- share:: yes', '- ai-access:: cloud-ok']) {
    await assert.rejects(
      exposure.tool('insert_blocks').run({ page: 'AI Test 2', markdown }, exposure.ctx('local')),
      /only the user may/,
      markdown,
    );
  }
  await assert.rejects(
    exposure.tool('create_task').run({ page: 'AI Test 2', content: 'do it #public' }, exposure.ctx('local')),
    /only the user may/,
  );
  await assert.rejects(
    exposure
      .tool('update_blocks')
      .run(
        { edits: [{ uuid: 'a558ac4e-ae05-43f3-af22-f167c5f56975', content: 'Apples #public' }] },
        exposure.ctx('local'),
      ),
    /only the user may/,
  );
  await assert.rejects(
    w
      .tool('update_blocks')
      .run({ edits: [{ uuid: 'ef13d15c-eb66-4eb1-ab54-edbae48baa8e', content: 'Edited secret' }] }, w.ctx('local')),
    /only the user may remove it/,
  );
});

test('ordinary text is left alone, and an edit may keep a tag the block already has', async () => {
  const w = await writes();
  for (const markdown of [
    '- see https://example.com/a#private',
    '- c#private',
    '- my #work tag',
    '- [[private]] is a page',
  ]) {
    assert.match(
      (await w.tool('insert_blocks').run({ page: 'AI Test 2', markdown }, w.ctx('cloud'))).text,
      /^Applied/,
      markdown,
    );
  }
  assert.match(
    (
      await w
        .tool('update_blocks')
        .run(
          { edits: [{ uuid: 'ef13d15c-eb66-4eb1-ab54-edbae48baa8e', content: 'Edited secret #private' }] },
          w.ctx('local'),
        )
    ).text,
    /^Applied/,
  );
});

test('metadata may add restrictive tags, but cannot remove or create privacy controls', async () => {
  const w = await writes({ local: ['#private'], none: ['/^client/', 'share::'] });
  const uuid = 'a558ac4e-ae05-43f3-af22-f167c5f56975';
  await assert.match(
    (await w.tool('update_blocks').run({ edits: [{ uuid, add_tags: ['private'] }] }, w.ctx('local'))).text,
    /^Applied/,
  );
  await assert.rejects(
    w.tool('update_blocks').run({ edits: [{ uuid, remove_tags: ['private'] }] }, w.ctx('local')),
    /only be added/,
  );
  await assert.rejects(
    w.tool('create_property').run({ name: 'client-id', type: 'default', cardinality: 'one' }, w.ctx('local')),
    /privacy properties/,
  );
  await assert.rejects(
    w.tool('create_property').run({ name: 'share', type: 'default', cardinality: 'one' }, w.ctx('local')),
    /privacy properties/,
  );
});

test('reply warnings flag a privacy tag for reviewed chat actions', async () => {
  const w = await writes({ cloud: ['#public'] });
  assert.match(String(await w.all.actions.replyWarnings('Tagged #public now', { locality: 'cloud' })), /#public/);
  assert.deepEqual(await w.all.actions.replyWarnings('Nothing to see', { locality: 'cloud' }), []);
});

let rt: Runtime;
let paths: DataPaths;
let tokens: Tokens;
let appToken: string;
let port: number;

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

test('only the panel can choose the graphs the AI may change', async () => {
  const saved = await http('POST', '/v1/settings', tokens.plugin, { writeGraphs: ['AI Sandbox', 'Logseq DB'] });
  assert.deepEqual(saved.json.privacy.writeGraphs, ['AI Sandbox', 'Logseq DB']);
  assert.equal(saved.json.writable, true);
  assert.equal((await http('POST', '/v1/settings', tokens.plugin, { writeGraphs: 'all' })).status, 400);
  assert.equal((await http('POST', '/v1/settings', appToken, { writeGraphs: [] })).status, 401);
  const off = await http('POST', '/v1/settings', tokens.plugin, { writeGraphs: [] });
  assert.equal(off.json.writable, false, 'in force at once');
});

test('the lists are saved through the settings, and only the panel can reach them', async () => {
  const first = (await http('GET', '/v1/settings', tokens.plugin)).json.privacy;
  assert.deepEqual(first.rules, { local: ['#private'], cloud: [], none: [] });
  const privacy = { local: ['#private', 'Diary'], cloud: [], none: ['/^x/'] };
  const saved = await http('POST', '/v1/settings', tokens.plugin, { privacy });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.privacy.rules, privacy);
  assert.deepEqual(JSON.parse(await readFile(paths.privacy, 'utf8')), { ...privacy, writeGraphs: [] });

  const bad = await http('POST', '/v1/settings', tokens.plugin, { privacy: { local: ['/(/'], cloud: [], none: [] } });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error?.message ?? bad.json.error, /regular expression/);
  assert.equal((await http('POST', '/v1/settings', appToken, { privacy })).status, 401);
  assert.deepEqual((await http('GET', '/v1/settings', tokens.plugin)).json.privacy.rules, privacy);
});

test("the panel's lists are per graph: the open graph's apply, others wait, and they survive a restart", async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'lsai-lists-')), 'privacy.json');
  const p = new Policy({ deny: [], allow: [] });
  let changed = 0;
  const rules = new PrivacyRules({ file, policy: p, fixed: 0, changed: () => (changed += 1) });
  rules.useGraph('Work');
  assert.equal(
    level(p, { title: 'Diary', name: 'diary' }),
    'cloud',
    'nothing synced yet: the older single list applies',
  );

  await rules.setForGraph('Home', { local: ['#private'], cloud: [], none: ['Diary'] });
  assert.equal(level(p, { title: 'Diary', name: 'diary' }), 'cloud', "another graph's lists wait until it opens");
  await rules.setForGraph('Work', { local: ['#private', 'Diary'], cloud: [], none: [] });
  assert.equal(level(p, { title: 'Diary', name: 'diary' }), 'local', 'the open graph is in force at once');
  rules.useGraph('Home');
  assert.equal(level(p, { title: 'Diary', name: 'diary' }), 'hidden', 'switching graphs switches lists');
  assert.ok(changed >= 3, 'memory and caches hear about every switch');
  assert.deepEqual(rules.state().syncedGraphs.sort(), ['Home', 'Work']);
  assert.deepEqual(
    rules.state().rules,
    { local: ['#private'], cloud: [], none: [] },
    'the older list is kept for graphs not synced yet',
  );

  const again = new Policy({ deny: [], allow: [] });
  const reloaded = new PrivacyRules({ file, policy: again, fixed: 0 });
  reloaded.useGraph('Home');
  assert.equal(level(again, { title: 'Diary', name: 'diary' }), 'hidden');
  for (const [graph, lists] of [
    ['', { local: [], cloud: [], none: [] }],
    ['a\nb', { local: [], cloud: [], none: [] }],
    ['Home', { local: ['/(/'], cloud: [], none: [] }],
  ] as const) {
    await assert.rejects(reloaded.setForGraph(graph, lists), SettingsError);
  }
  assert.equal(level(again, { title: 'Diary', name: 'diary' }), 'hidden', 'a bad sync changes nothing');
});

test('the settings route stores a sync for its graph; only the panel can send one', async () => {
  const before = (await http('GET', '/v1/settings', tokens.plugin)).json;
  const graph = before.graph ?? 'AI Sandbox';
  const rules = { local: ['#private', 'Salary'], cloud: [], none: [] };
  const synced = await http('POST', '/v1/settings', tokens.plugin, {
    privacySync: { graph, rules, bannedWords: ['acme'] },
  });
  assert.equal(synced.status, 200);
  assert.deepEqual(synced.json.privacy.syncedGraphs, [graph]);
  if (before.graph !== null) assert.deepEqual(synced.json.bannedWords, ['acme'], 'banned words follow the open graph');
  assert.deepEqual(JSON.parse(await readFile(paths.privacy, 'utf8')).graphs, { [graph]: rules });
  assert.equal((await http('POST', '/v1/settings', tokens.plugin, { privacySync: 'everything' })).status, 400);
  assert.equal(
    (
      await http('POST', '/v1/settings', tokens.plugin, {
        privacySync: { graph, rules: { local: ['/(/'], cloud: [], none: [] } },
      })
    ).status,
    400,
  );
  assert.equal((await http('POST', '/v1/settings', appToken, { privacySync: { graph, rules } })).status, 401);
});
