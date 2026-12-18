import { WebSearchEvents } from '../src/providers/web-search-events.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvalPolicy } from '../src/tools/graph-write-tools/approval-policy.ts';
import { snapshotDelta } from '../src/providers/codex-cli-provider/codex-events.ts';
import { defaultConfig, mergeConfig } from '../src/configuration/bridge-configuration/index.ts';

test('panel choices take precedence over graph settings and route warnings to review', () => {
  const state = {
    mode: 'all',
    panel: { writes: true, edits: false, deletes: true },
    toolName: 'insert_blocks',
    hasWarnings: false,
  } as const;
  assert.equal(approvalPolicy(state), true);
  assert.equal(approvalPolicy({ ...state, hasWarnings: true }), false);
  assert.equal(approvalPolicy({ ...state, toolName: 'update_blocks' }), false);
  assert.equal(approvalPolicy({ ...state, toolName: 'remember' }), false);
  assert.equal(approvalPolicy({ ...state, toolName: 'remove_pages', panel: null, mode: 'own' }), 'check-ownership');
  assert.equal(approvalPolicy({ ...state, panel: null, mode: 'own', hasWarnings: true }), false);
  assert.equal(approvalPolicy({ ...state, panel: null, hasWarnings: true }), true);
});
test('Codex repeated and revised snapshots', () => {
  assert.equal(snapshotDelta('hi', 'hi'), '');
  assert.equal(snapshotDelta('hi', 'hi there'), ' there');
  assert.equal(snapshotDelta('hi', 'hello'), 'hello');
});
test('partial policies retain defaults and unknown fields fail closed', () => {
  const base = defaultConfig();
  assert.deepEqual(mergeConfig(base, { policy: { allow: [] } }).policy, { deny: base.policy.deny, allow: [] });
  assert.throws(() => mergeConfig(base, { policy: { constructor: [] } }), /unknown policy key/);
  assert.throws(() => mergeConfig(base, { constructor: 1 }), /unknown key/);
});

test('web search steps pair once per call even with duplicate and out-of-order events', () => {
  const events: string[] = [];
  const searches = new WebSearchEvents((event) => {
    events.push(event.type);
  });
  const started = () => events.push('first');
  searches.finish('old', true, 'done');
  searches.start('a', 'query', started);
  searches.start('a', 'query', started);
  searches.start('b', 'query');
  searches.finish('b', false, 'failed');
  searches.finish('a', true, 'done');
  searches.finish('a', true, 'done');
  assert.deepEqual(events, ['first', 'tool.start', 'tool.start', 'tool.end', 'tool.end']);
});
