import type { AuditEntry, AuditPort } from '../../../../core/src/contracts/audit.ts';
import type { ExclusiveLock, KeyValueStore } from '../../../../core/src/contracts/storage-port.ts';
import type { DigestPort } from '../../../../core/src/contracts/runtime.ts';
import { createWebExclusiveLock, pluginEngineGraphStorageScope, ScopedFileStorage } from '../storage/index.ts';
import type { FileStorageLike, WebLocksNavigatorLike } from '../storage/index.ts';
import { PLUGIN_ENGINE_AUDIT_LOG_VERSION } from './types.ts';
import type { PluginEngineAuditRecord, PluginEngineAuditStoreOptions } from './types.ts';

export { PLUGIN_ENGINE_AUDIT_LOG_VERSION } from './types.ts';
export type { PluginEngineAuditRecord, PluginEngineAuditStoreOptions } from './types.ts';

/** One engine-owned JSONL file, deliberately separate from Bridge's audit.jsonl. */
export const PLUGIN_ENGINE_AUDIT_LOG_STORAGE_KEY = 'audit/receipts.jsonl';
/** FileStorage is read-modify-write, so one lock covers the complete audit journal. */
export const PLUGIN_ENGINE_AUDIT_LOG_LOCK_NAME = 'audit-receipts';
export const MAX_PLUGIN_ENGINE_AUDIT_RECORDS = 10_000;
export const MAX_PLUGIN_ENGINE_AUDIT_LOG_BYTES = 4 * 1024 * 1024;
export const MAX_PLUGIN_ENGINE_AUDIT_UUIDS = 1_000;
export const MAX_PLUGIN_ENGINE_AUDIT_HIDDEN_COUNT = 1_000_000;
export const MAX_PLUGIN_ENGINE_AUDIT_METADATA_BYTES = 512;

const encoder = new TextEncoder();
const AUDIT_KINDS = new Set<AuditEntry['kind']>(['turn.start', 'turn.end', 'tool', 'write', 'consent', 'settings', 'compact']);
const ALLOWED_ENTRY_KEYS = new Set<keyof AuditEntry>([
  'kind',
  'chatId',
  'turnId',
  'provider',
  'model',
  'effort',
  'locality',
  'sentUuids',
  'hiddenCount',
  'tool',
  'outcome',
  'targetUuids',
  'web',
  'client',
]);
const SAFE_AUDIT_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,159}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type PluginEngineAuditStorageOptions = {
  /** Exact active graph; production storage never exposes this name in a key. */
  graph: string;
  locks?: WebLocksNavigatorLike;
  /** Test-only injection; production requires browser Web Crypto. */
  digest?: DigestPort;
};

function auditError(detail: string): Error {
  return new Error(`invalid plugin engine audit log: ${detail}`);
}

function assertAudit(condition: unknown, detail: string): asserts condition {
  if (!condition) throw auditError(detail);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function byteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function timestampFrom(clock: () => number): number {
  const value = clock();
  if (!isTimestamp(value)) throw new Error('plugin engine audit clock returned an invalid timestamp');
  return value;
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(value, key);
}

function assertSafeIdentifier(value: unknown, field: string): asserts value is string {
  assertAudit(typeof value === 'string' && SAFE_AUDIT_ID.test(value), `${field} is not a safe audit identifier`);
}

/**
 * Audit metadata is deliberately short, single-line ASCII. It is not a
 * channel for note text; callers must use the shared content-free receipt
 * contract and this store rejects structural escape hatches such as `text`.
 */
function assertMetadata(value: unknown, field: string): asserts value is string {
  assertAudit(typeof value === 'string', `${field} is not text`);
  assertAudit(byteLength(value) > 0 && byteLength(value) <= MAX_PLUGIN_ENGINE_AUDIT_METADATA_BYTES, `${field} has an invalid length`);
  assertAudit(/^[\x20-\x7e]+$/u.test(value), `${field} is not single-line ASCII metadata`);
}

function normalizeUuidList(value: unknown, field: string): string[] {
  assertAudit(Array.isArray(value), `${field} is not a list`);
  assertAudit(value.length <= MAX_PLUGIN_ENGINE_AUDIT_UUIDS, `${field} has too many UUIDs`);
  const seen = new Set<string>();
  const uuids: string[] = [];
  for (const uuid of value) {
    assertAudit(typeof uuid === 'string' && UUID.test(uuid), `${field} contains an invalid UUID`);
    assertAudit(!seen.has(uuid), `${field} contains a duplicate UUID`);
    seen.add(uuid);
    uuids.push(uuid);
  }
  return uuids;
}

function normalizeEntry(raw: unknown): AuditEntry {
  assertAudit(isRecord(raw), 'entry is not an object');
  for (const key of Object.keys(raw)) {
    assertAudit(ALLOWED_ENTRY_KEYS.has(key as keyof AuditEntry), `entry has unsupported field "${key}"`);
  }
  assertAudit(AUDIT_KINDS.has(raw.kind as AuditEntry['kind']), 'entry kind is unsupported');
  assertSafeIdentifier(raw.chatId, 'entry chatId');
  const entry: AuditEntry = { kind: raw.kind as AuditEntry['kind'], chatId: raw.chatId };

  for (const field of ['turnId', 'provider', 'model', 'effort', 'tool', 'client'] as const) {
    if (!hasOwn(raw, field)) continue;
    assertSafeIdentifier(raw[field], `entry ${field}`);
    entry[field] = raw[field];
  }
  if (hasOwn(raw, 'outcome')) {
    assertMetadata(raw.outcome, 'entry outcome');
    entry.outcome = raw.outcome;
  }
  if (hasOwn(raw, 'locality')) {
    assertAudit(raw.locality === 'local' || raw.locality === 'cloud', 'entry locality is unsupported');
    entry.locality = raw.locality;
  }
  if (hasOwn(raw, 'sentUuids')) entry.sentUuids = normalizeUuidList(raw.sentUuids, 'entry sentUuids');
  if (hasOwn(raw, 'targetUuids')) entry.targetUuids = normalizeUuidList(raw.targetUuids, 'entry targetUuids');
  if (hasOwn(raw, 'hiddenCount')) {
    assertAudit(
      typeof raw.hiddenCount === 'number' && Number.isSafeInteger(raw.hiddenCount) && raw.hiddenCount >= 0 && raw.hiddenCount <= MAX_PLUGIN_ENGINE_AUDIT_HIDDEN_COUNT,
      'entry hiddenCount is invalid',
    );
    entry.hiddenCount = raw.hiddenCount;
  }
  if (hasOwn(raw, 'web')) {
    assertAudit(typeof raw.web === 'boolean', 'entry web is not boolean');
    entry.web = raw.web;
  }
  return entry;
}

function cloneEntry(entry: AuditEntry): AuditEntry {
  return {
    kind: entry.kind,
    chatId: entry.chatId,
    ...(entry.turnId === undefined ? {} : { turnId: entry.turnId }),
    ...(entry.provider === undefined ? {} : { provider: entry.provider }),
    ...(entry.model === undefined ? {} : { model: entry.model }),
    ...(entry.effort === undefined ? {} : { effort: entry.effort }),
    ...(entry.locality === undefined ? {} : { locality: entry.locality }),
    ...(entry.sentUuids === undefined ? {} : { sentUuids: [...entry.sentUuids] }),
    ...(entry.hiddenCount === undefined ? {} : { hiddenCount: entry.hiddenCount }),
    ...(entry.tool === undefined ? {} : { tool: entry.tool }),
    ...(entry.outcome === undefined ? {} : { outcome: entry.outcome }),
    ...(entry.targetUuids === undefined ? {} : { targetUuids: [...entry.targetUuids] }),
    ...(entry.web === undefined ? {} : { web: entry.web }),
    ...(entry.client === undefined ? {} : { client: entry.client }),
  };
}

function normalizeStoredRecord(raw: unknown): PluginEngineAuditRecord {
  assertAudit(isRecord(raw), 'record is not an object');
  assertAudit(hasOwn(raw, 'version') && raw.version === PLUGIN_ENGINE_AUDIT_LOG_VERSION, 'record version is unsupported');
  assertAudit(hasOwn(raw, 'recordedAt') && isTimestamp(raw.recordedAt), 'record recordedAt is invalid');
  const { version: _version, recordedAt: _recordedAt, ...entry } = raw;
  const normalizedEntry = normalizeEntry(entry);
  return { version: PLUGIN_ENGINE_AUDIT_LOG_VERSION, recordedAt: raw.recordedAt, ...normalizedEntry };
}

function cloneRecord(record: PluginEngineAuditRecord): PluginEngineAuditRecord {
  return { version: PLUGIN_ENGINE_AUDIT_LOG_VERSION, recordedAt: record.recordedAt, ...cloneEntry(record) };
}

function parseLine(line: string, number: number): PluginEngineAuditRecord {
  try {
    return normalizeStoredRecord(JSON.parse(line) as unknown);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('invalid plugin engine audit log:')) throw error;
    throw auditError(`record ${number} is not valid JSON`);
  }
}

function parseLog(serialized: string): PluginEngineAuditRecord[] {
  if (byteLength(serialized) > MAX_PLUGIN_ENGINE_AUDIT_LOG_BYTES) throw auditError('log is too large');
  if (serialized === '') return [];
  const lines = serialized.split('\n');
  if (lines.at(-1) === '') lines.pop();
  assertAudit(lines.length <= MAX_PLUGIN_ENGINE_AUDIT_RECORDS, 'log has too many records');
  const records: PluginEngineAuditRecord[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    assertAudit(line !== undefined && line !== '', `record ${index + 1} is blank`);
    records.push(parseLine(line, index + 1));
  }
  return records;
}

function serializeLog(records: readonly PluginEngineAuditRecord[]): string {
  if (records.length > MAX_PLUGIN_ENGINE_AUDIT_RECORDS) throw new Error('plugin engine audit log has reached its record limit');
  const serialized = records.map((record) => JSON.stringify(record)).join('\n') + (records.length === 0 ? '' : '\n');
  if (byteLength(serialized) > MAX_PLUGIN_ENGINE_AUDIT_LOG_BYTES) throw new Error('plugin engine audit log is too large');
  return serialized;
}

function isLineForChat(line: string, chatId: string, number: number): boolean {
  // Preserve the Bridge deletion guarantee: a deleted chat ID must not remain
  // anywhere in this journal, even if it was embedded in a valid metadata
  // field or a line is torn and cannot be decoded.
  if (line.includes(chatId)) return true;
  try {
    return parseLine(line, number).chatId === chatId;
  } catch {
    return false;
  }
}

/**
 * A dormant, content-free audit sink for a future plugin-engine composition.
 * It never reads Bridge state, Logseq settings, graph data, or a model. The
 * plugin entry deliberately constructs no instance yet.
 */
export class PluginEngineAuditStore implements AuditPort {
  readonly #storage: KeyValueStore;
  readonly #lock: ExclusiveLock;
  readonly #now: () => number;

  constructor(options: PluginEngineAuditStoreOptions) {
    this.#storage = options.storage;
    this.#lock = options.lock;
    this.#now = options.now ?? Date.now;
  }

  async record(entry: AuditEntry): Promise<void> {
    const normalizedEntry = normalizeEntry(entry);
    await this.#lock.runExclusive(PLUGIN_ENGINE_AUDIT_LOG_LOCK_NAME, async () => {
      const records = await this.#read();
      if (records.length >= MAX_PLUGIN_ENGINE_AUDIT_RECORDS) throw new Error('plugin engine audit log has reached its record limit');
      const record: PluginEngineAuditRecord = {
        version: PLUGIN_ENGINE_AUDIT_LOG_VERSION,
        recordedAt: timestampFrom(this.#now),
        ...normalizedEntry,
      };
      await this.#storage.setItem(PLUGIN_ENGINE_AUDIT_LOG_STORAGE_KEY, serializeLog([...records, record]));
    });
  }

  async list(): Promise<PluginEngineAuditRecord[]> {
    return this.#lock.runExclusive(PLUGIN_ENGINE_AUDIT_LOG_LOCK_NAME, async () => (await this.#read()).map(cloneRecord));
  }

  /**
   * Explicit chat deletion. It changes only this engine-owned audit file and
   * removes malformed lines that still mention the deleted identifier.
   */
  async forget(chatId: string): Promise<void> {
    assertSafeIdentifier(chatId, 'chatId');
    await this.#lock.runExclusive(PLUGIN_ENGINE_AUDIT_LOG_LOCK_NAME, async () => {
      const serialized = await this.#storage.getItem(PLUGIN_ENGINE_AUDIT_LOG_STORAGE_KEY);
      if (serialized === undefined) return;
      if (typeof serialized !== 'string') throw auditError('log is not text');
      if (byteLength(serialized) > MAX_PLUGIN_ENGINE_AUDIT_LOG_BYTES) throw auditError('log is too large');
      const lines = serialized.split('\n');
      if (lines.at(-1) === '') lines.pop();
      const kept = lines.filter((line, index) => !isLineForChat(line, chatId, index + 1));
      if (kept.length === lines.length) return;
      if (kept.length === 0) {
        await this.#storage.removeItem(PLUGIN_ENGINE_AUDIT_LOG_STORAGE_KEY);
        return;
      }
      const next = kept.join('\n') + '\n';
      if (byteLength(next) > MAX_PLUGIN_ENGINE_AUDIT_LOG_BYTES) throw auditError('log is too large');
      await this.#storage.setItem(PLUGIN_ENGINE_AUDIT_LOG_STORAGE_KEY, next);
    });
  }

  async #read(): Promise<PluginEngineAuditRecord[]> {
    const serialized = await this.#storage.getItem(PLUGIN_ENGINE_AUDIT_LOG_STORAGE_KEY);
    if (serialized === undefined) return [];
    if (typeof serialized !== 'string') throw auditError('log is not text');
    return parseLog(serialized);
  }
}

/**
 * The only intended production construction path. An opaque active-graph
 * scope, Scoped FileStorage and real browser Web Locks prevent cross-graph
 * enumeration or a second Logseq window corrupting a journal.
 */
export async function createPluginEngineAuditStore(storage: FileStorageLike, options: PluginEngineAuditStorageOptions): Promise<PluginEngineAuditStore> {
  if (!options || typeof options !== 'object') throw new Error('plugin-engine audit storage requires graph-scoping options');
  const lock = createWebExclusiveLock(options.locks);
  const scope = await pluginEngineGraphStorageScope(options.graph, options.digest);
  return new PluginEngineAuditStore({ storage: new ScopedFileStorage(storage, scope), lock });
}
