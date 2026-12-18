import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bannedWordsFromPluginPrivacySnapshot,
  createPluginPrivacySnapshotStore,
  defaultPluginPrivacySnapshotInput,
  ensurePluginPrivacySnapshotForGraph,
  PluginPrivacySnapshotStore,
  PLUGIN_PRIVACY_SNAPSHOT_LOCK_NAME,
  PLUGIN_PRIVACY_SNAPSHOT_STORAGE_KEY,
  updatePluginPrivacySnapshotForGraph,
} from '../src/engine/privacy-store/index.ts';
import { PLUGIN_ENGINE_STORAGE_SCOPE, ScopedFileStorage } from '../src/engine/storage/index.ts';
import type { PluginPrivacySnapshotInput } from '../src/engine/privacy-store/index.ts';
import type { FileStorageLike, WebLockManagerLike } from '../src/engine/storage/index.ts';
import type { ExclusiveLock } from '../../core/src/contracts/storage-port.ts';
import type { GNode } from '../../core/src/graph/graph-entities.ts';

class FakeFileStorage implements FileStorageLike {
  readonly values = new Map<string, unknown>();

  getItem(key: string): Promise<unknown> {
    return Promise.resolve(this.values.get(key));
  }

  setItem(key: string, value: string): Promise<void> {
    this.values.set(key, value);
    return Promise.resolve();
  }

  removeItem(key: string): Promise<void> {
    this.values.delete(key);
    return Promise.resolve();
  }

  hasItem(key: string): Promise<boolean> {
    return Promise.resolve(this.values.has(key));
  }

  allKeys(): Promise<string[]> {
    return Promise.resolve([...this.values.keys()]);
  }
}

class SerialLock implements ExclusiveLock {
  readonly names: string[] = [];

  async runExclusive<T>(name: string, operation: () => Promise<T>): Promise<T> {
    this.names.push(name);
    return operation();
  }
}

function snapshotInput(overrides: Partial<PluginPrivacySnapshotInput> = {}): PluginPrivacySnapshotInput {
  return {
    graph: 'Demo',
    staticRules: { deny: ['tag:blocked'], allow: [] },
    pills: { local: ['#private'], cloud: ['Project'], none: ['#secret'] },
    bannedWords: ['payroll', '/account\\s+number/'],
    ...overrides,
  };
}

function store(
  raw: FakeFileStorage,
  lock = new SerialLock(),
  now = (): number => 123,
): { privacy: PluginPrivacySnapshotStore; lock: SerialLock } {
  return { privacy: new PluginPrivacySnapshotStore({ storage: new ScopedFileStorage(raw), lock, now }), lock };
}

function node(overrides: Partial<GNode> = {}): GNode {
  return {
    id: 1,
    uuid: null,
    title: 'Visible page',
    name: 'visible page',
    ident: null,
    pageId: null,
    parentId: null,
    order: '0',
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
    ...overrides,
  };
}

test('plugin privacy snapshot is absent until an explicit migration saves one', async () => {
  const raw = new FakeFileStorage();
  const { privacy, lock } = store(raw);

  assert.equal(await privacy.read(), null);
  assert.equal(await privacy.readPolicyForGraph('Demo'), null);
  assert.deepEqual([...raw.values.keys()], []);
  assert.deepEqual(lock.names, [PLUGIN_PRIVACY_SNAPSHOT_LOCK_NAME, PLUGIN_PRIVACY_SNAPSHOT_LOCK_NAME]);
});

test('the DB-native panel can establish its own conservative first-run policy without Bridge access', async () => {
  const raw = new FakeFileStorage();
  const locks: WebLockManagerLike = {
    request: async <T>(_name: string, _options: { mode: 'exclusive' }, operation: () => Promise<T>): Promise<T> =>
      operation(),
  };

  assert.deepEqual(defaultPluginPrivacySnapshotInput('Demo'), {
    graph: 'Demo',
    staticRules: { deny: [], allow: [] },
    pills: { local: ['#private'], cloud: [], none: [] },
    bannedWords: [],
  });
  const first = await ensurePluginPrivacySnapshotForGraph(raw, 'Demo', { locks });
  const second = await ensurePluginPrivacySnapshotForGraph(raw, 'Demo', { locks });

  assert.deepEqual(first.pills, { local: ['#private'], cloud: [], none: [] });
  assert.deepEqual(second, first);
  const other = await ensurePluginPrivacySnapshotForGraph(raw, 'Other DB graph', { locks });
  assert.equal(other.graph, 'Other DB graph');
  assert.notEqual(
    [...raw.values.keys()].filter((key) => key.endsWith('/privacy/policy.json')).length,
    1,
    'each DB graph has its own policy record',
  );
});

test('the direct DB settings editor can replace policy fields without changing the graph scope', async () => {
  const raw = new FakeFileStorage();
  const updated = await updatePluginPrivacySnapshotForGraph(raw, 'Demo', (current) => ({
    staticRules: { deny: ['tag:blocked'], allow: current.staticRules.allow },
    pills: { local: ['#private', 'Local only'], cloud: [], none: ['#never'] },
    bannedWords: ['payroll'],
  }));

  assert.deepEqual(updated, {
    version: 3,
    graph: 'Demo',
    staticRules: { deny: ['tag:blocked'], allow: [] },
    pills: { local: ['#private', 'Local only'], cloud: [], none: ['#never'] },
    bannedWords: ['payroll'],
    updatedAt: updated.updatedAt,
  });
  const unchanged = await ensurePluginPrivacySnapshotForGraph(raw, 'Demo');
  assert.deepEqual(unchanged.pills, updated.pills);
  assert.deepEqual(unchanged.staticRules, updated.staticRules);
});

test('plugin privacy snapshot stores every policy input atomically and builds the shared policy', async () => {
  const raw = new FakeFileStorage();
  const { privacy } = store(raw, new SerialLock(), () => 456);
  const saved = await privacy.save(snapshotInput());

  assert.deepEqual(saved, {
    version: 3,
    graph: 'Demo',
    staticRules: { deny: ['tag:blocked'], allow: [] },
    pills: { local: ['#private'], cloud: ['Project'], none: ['#secret'] },
    bannedWords: ['payroll', '/account\\s+number/'],
    updatedAt: 456,
  });
  const stored = JSON.parse(
    String(raw.values.get(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_PRIVACY_SNAPSHOT_STORAGE_KEY}`)),
  );
  assert.deepEqual(stored, saved);

  const policy = await privacy.readPolicyForGraph('Demo');
  assert.ok(policy);
  assert.equal(policy.evaluate({ node: node({ title: 'Project', name: 'project' }), chain: [] }).visibility, 'cloud');
  assert.equal(
    policy.evaluate({
      node: node({ title: 'Private', name: 'private', tags: [{ id: 2, title: 'private', ident: null }] }),
      chain: [],
    }).visibility,
    'local',
  );
  assert.equal(
    policy.evaluate({
      node: node({ title: 'Secret', name: 'secret', tags: [{ id: 3, title: 'secret', ident: null }] }),
      chain: [],
    }).visibility,
    'hidden',
  );
  assert.equal(
    policy.evaluate({
      node: node({ title: 'Blocked', name: 'blocked', tags: [{ id: 4, title: 'blocked', ident: null }] }),
      chain: [],
    }).visibility,
    'hidden',
  );
  assert.deepEqual(bannedWordsFromPluginPrivacySnapshot(saved), ['payroll', '/account\\s+number/']);
  const extracted = bannedWordsFromPluginPrivacySnapshot(saved);
  extracted.push('caller mutation');
  assert.deepEqual(bannedWordsFromPluginPrivacySnapshot(saved), ['payroll', '/account\\s+number/']);
});

test('plugin privacy snapshot validates a whole replacement before it changes durable state', async () => {
  const raw = new FakeFileStorage();
  const { privacy } = store(raw);
  await privacy.save(snapshotInput());
  const before = String(raw.values.get(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_PRIVACY_SNAPSHOT_STORAGE_KEY}`));

  await assert.rejects(
    () =>
      privacy.save({
        graph: 'Demo',
        staticRules: { deny: ['not a static rule'], allow: [] },
        pills: { local: [], cloud: [], none: [] },
        bannedWords: [],
      }),
    /expected <type>:<value>/,
  );
  assert.equal(raw.values.get(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_PRIVACY_SNAPSHOT_STORAGE_KEY}`), before);

  const saved = await privacy.read();
  assert.deepEqual(saved?.pills, snapshotInput().pills);
  if (!saved) throw new Error('expected saved privacy snapshot');
  saved.pills.local.push('#mutated-caller-copy');
  saved.bannedWords.push('caller mutation');
  assert.deepEqual((await privacy.read())?.pills.local, ['#private']);
  assert.deepEqual((await privacy.read())?.bannedWords, ['payroll', '/account\\s+number/']);
});

test('plugin privacy snapshot rejects malformed banned words before replacing an existing policy', async () => {
  const raw = new FakeFileStorage();
  const { privacy } = store(raw);
  await privacy.save(snapshotInput());
  const before = String(raw.values.get(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_PRIVACY_SNAPSHOT_STORAGE_KEY}`));

  await assert.rejects(() => privacy.save(snapshotInput({ bannedWords: ['line\nbreak'] })), /bannedWords is invalid/);
  assert.equal(raw.values.get(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_PRIVACY_SNAPSHOT_STORAGE_KEY}`), before);
});

test('malformed or incomplete stored privacy never falls back to an inferred policy', async () => {
  const raw = new FakeFileStorage();
  const { privacy } = store(raw);
  raw.values.set(
    `${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_PRIVACY_SNAPSHOT_STORAGE_KEY}`,
    JSON.stringify({
      version: 3,
      graph: 'Demo',
      staticRules: { deny: [], allow: [] },
      pills: { local: ['#private'], cloud: [], none: [], extra: true },
      bannedWords: [],
      updatedAt: 1,
    }),
  );

  await assert.rejects(() => privacy.read(), /invalid plugin privacy snapshot: pills has an unsupported shape/);
  await assert.rejects(
    () => privacy.readPolicyForGraph('Demo'),
    /invalid plugin privacy snapshot: pills has an unsupported shape/,
  );
});

test('an older unbound privacy snapshot fails closed until the user explicitly imports again', async () => {
  const raw = new FakeFileStorage();
  const { privacy } = store(raw);
  raw.values.set(
    `${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_PRIVACY_SNAPSHOT_STORAGE_KEY}`,
    JSON.stringify({
      version: 1,
      staticRules: { deny: [], allow: [] },
      pills: { local: ['#private'], cloud: [], none: [] },
      updatedAt: 1,
    }),
  );

  await assert.rejects(() => privacy.readPolicyForGraph('Demo'), /invalid plugin privacy snapshot/);
});

test('plugin privacy snapshot refuses to use an explicit policy for another graph', async () => {
  const raw = new FakeFileStorage();
  const { privacy } = store(raw);
  await privacy.save(snapshotInput({ graph: 'Demo' }));

  await assert.rejects(() => privacy.readPolicyForGraph('Other graph'), /belongs to a different graph/);
  assert.ok(await privacy.readPolicyForGraph('Demo'));
});

test('removing a plugin privacy snapshot touches only its engine-owned key', async () => {
  const raw = new FakeFileStorage();
  const { privacy } = store(raw);
  await privacy.save(snapshotInput());
  raw.values.set('unrelated-setting', 'keep');
  await privacy.remove();

  assert.equal(raw.values.has(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_PRIVACY_SNAPSHOT_STORAGE_KEY}`), false);
  assert.equal(raw.values.get('unrelated-setting'), 'keep');
  assert.equal(await privacy.read(), null);
});

test('the production factory scopes privacy state and refuses an unsafe local lock fallback', async () => {
  const raw = new FakeFileStorage();
  assert.throws(() => createPluginPrivacySnapshotStore(raw, {}), /Web Locks are unavailable/);
  const locks: WebLockManagerLike = {
    request: async <T>(_name: string, _options: { mode: 'exclusive' }, operation: () => Promise<T>): Promise<T> =>
      operation(),
  };
  await createPluginPrivacySnapshotStore(raw, { locks }).save(snapshotInput());
  assert.equal(raw.values.has(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_PRIVACY_SNAPSHOT_STORAGE_KEY}`), true);
});
