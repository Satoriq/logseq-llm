import { Policy } from '../../../../core/src/policy/privacy-policy.ts';
import {
  defaultPrivacyPills,
  normalizePrivacyPills,
  policyLevelsFromPills,
} from '../../../../core/src/policy/privacy-levels.ts';
import { parseRules } from '../../../../core/src/policy/privacy-rules.ts';
import { cleanBannedWords } from '../../../../core/src/policy/banned-words.ts';
import { isRecord } from '../../../../core/src/shared/guards.ts';
import type { PrivacyPills } from '../../../../core/src/policy/privacy-levels.ts';
import type { FileStorageLike, WebLocksNavigatorLike } from '../storage/index.ts';
import { createWebExclusiveLock, pluginEngineGraphStorageScope, ScopedFileStorage } from '../storage/index.ts';
import { PLUGIN_PRIVACY_SNAPSHOT_VERSION } from './types.ts';
import type {
  PluginPrivacySnapshot,
  PluginPrivacySnapshotInput,
  PluginPrivacySnapshotStoreOptions,
  PluginPrivacyStaticRules,
} from './types.ts';
import { toBytes } from '../../../../core/src/shared/units.ts';
import { LINE_BREAK_CHARACTER } from '../../../../core/src/shared/text-patterns.ts';

export { PLUGIN_PRIVACY_SNAPSHOT_VERSION } from './types.ts';
export type {
  PluginPrivacySnapshot,
  PluginPrivacySnapshotInput,
  PluginPrivacySnapshotStoreOptions,
  PluginPrivacyStaticRules,
} from './types.ts';

/** One complete policy snapshot below engine-v1/. It is intentionally not a Logseq plugin setting. */
export const PLUGIN_PRIVACY_SNAPSHOT_STORAGE_KEY = 'privacy/policy.json';
/** One lock covers read/replace/removal of the single policy snapshot across Logseq windows. */
export const PLUGIN_PRIVACY_SNAPSHOT_LOCK_NAME = 'privacy-policy';
export const MAX_PLUGIN_PRIVACY_STATIC_RULES = 200;
export const MAX_PLUGIN_PRIVACY_STATIC_RULE_LENGTH = 2_000;
export const MAX_PLUGIN_PRIVACY_SNAPSHOT_BYTES = toBytes({ mebibytes: 1 });
export const MAX_PLUGIN_PRIVACY_GRAPH_NAME_LENGTH = 300;

const encoder = new TextEncoder();

function snapshotError(detail: string): Error {
  return new Error(`invalid plugin privacy snapshot: ${detail}`);
}

function assertSnapshot(condition: unknown, detail: string): asserts condition {
  if (!condition) throw snapshotError(detail);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && keys.every((key) => expected.includes(key));
}

function byteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function timestampFrom(clock: () => number): number {
  const value = clock();
  if (!isTimestamp(value)) throw new Error('plugin privacy snapshot clock returned an invalid timestamp');

  return value;
}

function clonePills(pills: PrivacyPills): PrivacyPills {
  return { local: [...pills.local], cloud: [...pills.cloud], none: [...pills.none] };
}

function cloneStaticRules(staticRules: PluginPrivacyStaticRules): PluginPrivacyStaticRules {
  return { deny: [...staticRules.deny], allow: [...staticRules.allow] };
}

function cloneSnapshot(snapshot: PluginPrivacySnapshot): PluginPrivacySnapshot {
  return {
    version: PLUGIN_PRIVACY_SNAPSHOT_VERSION,
    graph: snapshot.graph,
    staticRules: cloneStaticRules(snapshot.staticRules),
    pills: clonePills(snapshot.pills),
    bannedWords: [...snapshot.bannedWords],
    updatedAt: snapshot.updatedAt,
  };
}

function normalizeGraph(raw: unknown): string {
  assertSnapshot(typeof raw === 'string', 'graph is not text');
  assertSnapshot(raw.trim() !== '', 'graph is empty');
  assertSnapshot(raw.length <= MAX_PLUGIN_PRIVACY_GRAPH_NAME_LENGTH, 'graph is overlong');
  assertSnapshot(!LINE_BREAK_CHARACTER.test(raw), 'graph contains a line break');
  // Preserve the exact host identity rather than trimming or normalizing it:
  // the native factory compares this string directly to Logseq's active graph.
  return raw;
}

function normalizeStaticRuleList(raw: unknown, name: string): string[] {
  assertSnapshot(Array.isArray(raw), `staticRules.${name} is not a list`);
  assertSnapshot(raw.length <= MAX_PLUGIN_PRIVACY_STATIC_RULES, `staticRules.${name} has too many rules`);
  const rules: string[] = [];

  for (const rule of raw) {
    assertSnapshot(typeof rule === 'string', `staticRules.${name} has a non-text rule`);
    assertSnapshot(rule.length <= MAX_PLUGIN_PRIVACY_STATIC_RULE_LENGTH, `staticRules.${name} has an overlong rule`);
    rules.push(rule);
  }

  // The static config grammar deliberately differs from the UI-pill grammar.
  // Compile every list before accepting a replacement, but retain the original
  // source text so the later settings UI can show exactly what was imported.
  parseRules(rules);
  return rules;
}

function normalizeStaticRules(raw: unknown): PluginPrivacyStaticRules {
  assertSnapshot(isRecord(raw) && hasExactKeys(raw, ['deny', 'allow']), 'staticRules has an unsupported shape');
  return {
    deny: normalizeStaticRuleList(raw.deny, 'deny'),
    allow: normalizeStaticRuleList(raw.allow, 'allow'),
  };
}

function normalizePills(raw: unknown): PrivacyPills {
  assertSnapshot(isRecord(raw) && hasExactKeys(raw, ['local', 'cloud', 'none']), 'pills has an unsupported shape');
  return normalizePrivacyPills(raw);
}

function normalizeBannedWords(raw: unknown): string[] {
  try {
    return cleanBannedWords(raw);
  } catch {
    throw snapshotError('bannedWords is invalid');
  }
}

function normalizeInput(raw: unknown): PluginPrivacySnapshotInput {
  assertSnapshot(
    isRecord(raw) && hasExactKeys(raw, ['graph', 'staticRules', 'pills', 'bannedWords']),
    'input has an unsupported shape',
  );
  return {
    graph: normalizeGraph(raw.graph),
    staticRules: normalizeStaticRules(raw.staticRules),
    pills: normalizePills(raw.pills),
    bannedWords: normalizeBannedWords(raw.bannedWords),
  };
}

/**
 * The first native DB run starts with the same conservative policy baseline
 * used by the shared Policy: #private stays local, and nothing is silently
 * made available to a cloud model. This is plugin-owned state, not a Bridge
 * import or a guessed copy of Bridge configuration.
 */
export function defaultPluginPrivacySnapshotInput(graph: string): PluginPrivacySnapshotInput {
  return {
    graph: normalizeGraph(graph),
    staticRules: { deny: [], allow: [] },
    pills: defaultPrivacyPills(),
    bannedWords: [],
  };
}

function normalizeSnapshot(raw: unknown): PluginPrivacySnapshot {
  assertSnapshot(
    isRecord(raw) && hasExactKeys(raw, ['version', 'graph', 'staticRules', 'pills', 'bannedWords', 'updatedAt']),
    'record has an unsupported shape',
  );
  assertSnapshot(raw.version === PLUGIN_PRIVACY_SNAPSHOT_VERSION, 'record version is unsupported');
  assertSnapshot(isTimestamp(raw.updatedAt), 'record updatedAt is invalid');
  const input = normalizeInput({
    graph: raw.graph,
    staticRules: raw.staticRules,
    pills: raw.pills,
    bannedWords: raw.bannedWords,
  });
  return { version: PLUGIN_PRIVACY_SNAPSHOT_VERSION, ...input, updatedAt: raw.updatedAt };
}

function parseSnapshot(serialized: string): PluginPrivacySnapshot {
  if (byteLength(serialized) > MAX_PLUGIN_PRIVACY_SNAPSHOT_BYTES) throw snapshotError('record is too large');

  let parsed: unknown;

  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw snapshotError('record is not valid JSON');
  }

  return normalizeSnapshot(parsed);
}

function serializeSnapshot(snapshot: PluginPrivacySnapshot): string {
  const serialized = `${JSON.stringify(snapshot)}\n`;

  if (byteLength(serialized) > MAX_PLUGIN_PRIVACY_SNAPSHOT_BYTES) {
    throw new Error('plugin privacy snapshot is too large');
  }

  return serialized;
}

/**
 * Builds a fresh policy only from an explicit, validated snapshot. There is no
 * fallback policy here: callers must leave their graph/model route disabled
 * when `readPolicyForGraph()` returns null or throws.
 */
export function policyFromPluginPrivacySnapshot(snapshot: PluginPrivacySnapshot): Policy {
  const normalized = normalizeSnapshot(snapshot);
  const policy = new Policy({
    deny: parseRules(normalized.staticRules.deny),
    allow: parseRules(normalized.staticRules.allow),
  });
  policy.setLevels(policyLevelsFromPills(normalized.pills));
  return policy;
}

/**
 * Gives a future ContentReview a defensive copy of the terms that arrived in
 * the same complete graph-bound policy snapshot as its read policy.
 */
export function bannedWordsFromPluginPrivacySnapshot(snapshot: PluginPrivacySnapshot): string[] {
  return [...normalizeSnapshot(snapshot).bannedWords];
}

/**
 * Durable state for an explicit Bridge export/import or a later native
 * settings flow. It never reads Bridge files, Logseq settings, or graph data
 * on its own.
 */
export class PluginPrivacySnapshotStore {
  readonly #storage: PluginPrivacySnapshotStoreOptions['storage'];
  readonly #lock: PluginPrivacySnapshotStoreOptions['lock'];
  readonly #now: () => number;

  constructor(options: PluginPrivacySnapshotStoreOptions) {
    this.#storage = options.storage;
    this.#lock = options.lock;
    this.#now = options.now ?? Date.now;
  }

  /** Missing state is deliberately distinguishable from the default #private policy. */
  async read(): Promise<PluginPrivacySnapshot | null> {
    return this.#lock.runExclusive(PLUGIN_PRIVACY_SNAPSHOT_LOCK_NAME, async () => {
      const serialized = await this.#storage.getItem(PLUGIN_PRIVACY_SNAPSHOT_STORAGE_KEY);
      return serialized === undefined ? null : cloneSnapshot(parseSnapshot(serialized));
    });
  }

  /**
   * Reads a snapshot only when it belongs to the exact graph Logseq reports as
   * active. A v1/unbound record is unsupported and therefore fails closed.
   */
  async readForGraph(graph: string): Promise<PluginPrivacySnapshot | null> {
    const expectedGraph = normalizeGraph(graph);
    const snapshot = await this.read();
    if (snapshot === null) return null;
    if (snapshot.graph !== expectedGraph) throw new Error('plugin privacy snapshot belongs to a different graph');

    return snapshot;
  }

  /** Builds a fresh policy only after the exact graph-bound snapshot check. */
  async readPolicyForGraph(graph: string): Promise<Policy | null> {
    const snapshot = await this.readForGraph(graph);
    return snapshot === null ? null : policyFromPluginPrivacySnapshot(snapshot);
  }

  /**
   * Replaces the entire state under one lock. Validation occurs before storage
   * changes, so a rejected import cannot partially weaken or erase a snapshot.
   */
  async save(input: PluginPrivacySnapshotInput): Promise<PluginPrivacySnapshot> {
    const normalized = normalizeInput(input);
    const snapshot: PluginPrivacySnapshot = {
      version: PLUGIN_PRIVACY_SNAPSHOT_VERSION,
      graph: normalized.graph,
      staticRules: normalized.staticRules,
      pills: normalized.pills,
      bannedWords: normalized.bannedWords,
      updatedAt: timestampFrom(this.#now),
    };
    const serialized = serializeSnapshot(snapshot);
    return this.#lock.runExclusive(PLUGIN_PRIVACY_SNAPSHOT_LOCK_NAME, async () => {
      await this.#storage.setItem(PLUGIN_PRIVACY_SNAPSHOT_STORAGE_KEY, serialized);
      return cloneSnapshot(snapshot);
    });
  }

  /** Explicit future reset/import rollback. It can touch only this engine-owned key. */
  async remove(): Promise<void> {
    await this.#lock.runExclusive(PLUGIN_PRIVACY_SNAPSHOT_LOCK_NAME, async () => {
      await this.#storage.removeItem(PLUGIN_PRIVACY_SNAPSHOT_STORAGE_KEY);
    });
  }
}

/** The only production construction path: scoped FileStorage plus browser Web Locks. */
export function createPluginPrivacySnapshotStore(
  storage: FileStorageLike,
  locks?: WebLocksNavigatorLike,
): PluginPrivacySnapshotStore {
  return new PluginPrivacySnapshotStore({
    storage: new ScopedFileStorage(storage),
    lock: createWebExclusiveLock(locks),
  });
}

/**
 * The production DB runtime keeps policy beside that graph's chat/audit state.
 * The older unscoped constructor remains only for one-time migration reads.
 */
export async function createPluginPrivacySnapshotStoreForGraph(
  storage: FileStorageLike,
  graph: string,
  locks?: WebLocksNavigatorLike,
): Promise<PluginPrivacySnapshotStore> {
  const normalizedGraph = normalizeGraph(graph);
  const scope = await pluginEngineGraphStorageScope(normalizedGraph);
  return new PluginPrivacySnapshotStore({
    storage: new ScopedFileStorage(storage, scope),
    lock: createWebExclusiveLock(locks),
  });
}

async function legacySnapshotForGraph(
  storage: FileStorageLike,
  graph: string,
  locks?: WebLocksNavigatorLike,
): Promise<PluginPrivacySnapshot | null> {
  const legacy = createPluginPrivacySnapshotStore(storage, locks);
  const snapshot = await legacy.read();
  return snapshot?.graph === normalizeGraph(graph) ? snapshot : null;
}

/**
 * Reads an existing per-graph policy, importing an older unscoped policy only
 * when it belongs to this exact DB graph. It never overwrites a different
 * graph's policy record.
 */
export async function openPluginPrivacySnapshotForGraph(
  storage: FileStorageLike,
  graph: string,
  locks?: WebLocksNavigatorLike,
): Promise<{ privacy: PluginPrivacySnapshotStore; snapshot: PluginPrivacySnapshot | null }> {
  const privacy = await createPluginPrivacySnapshotStoreForGraph(storage, graph, locks);
  const snapshot = await privacy.readForGraph(graph);
  if (snapshot !== null) return { privacy, snapshot };

  const legacy = await legacySnapshotForGraph(storage, graph, locks);
  if (legacy === null) return { privacy, snapshot: null };

  return {
    privacy,
    snapshot: await privacy.save({
      graph: legacy.graph,
      staticRules: legacy.staticRules,
      pills: legacy.pills,
      bannedWords: legacy.bannedWords,
    }),
  };
}

/**
 * Creates the one safe initial native-policy record when the plugin has never
 * owned a policy for the active DB graph. An existing record for another graph
 * still fails closed; callers must not overwrite another graph's policy just
 * because Logseq switched graphs.
 */
export async function ensurePluginPrivacySnapshotForGraph(
  storage: FileStorageLike,
  graph: string,
  locks?: WebLocksNavigatorLike,
): Promise<PluginPrivacySnapshot> {
  const { privacy, snapshot } = await openPluginPrivacySnapshotForGraph(storage, graph, locks);
  return snapshot ?? privacy.save(defaultPluginPrivacySnapshotInput(graph));
}

/** The direct DB settings editor may change policy fields, never its storage scope or graph id. */
export type PluginPrivacySnapshotUpdater = (
  current: PluginPrivacySnapshot,
) =>
  | Pick<PluginPrivacySnapshotInput, 'staticRules' | 'pills' | 'bannedWords'>
  | Promise<Pick<PluginPrivacySnapshotInput, 'staticRules' | 'pills' | 'bannedWords'>>;

/**
 * Applies one complete, validated DB-policy replacement for the named graph.
 * The callback receives a defensive copy and cannot redirect a policy to a
 * different graph. This is the plugin-owned replacement for Bridge settings
 * writes; callers still decide when a live runtime is safe to rebuild.
 */
export async function updatePluginPrivacySnapshotForGraph(
  storage: FileStorageLike,
  graph: string,
  update: PluginPrivacySnapshotUpdater,
): Promise<PluginPrivacySnapshot> {
  const normalizedGraph = normalizeGraph(graph);
  const { privacy, snapshot } = await openPluginPrivacySnapshotForGraph(storage, normalizedGraph);
  const current = snapshot ?? (await privacy.save(defaultPluginPrivacySnapshotInput(normalizedGraph)));
  const updatedSnapshot = await update(cloneSnapshot(current));
  return privacy.save({
    graph: normalizedGraph,
    staticRules: updatedSnapshot.staticRules,
    pills: updatedSnapshot.pills,
    bannedWords: updatedSnapshot.bannedWords,
  });
}
