import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PluginEngineSdkInsertWriter } from '../src/engine/sdk-insert-writer/index.ts';
import type {
  PluginEngineSdkAppendPlan,
  SdkBatchBlock,
  SdkInsertOptions,
} from '../src/engine/sdk-insert-writer/index.ts';

const PARENT = '00000000-0000-4000-8000-0000000000a1';
const CREATED = ['00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000c1'];
const CREATED_CHILD = '00000000-0000-4000-8000-0000000000d1';

function writer(options: { result?: unknown; graphError?: Error } = {}) {
  const calls: Array<{ parent: string; batch: readonly SdkBatchBlock[]; options: SdkInsertOptions }> = [];
  let graphChecks = 0;
  const instance = new PluginEngineSdkInsertWriter({
    editor: {
      insertBatchBlock: async (parent, batch, insertOptions) => {
        calls.push({ parent, batch, options: insertOptions });
        return (options.result ?? CREATED.map((uuid) => ({ uuid }))) as { uuid: unknown }[] | null;
      },
    },
    ensureGraph: async () => {
      graphChecks += 1;
      if (options.graphError) throw options.graphError;
    },
  });
  return { instance, calls, graphChecks: () => graphChecks };
}

test('the dormant SDK writer plans a strict outline without touching the graph', () => {
  const { instance, calls, graphChecks } = writer();
  const plan = instance.plan(PARENT.toUpperCase(), '- Parent\n  - Child\n- Sibling');

  assert.equal(plan.targetUuid, PARENT);
  assert.equal(plan.blocks, 3);
  assert.deepEqual(plan.batch, [
    { content: 'Parent', children: [{ content: 'Child', children: [] }] },
    { content: 'Sibling', children: [] },
  ]);
  assert.deepEqual(calls, []);
  assert.equal(graphChecks(), 0);
});

test('the dormant SDK writer rejects malformed proposals before graph access', () => {
  const { instance, calls, graphChecks } = writer();
  assert.throws(() => instance.plan('not-a-uuid', '- One'), /target UUID/);
  assert.throws(() => instance.plan(PARENT, '- Parent\n    - Skipped level'), /skip indentation/);
  assert.throws(() => instance.plan(PARENT, '- Parent\n  key:: value'), /only "- block" outline lines/);
  assert.deepEqual(calls, []);
  assert.equal(graphChecks(), 0);
});

test('the dormant SDK writer guards, appends one validated batch, and returns every confirmed UUID', async () => {
  const { instance, calls, graphChecks } = writer({
    result: [...CREATED.map((uuid) => ({ uuid })), { uuid: CREATED_CHILD }],
  });
  const plan = instance.plan(PARENT, '- Parent\n  - Child\n- Sibling');

  assert.deepEqual(await instance.insert(plan, { anchor: PARENT, options: { sibling: false } }), [
    ...CREATED,
    CREATED_CHILD,
  ]);
  assert.equal(graphChecks(), 1);
  assert.deepEqual(calls, [
    {
      parent: PARENT,
      batch: [
        { content: 'Parent', children: [{ content: 'Child', children: [] }] },
        { content: 'Sibling', children: [] },
      ],
      options: { sibling: false },
    },
  ]);
});

test('the dormant SDK writer fails closed for cancellation, guard failures, and malformed host confirmation', async () => {
  const controller = new AbortController();
  controller.abort();
  const cancelled = writer();
  const child = { anchor: PARENT, options: { sibling: false } } as const;
  await assert.rejects(
    () => cancelled.instance.insert(cancelled.instance.plan(PARENT, '- One'), child, controller.signal),
    { name: 'AbortError' },
  );
  assert.equal(cancelled.graphChecks(), 0);
  assert.deepEqual(cancelled.calls, []);

  const guarded = writer({ graphError: new Error('graph changed') });
  await assert.rejects(() => guarded.instance.insert(guarded.instance.plan(PARENT, '- One'), child), /graph changed/);
  assert.deepEqual(guarded.calls, []);

  const malformed = writer({ result: [{ uuid: 'not-a-uuid' }] });
  await assert.rejects(
    () => malformed.instance.insert(malformed.instance.plan(PARENT, '- One\n- Two'), child),
    /confirm every inserted block/,
  );

  const invalidUuid = writer({ result: [{ uuid: 'not-a-uuid' }] });
  await assert.rejects(
    () => invalidUuid.instance.insert(invalidUuid.instance.plan(PARENT, '- One'), child),
    /invalid inserted block UUID/,
  );

  const forged = writer();
  const unsafePlan: PluginEngineSdkAppendPlan = {
    targetUuid: PARENT,
    markdown: '- One',
    blocks: 1,
    batch: [{ content: 'One' }],
  };
  await assert.rejects(() => forged.instance.insert(unsafePlan, child), /created by this writer/);
  assert.deepEqual(forged.calls, []);
});

test('only the three insert calls verified on Logseq DB reach the editor', async () => {
  const { instance, calls } = writer({ result: [{ uuid: CREATED[0] }] });
  const plan = instance.plan(PARENT, '- One');
  for (const options of [{ sibling: true, before: true }, { sibling: true }, { sibling: false }] as const) {
    await instance.insert(plan, { anchor: PARENT, options });
  }
  assert.deepEqual(
    calls.map((call) => call.options),
    [{ sibling: true, before: true }, { sibling: true }, { sibling: false }],
  );
  for (const options of [
    { sibling: false, before: true },
    { sibling: true, before: false },
    { sibling: true, extra: 1 },
  ]) {
    await assert.rejects(
      () => instance.insert(plan, { anchor: PARENT, options: options as unknown as SdkInsertOptions }),
      /placements verified/,
    );
  }
  await assert.rejects(() => instance.insert(plan, { anchor: 'nope', options: { sibling: true } }), /target UUID/);
  assert.equal(calls.length, 3);
});
