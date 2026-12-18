import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderAttachedContext, renderAttachedContextUpdates } from '../src/chats/context-renderer.ts';
import { GraphReader } from '../src/graph/graph-reader/index.ts';
import { Policy } from '../src/policy/privacy-policy/index.ts';
import { FakeLogseq, sampleEntities } from './fixtures/fake-graph.ts';

const pageUuid = sampleEntities().find((entity) => entity.title === 'AI Test')?.uuid as string;

function dependencies(graph = new FakeLogseq()) {
  return {
    reader: new GraphReader({ run: graph.run, graph: 'AI Sandbox' }),
    policy: new Policy({ deny: [], allow: [] }),
    ensureGraph: async () => undefined,
    propertyMode: 'names' as const,
  };
}

test('metadata-only context sends page facts but no block text', async () => {
  const output = await renderAttachedContext(
    dependencies(),
    [{ uuid: pageUuid, metadata: true, text: false }],
    'cloud',
  );
  assert.match(output.text, /Page "AI Test"/);
  assert.doesNotMatch(output.text, /Apples are red/);
  assert.doesNotMatch(output.text, /This one is secret/);
  assert.deepEqual(output.sentUuids, [pageUuid]);
});

test('full attached context renders a page outline and preserves cloud privacy', async () => {
  const output = await renderAttachedContext(dependencies(), [{ uuid: pageUuid, metadata: true, text: true }], 'cloud');
  assert.match(output.text, /Apples are red/);
  assert.match(output.text, /A child block about apples/);
  assert.doesNotMatch(output.text, /This one is secret/);
  assert.doesNotMatch(output.text, /Local only note/);
});

test('the same explicit context gives a local model its local-only blocks', async () => {
  const output = await renderAttachedContext(
    dependencies(),
    [{ uuid: pageUuid, metadata: false, text: true }],
    'local',
  );
  assert.match(output.text, /This one is secret/);
  assert.match(output.text, /Local only note/);
  assert.doesNotMatch(output.text, /Totally secret note/);
});

test('an attached page is sent once, then only when its rendered view changes', async () => {
  const graph = new FakeLogseq();
  const deps = dependencies(graph);
  const item = { uuid: pageUuid, metadata: true, text: true };
  const first = await renderAttachedContextUpdates(deps, [item], { locality: 'cloud', known: [] });
  assert.match(first.output.text, /Apples are red/);
  assert.equal(first.updates.length, 1);

  const unchanged = await renderAttachedContextUpdates(deps, [item], { locality: 'cloud', known: first.updates });
  assert.equal(unchanged.output.text, '');
  assert.equal(unchanged.unchanged, 1);

  const appleBlock = graph.byId.get(198);
  assert.ok(appleBlock);
  appleBlock.title = 'Apples are green';
  const changed = await renderAttachedContextUpdates(deps, [item], { locality: 'cloud', known: first.updates });
  assert.match(changed.output.text, /Context updates/);
  assert.match(changed.output.text, /Apples are green/);
  assert.doesNotMatch(changed.output.text, /A child block about apples/, 'unchanged child text is not repeated');
  assert.doesNotMatch(changed.output.text, /See \[\[AI Test 2\]\]/, 'unchanged sibling text is not repeated');
  assert.equal(changed.updates.length, 1);
});

test('a removed attached block produces a small update instead of silently leaving stale context', async () => {
  const graph = new FakeLogseq();
  const deps = dependencies(graph);
  const item = { uuid: pageUuid, metadata: true, text: true };
  const first = await renderAttachedContextUpdates(deps, [item], { locality: 'cloud', known: [] });

  graph.byId.delete(202);
  const changed = await renderAttachedContextUpdates(deps, [item], { locality: 'cloud', known: first.updates });
  assert.match(changed.output.text, /Context updates/);
  assert.match(changed.output.text, /previously supplied piece was changed or removed/);
  assert.doesNotMatch(changed.output.text, /Apples are red/, 'unchanged content is still not repeated');
  assert.equal(changed.updates.length, 1);
});

test('a selected page that disappears produces a privacy-safe removal update', async () => {
  const graph = new FakeLogseq();
  const deps = dependencies(graph);
  const item = { uuid: pageUuid, metadata: true, text: true };
  const first = await renderAttachedContextUpdates(deps, [item], { locality: 'cloud', known: [] });

  graph.byId.delete(194);
  const changed = await renderAttachedContextUpdates(deps, [item], { locality: 'cloud', known: first.updates });
  assert.match(changed.output.text, /Context updates/);
  assert.match(changed.output.text, /no longer available/);
  assert.doesNotMatch(changed.output.text, /AI Test/, 'the removal notice does not repeat page text or its title');
  assert.equal(changed.removals.length, 1);
});

import { AttachedContext } from '../src/application/bridge-runtime/attached-context.ts';
import { GraphError } from '../src/graph/graph-reader/index.ts';
import { ContentReview } from '../src/approvals/content-review/index.ts';
import { AuditLog } from '../src/observability/audit-log/index.ts';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('a brief graph interruption retries before reviewing attachments and does not warn on recovery', async () => {
  let reads = 0;
  const context = new AttachedContext({
    graph: {
      ...dependencies(),
      ensureGraph: async () => {
        if (++reads === 1) throw new GraphError('graph-not-open', 'refreshing');
      },
    },
    review: new ContentReview({ words: async () => [] }),
    audit: new AuditLog(join(await mkdtemp(join(tmpdir(), 'lsai-context-')), 'audit.jsonl')),
  });
  const notices: string[] = [];
  const turn = {
    chatId: 'chat',
    turnId: 'turn',
    locality: 'cloud' as const,
    notice: (text: string) => notices.push(text),
  };
  assert.equal(await context.render([], turn), '');
  assert.equal(reads, 0);
  const text = await context.render([{ uuid: pageUuid, metadata: true, text: false }], turn);
  assert.match(text, /AI Test/);
  assert.equal(reads, 2);
  assert.deepEqual(notices, []);
});

import { log } from '../src/observability/bridge-logger/index.ts';

test('context diagnostics separate graph, review and audit failures and omit private error fields', async (t) => {
  const warnings: unknown[] = [];
  t.mock.method(log, 'warn', (_message: string, detail: unknown) => warnings.push(detail));
  const review = new ContentReview({ words: async () => [] });
  const audit = new AuditLog(join(await mkdtemp(join(tmpdir(), 'lsai-context-')), 'audit.jsonl'));
  let stage = 'ensure-graph';
  const graph = {
    ...dependencies(),
    ensureGraph: async () => {
      if (stage === 'ensure-graph') throw new GraphError('PRIVATE', 'PRIVATE');
    },
  };
  const context = new AttachedContext({ graph, review, audit });
  const codes: unknown[] = [];
  const turn = {
    chatId: 'chat',
    turnId: 'turn',
    locality: 'cloud' as const,
    keepsContext: true,
    notice: (_text: string, code?: string) => codes.push(code),
  };
  const render = () => context.render([{ uuid: pageUuid, metadata: true, text: false }], turn);
  assert.equal(await render(), '');
  stage = 'review';
  t.mock.method(
    review,
    'reviewText',
    async () => {
      throw Object.assign(new TypeError('PRIVATE'), { name: 'PRIVATE' });
    },
    { times: 1 },
  );
  assert.equal(await render(), '');
  t.mock.method(
    audit,
    'record',
    async () => {
      throw new Error('PRIVATE');
    },
    { times: 1 },
  );
  assert.equal(await render(), '');
  assert.match(await render(), /AI Test/);
  assert.deepEqual(codes, ['context.graph_read', 'context.processing', 'context.processing']);
  assert.deepEqual(warnings, [
    { code: 'context.graph_read', stage: 'ensure-graph', attempt: 1, exception: 'GraphError', graphCode: 'other' },
    { code: 'context.processing', stage: 'review', attempt: 1, exception: 'TypeError' },
    { code: 'context.processing', stage: 'audit', attempt: 1, exception: 'Error' },
  ]);
});

test('current and sidebar labels stay fresh and repeat the outline only when explicitly selected', async () => {
  const deps = dependencies();
  for (const source of ['main', 'sidebar'] as const) {
    const item = { uuid: pageUuid, metadata: true, text: true, source };
    const first = await renderAttachedContextUpdates(deps, [item], { locality: 'cloud', known: [] });
    const next = await renderAttachedContextUpdates(deps, [item], { locality: 'cloud', known: first.updates });
    assert.match(next.output.text, source === 'main' ? /\[Current\] Page "AI Test"/ : /\[Sidebar\] Page "AI Test"/);
    assert.match(next.output.text, /Apples are red/);
    assert.doesNotMatch(next.output.text, /secret/);
    const metadata = { ...item, text: false };
    const header = await renderAttachedContextUpdates(deps, [metadata], { locality: 'cloud', known: next.updates });
    const again = await renderAttachedContextUpdates(deps, [metadata], { locality: 'cloud', known: header.updates });
    assert.match(again.output.text, source === 'main' ? /\[Current\] Page "AI Test"/ : /\[Sidebar\] Page "AI Test"/);
    assert.doesNotMatch(again.output.text, /Apples are red|secret/);
  }
});
