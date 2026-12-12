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
  const output = await renderAttachedContext(dependencies(), [{ uuid: pageUuid, metadata: true, text: false }], 'cloud');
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
  const output = await renderAttachedContext(dependencies(), [{ uuid: pageUuid, metadata: false, text: true }], 'local');
  assert.match(output.text, /This one is secret/);
  assert.match(output.text, /Local only note/);
  assert.doesNotMatch(output.text, /Totally secret note/);
});

test('an attached page is sent once, then only when its rendered view changes', async () => {
  const graph = new FakeLogseq();
  const deps = dependencies(graph);
  const item = { uuid: pageUuid, metadata: true, text: true };
  const first = await renderAttachedContextUpdates(deps, [item], 'cloud', []);
  assert.match(first.output.text, /Apples are red/);
  assert.equal(first.updates.length, 1);

  const unchanged = await renderAttachedContextUpdates(deps, [item], 'cloud', first.updates);
  assert.equal(unchanged.output.text, '');
  assert.equal(unchanged.unchanged, 1);

  const appleBlock = graph.byId.get(198);
  assert.ok(appleBlock);
  appleBlock.title = 'Apples are green';
  const changed = await renderAttachedContextUpdates(deps, [item], 'cloud', first.updates);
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
  const first = await renderAttachedContextUpdates(deps, [item], 'cloud', []);

  graph.byId.delete(202);
  const changed = await renderAttachedContextUpdates(deps, [item], 'cloud', first.updates);
  assert.match(changed.output.text, /Context updates/);
  assert.match(changed.output.text, /previously supplied piece was changed or removed/);
  assert.doesNotMatch(changed.output.text, /Apples are red/, 'unchanged content is still not repeated');
  assert.equal(changed.updates.length, 1);
});

test('a selected page that disappears produces a privacy-safe removal update', async () => {
  const graph = new FakeLogseq();
  const deps = dependencies(graph);
  const item = { uuid: pageUuid, metadata: true, text: true };
  const first = await renderAttachedContextUpdates(deps, [item], 'cloud', []);

  graph.byId.delete(194);
  const changed = await renderAttachedContextUpdates(deps, [item], 'cloud', first.updates);
  assert.match(changed.output.text, /Context updates/);
  assert.match(changed.output.text, /no longer available/);
  assert.doesNotMatch(changed.output.text, /AI Test/, 'the removal notice does not repeat page text or its title');
  assert.equal(changed.removals.length, 1);
});
