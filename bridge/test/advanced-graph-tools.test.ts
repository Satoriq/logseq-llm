import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advancedGraphTools } from '../src/tools/advanced-graph-tools/index.ts';
import type { ToolContext } from '../src/tools/tool-contracts/index.ts';

test('advanced query/tree tools stay disabled until the per-graph setting turns them on', async () => {
  const tools = advancedGraphTools({
    run: async () => ({
      ok: true,
      exitCode: 0,
      json: { data: { result: [['visible']] } },
      stdout: '',
      stderr: '',
      durationMs: 1,
    }),
    graph: () => 'AI Sandbox',
    ensureGraph: async () => undefined,
    settings: async () => ({ enabled: false, localOnly: false }),
  });
  assert.equal(await tools[0]?.isEnabled?.('cloud'), false);
  await assert.rejects(
    (tools[0] as NonNullable<(typeof tools)[number]>).run({ query: '[:find ?e :where [?e :block/title]]' }, {
      locality: 'cloud',
    } as ToolContext),
    /off/,
  );
});

test('raw output carries the bypass warning and is left to the global banned-words review', async () => {
  const calls: string[] = [];
  const tools = advancedGraphTools({
    run: async (request) => {
      calls.push(request.command.join(' '));
      return {
        ok: true,
        exitCode: 0,
        json: { data: { result: [['public sentence. secret sentence.']] } },
        stdout: '',
        stderr: '',
        durationMs: 1,
      };
    },
    graph: () => 'AI Sandbox',
    ensureGraph: async () => undefined,
    settings: async () => ({ enabled: true, localOnly: false }),
  });
  const output = await (tools[0] as NonNullable<(typeof tools)[number]>).run({ query: '[:find ?e]' }, {
    locality: 'cloud',
  } as ToolContext);
  assert.deepEqual(calls, ['query']);
  assert.match(
    output.text,
    /intentionally bypasses #private, ai-access and the privacy lists \(banned words still apply\)/,
  );
  // The tool itself never decides on words: ToolRunner reviews every read result (banned-words.test.ts).
  assert.match(output.text, /secret sentence/);
});

test('local-only raw graph access is absent for cloud models and enforced on direct calls', async () => {
  let graphChecks = 0;
  const tools = advancedGraphTools({
    run: async () => ({
      ok: true,
      exitCode: 0,
      json: { data: { result: [['local result']] } },
      stdout: '',
      stderr: '',
      durationMs: 1,
    }),
    graph: () => 'AI Sandbox',
    ensureGraph: async () => {
      graphChecks += 1;
    },
    settings: async () => ({ enabled: true, localOnly: true }),
  });
  const query = tools[0] as NonNullable<(typeof tools)[number]>;
  assert.equal(await query.isEnabled?.('cloud'), false);
  assert.equal(await query.isEnabled?.('local'), true);
  await assert.rejects(
    query.run({ query: '[:find ?e]' }, { locality: 'cloud' } as ToolContext),
    /limited to local models/,
  );
  assert.equal(graphChecks, 0, 'a rejected cloud call never reaches graph discovery');
  assert.match((await query.run({ query: '[:find ?e]' }, { locality: 'local' } as ToolContext)).text, /local result/);
  assert.equal(graphChecks, 1);
});
