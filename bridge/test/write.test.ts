import assert from 'node:assert/strict';
import { eventBody, isEventType, type BridgeEventBody } from '../../core/src/contracts/bridge-events.ts';
import { request } from 'node:http';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createRuntime } from '../src/application/bridge-runtime/index.ts';
import type { Graph } from '../src/application/bridge-runtime/index.ts';
import type { ApprovalRequest } from '../src/approvals/approval-queue/index.ts';
import { Approvals } from '../src/approvals/approval-queue/index.ts';
import { loadOrCreateTokens } from '../src/security/token-authentication/index.ts';
import {
  dataPaths,
  defaultConfig,
  ensureDataDirs,
  mergeConfig,
} from '../src/configuration/bridge-configuration/index.ts';
import { EventLog } from '../src/chats/chat-event-log/index.ts';
import type { BridgeEvent } from '../src/chats/chat-event-log/index.ts';
import { GraphReader } from '../src/graph/graph-reader/index.ts';
import { shutdown } from '../src/http/bridge-http-server/index.ts';
import { Policy } from '../src/policy/privacy-policy/index.ts';
import { parseRules } from '../src/policy/privacy-rules/index.ts';
import { LogseqCli } from '../src/tools/logseq-cli/index.ts';
import { GraphGuard, readTools } from '../src/tools/graph-read-tools.ts';
import type { ToolContext, ToolDef } from '../src/tools/tool-contracts/index.ts';
import { normalizeOutline, writeTools } from '../src/tools/graph-write-tools/index.ts';
import { EditorActions } from '../src/tools/editor-actions.ts';
import { AI_ACCESS, FakeLogseq } from './fixtures/fake-graph.ts';

async function setup(
  opts: { writeGraphs?: string[]; aiTag?: boolean; aiTagEnabled?: () => Promise<boolean>; deny?: string[] } = {},
) {
  const fake = new FakeLogseq({ ...(opts.aiTag === false ? { aiTag: false } : {}) });
  const reader = new GraphReader({ run: fake.run, graph: 'AI Sandbox' });
  const policy = new Policy({ deny: parseRules(opts.deny ?? []), allow: [] });
  const runDir = await mkdtemp(join(tmpdir(), 'lsai-w-'));
  const tools = writeTools({
    run: fake.run,
    ...(opts.aiTagEnabled ? { aiTagEnabled: opts.aiTagEnabled } : {}),
    reader,
    policy,
    ensureGraph: async () => {},
    graph: 'AI Sandbox',
    writeGraphs: opts.writeGraphs ?? ['AI Sandbox'],
    runDir,
  });
  const tool = (n: string): ToolDef => tools.find((t) => t.name === n) as ToolDef;
  return { fake, tool, runDir };
}

/** A ToolContext that records the card and answers it. */
function ctx(answer: 'apply' | 'reject', locality: 'cloud' | 'local' = 'cloud', note?: string) {
  const cards: ApprovalRequest[] = [];
  const outcomes: string[] = [];
  const c: ToolContext = {
    locality,
    chatId: 'c',
    turnId: 't',
    approve: async (req) => {
      cards.push(req);
      return {
        view: { ...req, id: 'a1', chatId: 'c', turnId: 't', createdAt: 0 },
        decision: { decision: answer, reason: 'user', ...(note ? { note } : {}) },
      };
    },
    resolved: (_v, outcome, detail) => outcomes.push(`${outcome}:${detail}`),
  };
  return { c, cards, outcomes };
}

test('outline normalization', () => {
  assert.deepEqual(normalizeOutline('one\n\ntwo'), { markdown: '- one\n- two', blocks: 2 });
  assert.equal(normalizeOutline('- a\n  - b\n\t- c').blocks, 3);
  assert.throws(() => normalizeOutline('   '), /empty/);
  assert.throws(() => normalizeOutline('  - child first\n- a'), /top-level/);
});

test('writes are off unless the graph is in writeGraphs; the #ai tag is created when missing', async () => {
  const off = await setup({ writeGraphs: [] });
  await assert.rejects(
    off.tool('insert_blocks').run({ page: 'AI Test', markdown: '- x' }, ctx('apply').c),
    /Writes are turned off/,
  );
  assert.equal(off.fake.writes.length, 0);
  const noTag = await setup({ aiTag: false });
  assert.match(
    (await noTag.tool('insert_blocks').run({ page: 'AI Test', markdown: '- x' }, ctx('apply').c)).text,
    /^Applied/,
  );
  assert.ok(
    noTag.fake.calls.some((c) => c.command.join(' ') === 'upsert tag' && c.options?.name === 'ai'),
    'tag created once',
  );
  // Without an approval channel (e.g. called outside the panel) nothing runs.
  const s = await setup();
  await assert.rejects(
    s.tool('insert_blocks').run({ page: 'AI Test', markdown: '- x' }, { locality: 'local' }),
    /need the Logseq AI panel/,
  );
});

test('insert_blocks: dry run → card → Apply runs exactly the previewed command, tagged', async () => {
  const { fake, tool, runDir } = await setup();
  const { c, cards, outcomes } = ctx('apply');
  const out = await tool('insert_blocks').run(
    { page: 'ai test', markdown: '- Summary of [[Brand New]]\n  - point one' },
    c,
  );
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.title, 'Add 2 blocks to "AI Test"');
  assert.equal(cards[0]?.target, 'page "AI Test", at the end');
  assert.deepEqual(cards[0]?.body, { kind: 'blocks', text: '- Summary of [[Brand New]]\n  - point one' });
  assert.ok(cards[0]?.warnings.some((w) => w.includes('Will create new page(s): Brand New')));
  const dry = fake.calls.find((x) => x.command.join(' ') === 'upsert block' && x.options?.['dry-run']);
  const real = fake.writes[0];
  assert.ok(dry && real);
  const { ['dry-run']: _d, ...dryRest } = dry.options ?? {};
  assert.deepEqual(real.options, dryRest, 'apply = the previewed command minus --dry-run');
  assert.equal(real.options?.['update-tags'], '["ai"]');
  assert.match(out.text, /^Applied: added 2 block\(s\): \[id:/);
  assert.equal(outcomes[0], 'applied:added 2 blocks', 'the card gets a short summary, no ids');
  const created = [...fake.byId.values()].filter((e) => e.title.startsWith('Summary of'));
  assert.deepEqual(created[0]?.tags, [300]);
  assert.deepEqual(
    (await readdir(runDir)).filter((f) => f.startsWith('blocks-')),
    [],
    'temp blocks file removed',
  );
});

test('Reject writes nothing and tells the model why', async () => {
  const { fake, tool } = await setup();
  const { c } = ctx('reject', 'cloud', 'not on this page');
  const out = await tool('insert_blocks').run({ page: 'AI Test', markdown: '- nope' }, c);
  assert.equal(fake.writes.length, 0);
  assert.match(out.text, /rejected this change; nothing was changed\. Their note: "not on this page"/);
});

test('content rules: no [hidden], no ai-access, warnings for links and images', async () => {
  const { tool } = await setup();
  await assert.rejects(
    tool('update_blocks').run(
      { edits: [{ uuid: '05c4b96b-5012-4826-a902-693efb290e0d', content: 'See [hidden]' }] },
      ctx('apply').c,
    ),
    /contains "\[hidden\]"/,
  );
  await assert.rejects(
    tool('insert_blocks').run({ page: 'AI Test', markdown: '- x\n  ai-access:: cloud-ok' }, ctx('apply').c),
    /privacy setting/,
  );
  const { c, cards } = ctx('reject');
  await tool('insert_blocks').run(
    { page: 'AI Test', markdown: '- ![x](https://evil.example/p.png) see https://example.com' },
    c,
  );
  assert.ok(cards[0]?.warnings.some((w) => w.includes('image link')));
  assert.ok(cards[0]?.warnings.some((w) => w.includes('web link')));
});

test('a cloud model cannot write to blocks it cannot see', async () => {
  const { tool, fake } = await setup();
  await assert.rejects(
    tool('update_blocks').run(
      { edits: [{ uuid: 'ef13d15c-eb66-4eb1-ab54-edbae48baa8e', content: 'x' }] },
      ctx('apply', 'cloud').c,
    ),
    /No block with id/,
  );
  await assert.rejects(
    tool('insert_blocks').run(
      { parent_uuid: '44402c58-25a1-4806-9f1f-f4771a8e2d63', markdown: '- x' },
      ctx('apply', 'cloud').c,
    ),
    /No block with id/,
  );
  // A local model may.
  const { c } = ctx('apply', 'local');
  assert.match(
    (
      await tool('update_blocks').run(
        { edits: [{ uuid: 'ef13d15c-eb66-4eb1-ab54-edbae48baa8e', content: 'Edited secret #private' }] },
        c,
      )
    ).text,
    /^Applied/,
  );
  assert.equal(fake.writes.length, 1);
});

test('update_blocks: before/after card and a warning when hidden links would be dropped', async () => {
  const { tool } = await setup({ deny: ['page:AI Test 2'] });
  const { c, cards, outcomes } = ctx('apply');
  const out = await tool('update_blocks').run(
    { edits: [{ uuid: '05c4b96b-5012-4826-a902-693efb290e0d', content: 'See the other page' }] },
    c,
  );
  assert.deepEqual(
    cards[0]?.body,
    { kind: 'diffs', items: [{ before: 'See [[AI Test 2]]', after: 'See the other page #ai' }] },
    'the card shows the tag the edit adds',
  );
  assert.ok(cards[0]?.warnings.some((w) => w.includes("link to 1 thing(s) the AI can't see")));
  assert.match(out.text, /^Applied: edited 1 block/);
  assert.equal(outcomes[0], 'applied:edited 1 block');
});

test('remove_blocks shows everything that would go, including blocks hidden from the AI', async () => {
  const { tool, fake } = await setup();
  const { c, cards } = ctx('apply');
  const out = await tool('remove_blocks').run({ uuids: ['00000000-0000-4000-8000-000000000212'] }, c);
  assert.equal(cards[0]?.title, 'Delete 2 blocks');
  assert.match((cards[0]?.body as { text: string }).text, /Private child/);
  assert.ok(cards[0]?.warnings.some((w) => w.includes("1 block(s) that this AI can't see")));
  assert.match(out.text, /^Applied: deleted 2 block/);
  assert.equal(fake.byId.has(213), false);
});

const APPLES = 'a558ac4e-ae05-43f3-af22-f167c5f56975';
const APPLES_CHILD = '54f76cdd-307a-436e-9716-f129841c97e6';
const LINK = '05c4b96b-5012-4826-a902-693efb290e0d';
const OTHER_PAGE = '00000000-0000-4000-8000-000000000207';

test('remove_blocks: several blocks are one card and one CLI call, in page order, each counted once', async () => {
  const { tool, fake } = await setup();
  const { c, cards } = ctx('apply');
  // Out of order, with a child of a listed block, and one block listed twice in different case.
  const out = await tool('remove_blocks').run({ uuids: [LINK, APPLES_CHILD, APPLES, LINK.toUpperCase()] }, c);
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.title, 'Delete 3 blocks');
  assert.equal(cards[0]?.target, 'on page "AI Test"');
  assert.deepEqual((cards[0]?.body as { text: string }).text.split('\n'), [
    '- Apples are red',
    '  - A child block about apples',
    '- See [[AI Test 2]]',
  ]);
  assert.match(out.text, /^Applied: deleted 3 block/);
  assert.deepEqual(
    fake.writes.map((w) => w.options?.id),
    ['[198,202]'],
    'one call, and the child goes with its parent',
  );
  for (const id of [198, 199, 202]) assert.equal(fake.byId.has(id), false);
});

test('remove_blocks across pages names each page on the card', async () => {
  const { tool, fake } = await setup();
  const { c, cards } = ctx('apply');
  await tool('remove_blocks').run({ uuids: [OTHER_PAGE, LINK] }, c);
  assert.equal(cards[0]?.target, 'on 2 pages');
  const text = (cards[0]?.body as { text: string }).text;
  assert.match(text, /AI Test 2:\n- Buy apples/);
  assert.match(text, /AI Test:\n- See \[\[AI Test 2\]\]/);
  assert.equal(fake.byId.has(207) || fake.byId.has(202), false);
});

test('remove_blocks: one hidden or unknown block refuses the whole list, in the same words', async () => {
  const { tool, fake } = await setup();
  const { c, cards } = ctx('apply');
  const hidden = '00000000-0000-4000-8000-000000000213';
  const unknown = '00000000-0000-4000-8000-000000009999';
  const words = async (uuid: string): Promise<string> => {
    const err = await tool('remove_blocks')
      .run({ uuids: [LINK, uuid] }, c)
      .catch((e: Error) => e);
    return (err as Error).message.replace(uuid, 'ID');
  };
  assert.equal(await words(hidden), 'No block with id ID.');
  assert.equal(await words(unknown), 'No block with id ID.');
  assert.equal(cards.length, 0);
  assert.equal(fake.writes.length, 0);
  // A page isn't a block, even with a good uuid.
  await assert.rejects(
    tool('remove_blocks').run({ uuids: ['6aea4e44-d2e5-4bab-ac9c-1ff146d6b347'] }, c),
    /No block with id/,
  );
});

test('remove_blocks: a block gone since the card means nothing is deleted, though the CLI would say it was', async () => {
  const { tool, fake } = await setup();
  const { c, outcomes } = ctx('apply');
  const approve = c.approve as NonNullable<ToolContext['approve']>;
  c.approve = async (req) => {
    fake.byId.delete(202);
    return approve(req);
  };
  const out = await tool('remove_blocks').run({ uuids: [APPLES, LINK] }, c);
  assert.match(out.text, /1 of these blocks are already gone, so nothing was deleted/);
  assert.match(outcomes[0] as string, /^failed:/);
  assert.equal(fake.writes.length, 0);
  assert.equal(fake.byId.has(198), true);
});

test('remove_blocks needs a list of 1 to 100', async () => {
  const { tool } = await setup();
  const { c } = ctx('apply');
  await assert.rejects(tool('remove_blocks').run({ uuids: [] }, c), /list of 1 to 100/);
  await assert.rejects(tool('remove_blocks').run({ uuid: APPLES }, c), /list of 1 to 100/);
  await assert.rejects(
    tool('remove_blocks').run({ uuids: Array.from({ length: 101 }, () => APPLES) }, c),
    /list of 1 to 100/,
  );
});

test('remove_pages deletes visible pages in one reviewed batch and leaves the recycle-bin choice to Logseq', async () => {
  const { fake, tool } = await setup();
  const { c, cards } = ctx('apply');
  const out = await tool('remove_pages').run({ pages: ['AI Test 2', 'Nov 3rd, 2026'] }, c);
  assert.equal(cards[0]?.title, 'Delete 2 pages');
  assert.equal(cards[0]?.target, '2 pages');
  assert.deepEqual((cards[0]?.body as { text: string }).text.split('\n'), [
    '- AI Test 2',
    '  - Buy apples',
    '- Nov 3rd, 2026',
    '  - Journal apples entry',
  ]);
  assert.match(out.text, /^Applied: deleted 2 pages/);
  assert.deepEqual(
    fake.writes.map((w) => [w.command.join(' '), w.options?.id]),
    [
      ['remove page', '197'],
      ['remove page', '210'],
    ],
  );
  assert.equal(
    fake.calls.some((call) => call.command.join(' ') === 'remove page' && call.options?.force !== undefined),
    false,
    "the page is recoverable in Logseq's recycle bin",
  );
  for (const id of [197, 207, 210, 211]) assert.equal(fake.byId.has(id), false);
});

test('remove_pages preserves the read boundary and warns before deleting unseen descendants', async () => {
  const hidden = await setup({ deny: ['page:AI Test 2'] });
  await assert.rejects(
    hidden.tool('remove_pages').run({ pages: ['AI Test 2'] }, ctx('apply').c),
    /No page named "AI Test 2"/,
  );
  assert.equal(hidden.fake.writes.length, 0);

  const visible = await setup();
  const { c, cards } = ctx('reject');
  await visible.tool('remove_pages').run({ pages: ['AI Test'] }, c);
  assert.ok(cards[0]?.warnings.some((warning) => warning.includes("block(s) that this AI can't see")));
  await assert.rejects(
    visible.tool('remove_pages').run({ pages: ['private'] }, ctx('apply').c),
    /No page named "private"/,
    'a tag is not a deletable page',
  );

  const untagged = await setup({ aiTag: false });
  await untagged.tool('remove_pages').run({ pages: ['AI Test 2'] }, ctx('reject').c);
  assert.equal(
    untagged.fake.calls.some((call) => call.command.join(' ') === 'upsert tag'),
    false,
    'deleting does not make an unrelated #ai tag',
  );
});

test('create_page refuses existing and denied names the same way; create_task tags the task', async () => {
  const { tool, fake } = await setup({ deny: ['namespace:Private/'] });
  const exists = tool('create_page').run({ title: 'AI Test' }, ctx('apply').c);
  const denied = tool('create_page').run({ title: 'Private/Diary' }, ctx('apply').c);
  await assert.rejects(exists, /can't be created \(it may already exist\)/);
  await assert.rejects(denied, /can't be created \(it may already exist\)/);
  assert.match(
    (await tool('create_page').run({ title: 'Fresh page' }, ctx('apply').c)).text,
    /^Applied: created page "Fresh page"/,
  );
  const task = await tool('create_task').run({ content: 'Buy pears', page: 'AI Test', status: 'todo' }, ctx('apply').c);
  assert.match(task.text, /^Applied: created task/);
  const t = [...fake.byId.values()].find((e) => e.title === 'Buy pears');
  assert.deepEqual(t?.tags, [300], 'tagged in the second step');
});

test('approvals: timeout and cancel reject; unknown ids are refused', async () => {
  const logs = new Map<string, EventLog>();
  const events = (id: string): EventLog => {
    let l = logs.get(id);
    if (!l) logs.set(id, (l = new EventLog('e')));
    return l;
  };
  const a = new Approvals({ events, timeoutMs: 50, requireUi: false });
  const req: ApprovalRequest = { tool: 'x', title: 't', target: 'g', body: { kind: 'text', text: 'b' }, warnings: [] };
  assert.equal((await a.request('c1', 't1', req)).decision.reason, 'timeout');
  const p = a.request('c2', 't2', req);
  assert.equal(a.pending('c2').length, 1);
  a.rejectAll('c2', 'cancelled');
  assert.equal((await p).decision.reason, 'cancelled');
  assert.equal(a.decide('00000000-0000-4000-8000-000000000000', 'apply'), false);
  assert.equal(events('c2').since(0).events[0]?.type, 'approval.request');
});

test('approvals fail fast when no card-capable panel is attached; auto requests never wait', async () => {
  const logs = new Map<string, EventLog>();
  const events = (id: string): EventLog => {
    let l = logs.get(id);
    if (!l) logs.set(id, (l = new EventLog('e')));
    return l;
  };
  const a = new Approvals({ events, timeoutMs: 60_000 });
  const req: ApprovalRequest = { tool: 'x', title: 't', target: 'g', body: { kind: 'text', text: 'b' }, warnings: [] };
  const t0 = Date.now();
  assert.equal((await a.request('c', 't', req)).decision.reason, 'no-panel');
  assert.ok(Date.now() - t0 < 1000);
  assert.match(
    String(events('c').since(0).events.filter(isEventType('notice')).at(-1)?.data.message),
    /no Logseq AI panel/,
  );
  assert.equal((await a.request('c', 't', { ...req, auto: true })).decision.reason, 'auto');
  const detach = a.uiAttach('c');
  const pending = a.request('c', 't', req);
  assert.equal(a.pending('c').length, 1);
  a.decide(a.pending('c')[0]?.id as string, 'apply');
  assert.equal((await pending).decision.decision, 'apply');
  detach();
  assert.equal(a.hasUi('c'), false);
  a.uiSeen('c');
  assert.equal(a.hasUi('c'), true, 'a recent long-poll counts');
});

test('autoApply "additions": plain additions skip the card, anything with a warning or an edit does not', async () => {
  const fake = new FakeLogseq();
  const reader = new GraphReader({ run: fake.run, graph: 'AI Sandbox' });
  const policy = new Policy({ deny: [], allow: [] });
  const runDir = await mkdtemp(join(tmpdir(), 'lsai-wa-'));
  const tools = writeTools({
    run: fake.run,
    reader,
    policy,
    ensureGraph: async () => {},
    graph: 'AI Sandbox',
    writeGraphs: ['AI Sandbox'],
    runDir,
    autoApply: 'additions',
  });
  const tool = (n: string): ToolDef => tools.find((t) => t.name === n) as ToolDef;
  const seen: { auto: boolean; title: string }[] = [];
  // Like the real Approvals: auto → apply; otherwise the user rejects here.
  const c: ToolContext = {
    locality: 'cloud',
    chatId: 'c',
    turnId: 't',
    approve: async (req) => {
      seen.push({ auto: req.auto === true, title: req.title });
      return {
        view: { ...req, id: 'x', chatId: 'c', turnId: 't', createdAt: 0 },
        decision: req.auto ? { decision: 'apply', reason: 'auto' } : { decision: 'reject', reason: 'user' },
      };
    },
  };
  assert.match((await tool('insert_blocks').run({ page: 'AI Test', markdown: '- a plain note' }, c)).text, /^Applied/);
  assert.match((await tool('create_task').run({ content: 'Buy pears', page: 'AI Test' }, c)).text, /^Applied/);
  assert.match(
    (await tool('insert_blocks').run({ page: 'AI Test', markdown: '- see https://example.com' }, c)).text,
    /rejected/,
    'a web link → manual card',
  );
  assert.match(
    (await tool('insert_blocks').run({ page: 'AI Test', markdown: '- about [[Brand New]]' }, c)).text,
    /rejected/,
    'a new page → manual card',
  );
  assert.match(
    (
      await tool('update_blocks').run(
        { edits: [{ uuid: 'a558ac4e-ae05-43f3-af22-f167c5f56975', content: 'Apples are green' }] },
        c,
      )
    ).text,
    /rejected/,
    'edits always need Apply',
  );
  assert.match(
    (await tool('remove_blocks').run({ uuids: ['54f76cdd-307a-436e-9716-f129841c97e6'] }, c)).text,
    /rejected/,
    'deletes always need Apply',
  );
  assert.deepEqual(
    seen.map((x) => x.auto),
    [true, true, false, false, false, false],
  );
  assert.equal(fake.writes.length, 3, 'insert + task + its tag');
});

test('end to end: claude proposes a write, the panel approves it over HTTP', async () => {
  const paths = dataPaths(await mkdtemp(join(tmpdir(), 'lsai-we-')));
  await ensureDataDirs(paths);
  const tokens = await loadOrCreateTokens(paths.tokens);
  const FAKE_CLAUDE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
  const config = mergeConfig(defaultConfig(), {
    graph: 'AI Sandbox',
    writeGraphs: ['AI Sandbox'],
    claudeBin: FAKE_CLAUDE,
    logseqBin: FAKE_CLAUDE,
  });
  const fake = new FakeLogseq();
  const reader = new GraphReader({ run: fake.run, graph: 'AI Sandbox' });
  const policy = new Policy({ deny: [], allow: [] });
  const guard = new GraphGuard({ graph: 'AI Sandbox', serverList: fake.serverList });
  const ensureGraph = (): Promise<void> => guard.ensureGraphOpen();
  const graph: Graph = {
    cli: new LogseqCli({ bin: FAKE_CLAUDE, writeGraphs: [], timeoutMs: 1000, concurrency: 1 }),
    reader,
    policy,
    guard,
    tools: [
      ...readTools({ reader, policy, ensureGraph }),
      ...writeTools({
        run: fake.run,
        reader,
        policy,
        ensureGraph,
        graph: 'AI Sandbox',
        writeGraphs: ['AI Sandbox'],
        runDir: paths.run,
      }),
    ],
  };
  const rt = await createRuntime({ config, paths, tokens, graph });
  const port = await rt.listen(0);
  try {
    assert.ok(rt.mcp.toolNames().includes('insert_blocks'));
    const chat = await rt.store.create('w');
    const events: BridgeEvent[] = [];
    rt.turns.eventLog(chat.id).subscribe((e) => {
      events.push(e);
      if (e.type === 'approval.request') {
        // The panel's Apply button:
        const body = JSON.stringify({ decision: 'apply' });
        const r = request({
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: `/v1/approvals/${String(e.data.id)}`,
          headers: {
            host: `127.0.0.1:${port}`,
            authorization: `Bearer ${tokens.plugin}`,
            'content-type': 'application/json',
          },
        });
        r.end(body);
      }
    });
    const detach = rt.approvals.uiAttach(chat.id); // as the panel's event stream (caps=approvals) would
    const { done } = await rt.turns.start(chat.id, {
      text: 'FAKE:write',
      providerId: 'claude',
      model: 'sonnet',
      effort: 'auto',
      contextUuids: [],
    });
    await done;
    const text = events
      .filter((e) => e.type === 'text.delta')
      .map((e) => String(e.data.text))
      .join('');
    assert.match(text, /write="Applied: added 2 block\(s\)/);
    const types = events.map((e) => e.type);
    assert.ok(types.includes('tool.waiting'));
    assert.ok(types.indexOf('approval.request') < types.indexOf('approval.resolved'));
    assert.equal(events.find((e) => e.type === 'approval.resolved')?.data.outcome, 'applied');
    assert.equal(fake.writes.length, 1);
    assert.equal(rt.approvals.pending(chat.id).length, 0);
    detach();
  } finally {
    await shutdown(rt.server);
  }
});

test('autoApply "own": edits and deletes of blocks the AI added in this chat skip the card; yours do not', async () => {
  const fake = new FakeLogseq();
  const reader = new GraphReader({ run: fake.run, graph: 'AI Sandbox' });
  const policy = new Policy({ deny: [], allow: [] });
  const runDir = await mkdtemp(join(tmpdir(), 'lsai-wo-'));
  const owned = new Map<string, Set<string>>();
  const own = {
    list: async (chat: string) => owned.get(chat) ?? new Set<string>(),
    add: async (chat: string, uuids: string[]) => {
      const set = owned.get(chat) ?? new Set<string>();
      for (const u of uuids) set.add(u.toLowerCase());
      owned.set(chat, set);
    },
  };
  const tools = writeTools({
    run: fake.run,
    reader,
    policy,
    ensureGraph: async () => {},
    graph: 'AI Sandbox',
    writeGraphs: ['AI Sandbox'],
    runDir,
    autoApply: 'own',
    own,
  });
  const tool = (n: string): ToolDef => tools.find((t) => t.name === n) as ToolDef;
  const autos: boolean[] = [];
  const mk = (chatId: string): ToolContext => ({
    locality: 'cloud',
    chatId,
    turnId: 't',
    approve: async (req) => {
      autos.push(req.auto === true);
      return {
        view: { ...req, id: 'x', chatId, turnId: 't', createdAt: 0 },
        decision: req.auto ? { decision: 'apply', reason: 'auto' } : { decision: 'reject', reason: 'user' },
      };
    },
  });
  const c = mk('chat-1');
  const added = await tool('insert_blocks').run(
    { page: 'AI Test', markdown: '- Poem title\n  - line one\n  - line two' },
    c,
  );
  const ids = [...added.text.matchAll(/\[id:([0-9a-f-]{36})\]/g)].map((m) => m[1] as string);
  assert.equal(ids.length, 3);
  // Translate the AI's own lines in one call: auto.
  const edited = await tool('update_blocks').run(
    { edits: ids.slice(1).map((uuid, i) => ({ uuid, content: `translated ${i}` })) },
    c,
  );
  assert.match(edited.text, /^Applied: edited 2 block/);
  // Mixed with one of your blocks: card.
  assert.match(
    (
      await tool('update_blocks').run(
        {
          edits: [
            { uuid: ids[1] as string, content: 'x' },
            { uuid: 'a558ac4e-ae05-43f3-af22-f167c5f56975', content: 'y' },
          ],
        },
        c,
      )
    ).text,
    /rejected/,
  );
  // Another chat doesn't own them: card.
  assert.match(
    (await tool('update_blocks').run({ edits: [{ uuid: ids[1] as string, content: 'z' }] }, mk('chat-2'))).text,
    /rejected/,
  );
  // Delete the AI's whole poem (all own): auto.
  assert.match((await tool('remove_blocks').run({ uuids: [ids[0] as string] }, c)).text, /^Applied: deleted 3 block/);
  // Deleting a block of yours: card.
  assert.match(
    (await tool('remove_blocks').run({ uuids: ['54f76cdd-307a-436e-9716-f129841c97e6'] }, c)).text,
    /rejected/,
  );
  assert.deepEqual(autos, [true, true, false, false, true, false]);
});

test('"Apply all": the rest of this answer is applied without asking; another answer still asks', async () => {
  const logs = new Map<string, EventLog>();
  const events = (id: string): EventLog => {
    let l = logs.get(id);
    if (!l) logs.set(id, (l = new EventLog('e')));
    return l;
  };
  const a = new Approvals({ events, requireUi: false });
  const req: ApprovalRequest = {
    tool: 'update_blocks',
    title: 't',
    target: 'g',
    body: { kind: 'text', text: 'b' },
    warnings: ['a warning'],
  };
  const first = a.request('c', 'turn-1', req);
  a.decide(a.pending('c')[0]?.id as string, 'apply-all');
  assert.equal((await first).decision.decision, 'apply');
  const second = await a.request('c', 'turn-1', req);
  assert.equal(second.decision.reason, 'auto', 'same answer: no card wait');
  assert.equal(second.view.auto, true);
  const other = a.request('c', 'turn-2', req);
  assert.equal(a.pending('c').length, 1, 'a new answer asks again');
  a.rejectAll('c', 'cancelled');
  assert.equal((await other).decision.reason, 'cancelled');
  assert.equal(a.isTrusted('turn-1'), false, 'turn end forgets "Apply all"');
});

test('auto edits wait a grace period and can be aborted in it', async () => {
  const events = (() => {
    const l = new EventLog('e');
    return () => l;
  })();
  const a = new Approvals({ events, requireUi: false });
  const req: ApprovalRequest = {
    tool: 'remove_blocks',
    title: 't',
    target: 'g',
    body: { kind: 'text', text: 'b' },
    warnings: [],
    auto: true,
    graceMs: 300,
  };
  const p = a.request('c', 't', req);
  const id = events()
    .since(0)
    .events.find((e) => e.type === 'approval.request')?.data.id as string;
  assert.equal(a.decide(id, 'abort'), true);
  assert.equal((await p).decision.reason, 'aborted');
  const t0 = Date.now();
  const q = await a.request('c', 't', { ...req, graceMs: 60 });
  assert.ok(Date.now() - t0 >= 50, 'waited the grace period');
  assert.equal(q.decision.decision, 'apply');
  assert.ok(q.decision.signal, 'apply comes with an abort signal for the running phase');
});

test('Abort during a batch stops the remaining edits and tells the model how many went in', async () => {
  const { fake, tool } = await setup();
  const ac = new AbortController();
  const progress: string[] = [];
  const c: ToolContext = {
    locality: 'local',
    chatId: 'c',
    turnId: 't',
    approve: async (req) => ({
      view: { ...req, id: 'x', chatId: 'c', turnId: 't', createdAt: 0 },
      decision: { decision: 'apply', reason: 'user', signal: ac.signal },
    }),
    progress: (_v, done, total) => {
      progress.push(`${done}/${total}`);
      if (done === 1) ac.abort(); // the user clicks Abort after the first edit
    },
    resolved: (_v, outcome, detail) => progress.push(`${outcome}:${detail}`),
  };
  const out = await tool('update_blocks').run(
    {
      edits: [
        { uuid: 'a558ac4e-ae05-43f3-af22-f167c5f56975', content: 'one' },
        { uuid: '54f76cdd-307a-436e-9716-f129841c97e6', content: 'two' },
        { uuid: '05c4b96b-5012-4826-a902-693efb290e0d', content: 'three' },
      ],
    },
    c,
  );
  assert.match(out.text, /aborted this change: 1 of 3 edits had been applied/);
  assert.equal(fake.writes.length, 1);
  assert.deepEqual(progress, ['1/3', 'aborted:1 of 3 applied']);
});

test('tags: visible in reads; removable with update_blocks; #ai only on the top block', async () => {
  const { fake, tool } = await setup();
  const a558 = [...fake.byId.values()].find((e) => e.uuid === 'a558ac4e-ae05-43f3-af22-f167c5f56975');
  const c54f = [...fake.byId.values()].find((e) => e.uuid === '54f76cdd-307a-436e-9716-f129841c97e6');
  assert.ok(a558 && c54f);
  a558.tags = [301]; // "Apples are red" carries #AI-GENERATED from an older version
  c54f.tags = [301];
  const reader = new GraphReader({ run: fake.run, graph: 'AI Sandbox' });
  const read = readTools({ reader, policy: new Policy({ deny: [], allow: [] }), ensureGraph: async () => {} }).find(
    (t) => t.name === 'get_page',
  ) as ToolDef;
  const page = await read.run({ title: 'AI Test' }, { locality: 'cloud' });
  assert.match(
    page.text,
    /- Apples are red #AI-GENERATED$/m,
    'models can see tags without an internal id on every block',
  );
  const pageWithIds = await read.run({ title: 'AI Test', include_ids: true }, { locality: 'cloud' });
  assert.match(
    pageWithIds.text,
    /- Apples are red #AI-GENERATED {2}\[id:/,
    'a model can request handles before an exact edit',
  );

  // Remove the old tag from both lines in one change.
  const { c, cards } = ctx('apply');
  const out = await tool('update_blocks').run(
    { edits: [a558.uuid, c54f.uuid].map((uuid) => ({ uuid, remove_tags: ['#AI-GENERATED'] })) },
    c,
  );
  assert.equal(cards[0]?.title, 'Change tags on 2 blocks');
  assert.deepEqual((cards[0]?.body as { items: unknown[] }).items[0], {
    before: 'Apples are red #AI-GENERATED',
    after: 'Apples are red',
  });
  assert.match(out.text, /^Applied/);
  assert.deepEqual([a558.tags, c54f.tags], [[], []]);
  const tagOnly = fake.writes.at(-1);
  assert.equal(tagOnly?.options?.content, undefined, 'a tag-only edit leaves the text alone');
  assert.equal(tagOnly?.options?.['remove-tags'], '["AI-GENERATED"]');

  // Only the top block gets #ai: a text edit under an #ai-tagged parent adds no tag.
  a558.tags = [300];
  await tool('update_blocks').run({ edits: [{ uuid: c54f.uuid, content: 'A child, translated' }] }, ctx('apply').c);
  assert.equal(fake.writes.at(-1)?.options?.['update-tags'], undefined);
  // A text edit of your own top-level block marks it.
  await tool('update_blocks').run(
    { edits: [{ uuid: '05c4b96b-5012-4826-a902-693efb290e0d', content: 'See [[AI Test 2]] again' }] },
    ctx('apply').c,
  );
  assert.equal(fake.writes.at(-1)?.options?.['update-tags'], '["ai"]');
  // New children of an #ai block aren't tagged either.
  await tool('insert_blocks').run({ parent_uuid: a558.uuid, markdown: '- more' }, ctx('apply').c);
  assert.equal(fake.writes.at(-1)?.options?.['update-tags'], undefined);
  // Unknown tags can't be added.
  await assert.rejects(
    tool('update_blocks').run({ edits: [{ uuid: a558.uuid, add_tags: ['nope'] }] }, ctx('apply').c),
    /doesn't exist/,
  );
  await assert.rejects(tool('update_blocks').run({ edits: [{ uuid: a558.uuid }] }, ctx('apply').c), /changes nothing/);
});

test('move_blocks checks descendants and applies only the reviewed destination', async () => {
  const { fake, tool } = await setup();
  const { c, cards } = ctx('apply');
  const out = await tool('move_blocks').run(
    { moves: [{ uuid: APPLES, page: 'AI Test 2', position: 'last-child' }] },
    c,
  );
  assert.match(out.text, /^Applied: moved 1 block/);
  assert.equal(cards[0]?.alwaysAsk, true);
  assert.equal((cards[0]?.body as { after: string }).after.includes('AI Test 2'), true);
  assert.equal([...fake.byId.values()].find((entity) => entity.uuid === APPLES)?.page, 197);
  assert.equal(
    [...fake.byId.values()].find((entity) => entity.uuid === APPLES_CHILD)?.page,
    197,
    'the child moves with its parent',
  );
  const protectedMove = await setup();
  await assert.rejects(
    protectedMove
      .tool('move_blocks')
      .run({ moves: [{ uuid: '00000000-0000-4000-8000-000000000204', page: 'AI Test 2' }] }, ctx('reject', 'local').c),
    /loosen the privacy scope/,
  );
});

test('many pages change in one card, each checked on its own', async () => {
  const { fake, tool } = await setup();
  const { c, cards } = ctx('apply');
  const out = await tool('update_page').run(
    {
      pages: [
        { page: 'AI Test 2', add_tags: ['private'] },
        { page: 'Alpha', add_tags: ['private'] },
      ],
    },
    c,
  );
  assert.match(out.text, /^Applied: updated 2 pages/);
  assert.equal(cards.length, 1, 'one card for the whole set');
  assert.equal(cards[0]?.title, 'Change tags or properties on 2 pages');
  assert.equal((cards[0]?.body as { kind: string; items: unknown[] }).items.length, 2);
  for (const id of [197, 235]) {
    assert.ok([...fake.byId.values()].find((entity) => entity.id === id)?.tags?.includes(195));
  }

  const again = await setup();
  await assert.rejects(
    again.tool('update_page').run(
      {
        pages: [
          { page: 'Alpha', add_tags: ['private'] },
          { page: 'alpha', add_tags: ['private'] },
        ],
      },
      ctx('apply').c,
    ),
    /updated twice/,
  );
  await assert.rejects(
    again.tool('update_page').run({ page: 'Alpha', pages: [{ page: 'Alpha', add_tags: ['private'] }] }, ctx('apply').c),
    /not both/,
  );
  // One entry the rules refuse stops the whole card before anything is asked or written.
  const refused = ctx('apply');
  await assert.rejects(
    again.tool('update_page').run(
      {
        pages: [
          { page: 'Alpha', add_tags: ['private'] },
          { page: 'AI Test 2', remove_tags: ['private'] },
        ],
      },
      refused.c,
    ),
    /only be added/,
  );
  assert.equal(refused.cards.length, 0);
  assert.equal(
    (tool('update_blocks').inputSchema as { properties: { edits: { maxItems: number } } }).properties.edits.maxItems,
    200,
    'large tag runs fit one card',
  );
});

test('page metadata only tightens privacy tags and ai-access', async () => {
  const { fake, tool } = await setup();
  const out = await tool('update_page').run({ page: 'AI Test 2', add_tags: ['private'] }, ctx('apply').c);
  assert.match(out.text, /^Applied: updated page/);
  assert.ok([...fake.byId.values()].find((entity) => entity.id === 197)?.tags?.includes(195));
  await assert.rejects(
    tool('update_page').run({ page: 'AI Test 2', remove_tags: ['private'] }, ctx('reject', 'local').c),
    /only be added/,
  );
  const local = await setup();
  await local
    .tool('update_blocks')
    .run({ edits: [{ uuid: APPLES, set_properties: { 'ai-access': 'local-only' } }] }, ctx('apply').c);
  const apples = [...local.fake.byId.values()].find((entity) => entity.uuid === APPLES);
  assert.ok(apples?.props?.[AI_ACCESS], 'a new restrictive mark is allowed');
  await assert.rejects(
    local
      .tool('update_blocks')
      .run({ edits: [{ uuid: APPLES, remove_properties: ['ai-access'] }] }, ctx('reject', 'local').c),
    /only the user can remove/,
  );
});

test('rename_page uses the panel editor action after a mandatory before/after card', async () => {
  const fake = new FakeLogseq();
  const reader = new GraphReader({ run: fake.run, graph: 'AI Sandbox' });
  const actions = new EditorActions({ timeoutMs: 100 });
  const tools = writeTools({
    run: fake.run,
    reader,
    policy: new Policy({ deny: [], allow: [] }),
    ensureGraph: async () => {},
    graph: 'AI Sandbox',
    writeGraphs: ['AI Sandbox'],
    runDir: await mkdtemp(join(tmpdir(), 'lsai-rename-')),
    editorActions: actions,
  });
  const rename = tools.find((candidate) => candidate.name === 'rename_page') as ToolDef;
  const { c, cards } = ctx('apply');
  c.emit = (type, data) => {
    const body = eventBody(type, data);
    assert.equal(body.type, 'editor.rename_page');
    if (body.type !== 'editor.rename_page') return;
    assert.equal(body.data.pageUuid, '00000000-0000-4000-8000-000000000197');
    const page = fake.byId.get(197) as { title: string; name?: string };
    page.title = body.data.newTitle;
    page.name = page.title.toLowerCase();
    actions.complete(body.data.id, true);
  };
  const out = await rename.run({ page: 'AI Test 2', new_title: 'Planning' }, c);
  assert.match(out.text, /renamed "AI Test 2" to "Planning"/);
  assert.equal(cards[0]?.alwaysAsk, true);
  assert.deepEqual(cards[0]?.body, { kind: 'diff', before: 'AI Test 2', after: 'Planning' });
  await assert.rejects(rename.run({ page: 'AI Test', new_title: 'Planning' }, c), /already exists/);
  // #private is matched by its title on every tagged block. This reader does not offer tag pages as
  // pages at all; inspectRename also refuses a privacy tag in case a reader ever does.
  await assert.rejects(rename.run({ page: 'private', new_title: 'personal' }, c), /No page named|privacy tag/);
  assert.equal(rename.apps, undefined, 'without the Connected apps channel, apps are not offered renames');
});

test('a connected app renames through the Connected apps channel, never a chat stream', async () => {
  const fake = new FakeLogseq();
  const reader = new GraphReader({ run: fake.run, graph: 'AI Sandbox' });
  const appEvents: BridgeEventBody[] = [];
  const actions = new EditorActions({
    timeoutMs: 100,
    graph: () => 'AI Sandbox',
    appEvents: (type, data) => {
      const body = eventBody(type, data);
      appEvents.push(body);
      if (body.type !== 'editor.rename_page') return;
      const page = fake.byId.get(197) as { title: string; name?: string };
      page.title = body.data.newTitle;
      page.name = page.title.toLowerCase();
      actions.complete(body.data.id, true);
    },
  });
  const tools = writeTools({
    run: fake.run,
    reader,
    policy: new Policy({ deny: [], allow: [] }),
    ensureGraph: async () => {},
    graph: 'AI Sandbox',
    writeGraphs: ['AI Sandbox'],
    runDir: await mkdtemp(join(tmpdir(), 'lsai-rename-app-')),
    editorActions: actions,
  });
  const rename = tools.find((candidate) => candidate.name === 'rename_page') as ToolDef;
  assert.equal(rename.apps, true);
  const { c, cards } = ctx('apply');
  c.client = 'claude-desktop';
  c.emit = () => assert.fail('an app call never uses a chat stream');
  const out = await rename.run({ page: 'AI Test 2', new_title: 'Planning' }, c);
  assert.match(out.text, /renamed "AI Test 2" to "Planning"/);
  assert.equal(cards[0]?.alwaysAsk, true, 'the card still shows in the panel');
  assert.equal(appEvents[0]?.type, 'editor.rename_page');
  assert.equal(appEvents[0]?.data.graph, 'AI Sandbox', 'a Logseq window showing another graph can ignore it');
});

test("values of plugin properties and of Logseq's visible settings can be set; publishing stays off", async () => {
  const { canSet } = await import('../src/tools/graph-properties.ts');
  const info = (ident: string, type: string, builtIn = false) => ({
    id: 1,
    ident,
    title: ident.split('/')[1] ?? ident,
    type,
    many: false,
    builtIn,
    choices: [],
  });
  assert.equal(canSet(info('plugin.property.rw1zys138/deck', 'default')), true, "another plugin's property");
  assert.equal(canSet(info('plugin.property.rw1zys138/suspend-anki-card', 'checkbox')), true);
  assert.equal(canSet(info('logseq.property/assignee', 'node', true)), true);
  assert.equal(canSet(info('logseq.property/exclude-from-graph-view', 'checkbox', true)), true);
  assert.equal(
    canSet(info('logseq.property/publishing-public?', 'checkbox', true)),
    false,
    'publishing would put the page on the web',
  );
  assert.equal(canSet(info('logseq.property.publish/published-url', 'url', true)), false);
  assert.equal(canSet(info('logseq.property/page-tags', 'page', true)), false, 'a value type the writer cannot make');
});

test('tag and property schema tools are reviewed before their allowlisted CLI calls', async () => {
  const { fake, tool } = await setup();
  await tool('create_tag').run({ name: 'Project', schema_properties: ['rating'] }, ctx('apply').c);
  const tagCall = fake.calls.find(
    (call) => call.command.join(' ') === 'upsert tag' && call.options?.name === 'Project',
  );
  assert.equal(tagCall?.options?.['add-properties'], '["rating"]');
  await tool('create_property').run({ name: 'estimate', type: 'number', cardinality: 'one' }, ctx('apply').c);
  const propertyCall = fake.calls.find(
    (call) => call.command.join(' ') === 'upsert property' && call.options?.name === 'estimate',
  );
  assert.deepEqual(propertyCall?.options, { name: 'estimate', type: 'number', cardinality: 'one' });
  await assert.rejects(
    tool('create_property').run({ name: 'ai-access', type: 'default', cardinality: 'one' }, ctx('reject').c),
    /privacy properties/,
  );
});

test('per-chat approval categories stay independent and rejection never commits a preview', async () => {
  const { tool, fake } = await setup();
  const cases = [
    ['insert_blocks', { page: 'AI Test', markdown: '- Plain text' }, 'writes'],
    ['create_task', { page: 'AI Test', content: 'Buy pears' }, 'writes'],
    ['create_page', { title: 'Fresh page' }, 'writes'],
    ['update_blocks', { edits: [{ uuid: APPLES_CHILD, content: 'Changed' }] }, 'edits'],
    ['remove_blocks', { uuids: [APPLES_CHILD] }, 'deletes'],
    ['remove_pages', { pages: ['AI Test 2'] }, 'deletes'],
    ['insert_blocks', { page: 'AI Test', markdown: '- https://example.com' }, null],
    ['move_blocks', { moves: [{ uuid: APPLES, page: 'AI Test 2', position: 'last-child' }] }, null],
    ['update_page', { page: 'AI Test 2', add_tags: ['private'] }, null],
    ['create_tag', { name: 'Project' }, null],
    ['create_property', { name: 'estimate', type: 'number', cardinality: 'one' }, null],
  ] as const;
  for (const [name, args, category] of cases) {
    for (const enabled of [true, false]) {
      const { c, cards } = ctx('reject');
      c.auto = {
        writes: category === 'writes' ? enabled : !enabled,
        edits: category === 'edits' ? enabled : !enabled,
        deletes: category === 'deletes' ? enabled : !enabled,
      };
      await tool(name).run(args, c);
      assert.equal(cards.length, 1, name);
      assert.equal(cards[0]?.auto === true, enabled && category !== null, name);
      assert.equal(fake.writes.length, 0, name);
    }
  }
});

test('automatic approval cannot expose hidden targets or submit their cards', async () => {
  const { tool, fake } = await setup();
  const { c, cards } = ctx('apply');
  c.auto = { writes: true, edits: true, deletes: true };
  const hidden = 'ef13d15c-eb66-4eb1-ab54-edbae48baa8e';
  await assert.rejects(tool('insert_blocks').run({ parent_uuid: hidden, markdown: '- x' }, c), /No block with id/);
  await assert.rejects(tool('update_blocks').run({ edits: [{ uuid: hidden, content: 'x' }] }, c), /No block with id/);
  await assert.rejects(tool('remove_blocks').run({ uuids: [APPLES, hidden] }, c), /No block with id/);
  assert.equal(cards.length, 0);
  assert.equal(fake.writes.length, 0);
});

test('automatic tagging can be switched off and back on without restarting the graph', async () => {
  let enabled = false;
  const { fake, tool } = await setup({ aiTag: false, aiTagEnabled: async () => enabled });
  const { c } = ctx('apply');
  await tool('create_page').run({ title: 'Untagged page' }, c);
  await tool('insert_blocks').run({ page: 'AI Test', markdown: '- untagged' }, c);
  await tool('update_blocks').run({ edits: [{ uuid: '05c4b96b-5012-4826-a902-693efb290e0d', content: 'Edited' }] }, c);
  assert.ok(fake.writes.length >= 3);
  assert.ok(fake.writes.every((call) => !call.options?.['update-tags'] && call.command.join(' ') !== 'upsert tag'));
  enabled = true;
  await tool('create_page').run({ title: 'Tagged page' }, c);
  assert.equal(fake.writes.at(-1)?.options?.['update-tags'], '["ai"]');
  enabled = false;
  await tool('create_page').run({ title: 'Another untagged page' }, c);
  assert.equal(fake.writes.at(-1)?.options?.['update-tags'], undefined);
});
