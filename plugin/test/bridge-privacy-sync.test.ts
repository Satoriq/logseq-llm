import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bridgeGraphName, mergeRestrictions, syncBridgePrivacy } from '../src/app/bridge-privacy-sync.ts';
import type { BridgePrivacyState } from '../src/app/bridge-privacy-sync.ts';
import type { PluginPrivacySnapshot } from '../src/engine/privacy-store/index.ts';

const snapshot = (pills: PluginPrivacySnapshot['pills'], bannedWords: string[] = []): PluginPrivacySnapshot => ({
  version: 3,
  graph: 'logseq_db_Work',
  staticRules: { deny: [], allow: [] },
  pills,
  bannedWords,
  updatedAt: 1,
});

function harness(bridgeState: BridgePrivacyState, own: PluginPrivacySnapshot) {
  let stored = own;
  const sent: unknown[] = [];
  const bridge = { settings: async () => bridgeState, syncPrivacy: async (sync: unknown) => void sent.push(sync) };
  const options = {
    bridge,
    graph: 'logseq_db_Work',
    load: async () => stored,
    update: async (
      _graph: string,
      update: (
        current: PluginPrivacySnapshot,
      ) =>
        | Pick<PluginPrivacySnapshot, 'staticRules' | 'pills' | 'bannedWords'>
        | Promise<Pick<PluginPrivacySnapshot, 'staticRules' | 'pills' | 'bannedWords'>>,
    ) => {
      stored = { ...stored, ...(await update(stored)), updatedAt: 2 };
      return stored;
    },
  };
  return { options, sent, stored: () => stored };
}

test("the Bridge uses the CLI graph name, without Logseq's logseq_db_ prefix", () => {
  assert.equal(bridgeGraphName('logseq_db_AI Sandbox'), 'AI Sandbox');
  assert.equal(bridgeGraphName('Notes'), 'Notes');
});

test("only restrictions come over from the Bridge's older list; a rule moves to the stricter list, never back", () => {
  const merged = mergeRestrictions(
    { local: ['#private', 'Salary'], cloud: ['#public', 'Diary'], none: [] },
    { local: ['diary', '#health'], cloud: ['#everything', '#private'], none: ['salary', 'Secrets'] },
  );
  assert.deepEqual(merged, {
    local: ['#private', 'diary', '#health'],
    cloud: ['#public'],
    none: ['salary', 'Secrets'],
  });
  assert.equal(merged.cloud.includes('#everything'), false, 'a Cloud rule would make notes more visible');
});

test("the first sync merges and saves, later syncs just send the panel's lists", async () => {
  const first = harness(
    {
      graph: 'Work',
      bannedWords: ['Acme'],
      privacy: { rules: { local: ['#private', 'Clients'], cloud: ['#all'], none: [] }, syncedGraphs: [] },
    },
    snapshot({ local: ['#private'], cloud: [], none: [] }, ['acme', 'Project X']),
  );
  await syncBridgePrivacy(first.options);
  assert.deepEqual(first.stored().pills, { local: ['#private', 'Clients'], cloud: [], none: [] });
  assert.deepEqual(
    first.stored().bannedWords,
    ['acme', 'Project X'],
    'case-insensitive duplicates are not added twice',
  );
  assert.deepEqual(first.sent, [
    {
      graph: 'Work',
      rules: { local: ['#private', 'Clients'], cloud: [], none: [] },
      bannedWords: ['acme', 'Project X'],
    },
  ]);

  const later = harness(
    {
      graph: 'Work',
      bannedWords: ['Other'],
      privacy: { rules: { local: ['Clients'], cloud: [], none: ['Old'] }, syncedGraphs: ['Work'] },
    },
    snapshot({ local: ['#private'], cloud: [], none: [] }),
  );
  await syncBridgePrivacy(later.options);
  assert.equal(later.stored().updatedAt, 1, "nothing merged once the Bridge has the panel's lists");
  assert.deepEqual(later.sent, [
    { graph: 'Work', rules: { local: ['#private'], cloud: [], none: [] }, bannedWords: [] },
  ]);
});

test("another graph's banned words stay out, and a Bridge that can't take lists stops the send", async () => {
  const other = harness(
    {
      graph: 'Home',
      bannedWords: ['Home words'],
      privacy: { rules: { local: ['#private'], cloud: [], none: [] }, syncedGraphs: [] },
    },
    snapshot({ local: ['#private'], cloud: [], none: [] }),
  );
  await syncBridgePrivacy(other.options);
  assert.deepEqual(other.stored().bannedWords, []);
  const old = harness({ graph: 'Work' }, snapshot({ local: ['#private'], cloud: [], none: [] }));
  await assert.rejects(syncBridgePrivacy(old.options), /too old/);
  assert.deepEqual(old.sent, []);
  const older = harness(
    { graph: 'Work', privacy: { rules: { local: ['Clients'], cloud: [], none: [] } } },
    snapshot({ local: ['#private'], cloud: [], none: [] }),
  );
  await assert.rejects(syncBridgePrivacy(older.options), /too old/);
  assert.equal(older.stored().updatedAt, 1, 'nothing is merged from a Bridge that cannot take the lists back');
});
