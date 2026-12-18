import { WORK_DEFAULTS, readWorkLimits } from '../../../../core/src/contracts/work-limits.ts';
import type { WorkLimits } from '../../../../core/src/contracts/work-limits.ts';
import { readFile } from 'node:fs/promises';
import type { AutoApplyMode } from '../bridge-configuration/index.ts';
import { writeFileAtomic } from '../bridge-configuration/index.ts';
import { BannedWordError, cleanBannedWords } from '../../policy/banned-words/index.ts';
import type { ClaudeSource } from '../../../../core/src/contracts/bridge-api.ts';
import { isExtraSource } from '../../providers/installed-programs.ts';
import { isCodexSource } from '../../providers/codex-locator/index.ts';
import { DEFAULT_MEMORY_WORDS, MEMORY_WORD_CHOICES } from '../../memory/memory-page/index.ts';
import type { CodexSource } from '../../providers/codex-locator/index.ts';
import type {
  AdvancedGraphTools,
  AutoApprove,
  ModelChoice,
  SandboxChoice,
  SettingsOptions,
  StoredSettings,
} from './types.ts';
import { HOURS_PER_DAY, MINUTES_PER_HOUR } from '../../../../core/src/shared/units.ts';

export type { AdvancedGraphTools, AutoApprove, ModelChoice, SandboxChoice } from './types.ts';

/**
 * Settings you change in the panel. They live in the bridge because the bridge enforces them,
 * and only the panel's token can reach them, so a model can't approve its own changes.
 *
 * Auto-approve is kept per graph, so ticking a box on a test graph says nothing about another.
 * Once saved for a graph, it replaces config.json's autoApply for that graph. `graph` follows the
 * one Logseq has open.
 */

export const DEFAULT_ADVANCED_GRAPH_TOOLS: AdvancedGraphTools = { enabled: false, localOnly: false };
/** API-key turns get a safety deadline; CLI and local-model turns do not. */
export const DEFAULT_API_TIMEOUT_MINUTES = 60;
export const MIN_API_TIMEOUT_MINUTES = 1;
export const MAX_API_TIMEOUT_MINUTES = HOURS_PER_DAY * MINUTES_PER_HOUR;

const NO_SANDBOX: SandboxChoice = {
  enabled: false,
  failIfUnavailable: false,
  allowUnsandboxedCommands: false,
  autoAllowBashIfSandboxed: false,
};

export class SettingsError extends Error {}

export function cleanAutoApprove(raw: unknown): AutoApprove {
  const autoApprove = raw as Partial<AutoApprove> | null;

  if (
    autoApprove === null ||
    typeof autoApprove !== 'object' ||
    typeof autoApprove.writes !== 'boolean' ||
    typeof autoApprove.edits !== 'boolean' ||
    typeof autoApprove.deletes !== 'boolean'
  ) {
    throw new SettingsError('"autoApprove" needs writes, edits and deletes, each true or false');
  }

  return { writes: autoApprove.writes, edits: autoApprove.edits, deletes: autoApprove.deletes };
}

export function cleanAdvancedGraphTools(raw: unknown): AdvancedGraphTools {
  const settings = raw as Partial<AdvancedGraphTools> | null;

  if (
    settings === null ||
    typeof settings !== 'object' ||
    typeof settings.enabled !== 'boolean' ||
    (settings.localOnly !== undefined && typeof settings.localOnly !== 'boolean')
  ) {
    throw new SettingsError('"advancedGraphTools" needs enabled and optional localOnly, each true or false');
  }

  // Versions before the local-only switch saved no field, so preserve their chosen scope. Their
  // old per-graph `banWords` now live in the global list (see bannedWords()).
  return { enabled: settings.enabled, localOnly: settings.localOnly === true };
}

export function cleanBannedWordsSetting(raw: unknown): string[] {
  try {
    return cleanBannedWords(raw);
  } catch (error) {
    if (error instanceof BannedWordError) throw new SettingsError(error.message);

    throw error;
  }
}

export function cleanSandbox(raw: unknown): SandboxChoice {
  const sandboxChoice = raw as Partial<SandboxChoice> | null;

  if (
    sandboxChoice === null ||
    typeof sandboxChoice !== 'object' ||
    (Object.keys(NO_SANDBOX) as (keyof SandboxChoice)[]).some(
      (settingName) => typeof sandboxChoice[settingName] !== 'boolean',
    )
  ) {
    throw new SettingsError(
      '"sandbox" needs enabled, failIfUnavailable, allowUnsandboxedCommands and autoAllowBashIfSandboxed, each true or false',
    );
  }

  return {
    enabled: sandboxChoice.enabled as boolean,
    failIfUnavailable: sandboxChoice.failIfUnavailable as boolean,
    allowUnsandboxedCommands: sandboxChoice.allowUnsandboxedCommands as boolean,
    autoAllowBashIfSandboxed: sandboxChoice.autoAllowBashIfSandboxed as boolean,
  };
}

export function cleanApiTimeoutMinutes(raw: unknown): number {
  if (
    !Number.isInteger(raw) ||
    (raw as number) < MIN_API_TIMEOUT_MINUTES ||
    (raw as number) > MAX_API_TIMEOUT_MINUTES
  ) {
    throw new SettingsError(
      `"apiTimeoutMinutes" must be a whole number from ${MIN_API_TIMEOUT_MINUTES} to ${MAX_API_TIMEOUT_MINUTES}`,
    );
  }

  return raw as number;
}

/** What the boxes show for a graph you never saved them for. */
export function autoApproveFrom(mode: AutoApplyMode): AutoApprove {
  return { writes: mode !== 'none', edits: mode === 'all', deletes: mode === 'all' };
}

const NOTHING_AUTO: AutoApprove = { writes: false, edits: false, deletes: false };

function textItems(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** The per-graph lists kept before the list became global, joined without repeating a word. */
function joinedGraphBannedWords(toolsByGraph: unknown): string[] {
  if (toolsByGraph === null || typeof toolsByGraph !== 'object') return [];

  const wordsByKey = new Map<string, string>();

  for (const entry of Object.values(toolsByGraph as Record<string, unknown>)) {
    for (const word of textItems((entry as { banWords?: unknown } | null)?.banWords).map((item) => item.trim())) {
      const key = word.toLocaleLowerCase();
      if (word !== '' && !wordsByKey.has(key)) wordsByKey.set(key, word);
    }
  }

  return [...wordsByKey.values()];
}

export class Settings {
  graph: string | null;
  #file: string;
  #fallback: (graph: string | null) => AutoApprove;
  /** One settings file belongs to this instance: serialize updates so their read/merge/write cycle is whole. */
  #writes: Promise<void> = Promise.resolve();

  constructor(options: SettingsOptions) {
    this.#file = options.file;
    this.graph = options.graph;
    this.#fallback = options.fallback;
  }

  async #read(): Promise<StoredSettings> {
    try {
      const parsed = JSON.parse(await readFile(this.#file, 'utf8')) as unknown;
      return parsed !== null && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  async #readAutoApprove(): Promise<Record<string, unknown>> {
    const { autoApprove } = await this.#read();
    return autoApprove !== null && typeof autoApprove === 'object' ? (autoApprove as Record<string, unknown>) : {};
  }

  async #write(patch: StoredSettings): Promise<void> {
    await writeFileAtomic(this.#file, `${JSON.stringify({ ...(await this.#read()), ...patch }, null, 2)}\n`);
  }

  #enqueueWrite<T>(work: () => Promise<T>): Promise<T> {
    const pendingWrite = this.#writes.then(work, work);
    // Keep the queue usable after a rejected input or a disk error, while returning that error to
    // the caller that caused it.
    this.#writes = pendingWrite.then(
      () => undefined,
      () => undefined,
    );
    return pendingWrite;
  }

  /** What you saved for this graph. Null if you never did, or the file is damaged: nothing here grants more than config.json. */
  async saved(): Promise<AutoApprove | null> {
    if (this.graph === null) return null;

    try {
      const entry = (await this.#readAutoApprove())[this.graph];
      return entry === undefined ? null : cleanAutoApprove(entry);
    } catch {
      return null;
    }
  }

  async autoApprove(): Promise<AutoApprove> {
    return (await this.saved()) ?? this.#fallback(this.graph);
  }

  async setAutoApprove(raw: unknown): Promise<AutoApprove> {
    const value = cleanAutoApprove(raw);
    return this.#enqueueWrite(async () => {
      if (this.graph === null) throw new SettingsError('No graph is set in config.json.');

      await this.#write({ autoApprove: { ...(await this.#readAutoApprove()), [this.graph]: value } });
      return value;
    });
  }

  /** Raw query/tree access is an explicit per-graph choice. A malformed saved value means off. */
  async advancedGraphTools(): Promise<AdvancedGraphTools> {
    if (this.graph === null) return { ...DEFAULT_ADVANCED_GRAPH_TOOLS };

    try {
      const all = (await this.#read()).advancedGraphTools as Record<string, unknown> | undefined;
      const entry = all?.[this.graph];
      return entry === undefined ? { ...DEFAULT_ADVANCED_GRAPH_TOOLS } : cleanAdvancedGraphTools(entry);
    } catch {
      return { ...DEFAULT_ADVANCED_GRAPH_TOOLS };
    }
  }

  async setAdvancedGraphTools(raw: unknown): Promise<AdvancedGraphTools> {
    const value = cleanAdvancedGraphTools(raw);
    return this.#enqueueWrite(async () => {
      if (this.graph === null) throw new SettingsError('No graph is set in config.json.');

      const stored = await this.#read();
      const all = stored.advancedGraphTools as Record<string, unknown> | undefined;
      // This entry drops its old per-graph words, so keep them in the global list first.
      const migrated = stored.bannedWords === undefined ? { bannedWords: await this.bannedWords() } : {};
      await this.#write({ ...migrated, advancedGraphTools: { ...all, [this.graph]: value } });
      return value;
    });
  }

  /**
   * The global banned-words list: checked in everything any model is given, in every graph.
   * Before it was global, each graph kept its own list for the advanced raw tools; until you save
   * this list once, those older lists are joined, so no word you banned is dropped.
   */
  async bannedWords(): Promise<string[]> {
    const stored = await this.#read();
    if (stored.bannedWords === undefined) return joinedGraphBannedWords(stored.advancedGraphTools);

    return textItems(stored.bannedWords);
  }

  async setBannedWords(raw: unknown): Promise<string[]> {
    const value = cleanBannedWordsSetting(raw);
    return this.#enqueueWrite(async () => {
      await this.#write({ bannedWords: value });
      return value;
    });
  }

  async workLimits(): Promise<WorkLimits> {
    try {
      return readWorkLimits((await this.#read()).workLimits ?? {});
    } catch {
      return { ...WORK_DEFAULTS };
    }
  }

  async setWorkLimits(raw: unknown): Promise<WorkLimits> {
    return this.#enqueueWrite(async () => {
      let workLimits: WorkLimits;

      try {
        workLimits = readWorkLimits(raw);
      } catch (error) {
        throw new SettingsError((error as Error).message);
      }

      await this.#write({ workLimits });
      return workLimits;
    });
  }

  /** The API-key safety deadline, in minutes. A damaged stored value falls back to one hour. */
  async apiTimeoutMinutes(): Promise<number> {
    try {
      return cleanApiTimeoutMinutes((await this.#read()).apiTimeoutMinutes);
    } catch {
      return DEFAULT_API_TIMEOUT_MINUTES;
    }
  }

  async setApiTimeoutMinutes(raw: unknown): Promise<number> {
    const value = cleanApiTimeoutMinutes(raw);
    return this.#enqueueWrite(async () => {
      await this.#write({ apiTimeoutMinutes: value });
      return value;
    });
  }

  /** undefined: never chosen. null: off, and a damaged value counts as off, so text only goes where you sent it. */
  async consult(): Promise<ModelChoice | null | undefined> {
    const { consult: storedConsult } = await this.#read();
    if (storedConsult === undefined) return undefined;

    const consultationChoice = storedConsult as Partial<ModelChoice> | null;
    return typeof consultationChoice?.provider === 'string' && typeof consultationChoice.model === 'string'
      ? { provider: consultationChoice.provider, model: consultationChoice.model }
      : null;
  }

  async setConsult(target: ModelChoice | null): Promise<void> {
    await this.#enqueueWrite(async () => this.#write({ consult: target }));
  }

  /** undefined: never chosen. null: off, and a damaged value counts as off. */
  async worker(): Promise<ModelChoice | null | undefined> {
    const { worker: storedWorker } = await this.#read();
    if (storedWorker === undefined) return undefined;

    const workerChoice = storedWorker as Partial<ModelChoice> | null;
    return typeof workerChoice?.provider === 'string' && typeof workerChoice.model === 'string'
      ? { provider: workerChoice.provider, model: workerChoice.model }
      : null;
  }

  async setWorker(target: ModelChoice | null): Promise<void> {
    await this.#enqueueWrite(async () => this.#write({ worker: target }));
  }

  /** The Auto-approve boxes for @ai, per graph like the ones for chats. Nothing unless you tick it. */
  async workerAuto(): Promise<AutoApprove> {
    if (this.graph === null) return NOTHING_AUTO;

    const perGraphAutoApprove = (await this.#read()).workerAuto as Record<string, unknown> | undefined;

    try {
      return perGraphAutoApprove?.[this.graph] === undefined
        ? NOTHING_AUTO
        : cleanAutoApprove(perGraphAutoApprove[this.graph]);
    } catch {
      return NOTHING_AUTO;
    }
  }

  async setWorkerAuto(raw: unknown): Promise<AutoApprove> {
    const value = cleanAutoApprove(raw);
    return this.#enqueueWrite(async () => {
      if (this.graph === null) throw new SettingsError('No graph is set in config.json.');

      const perGraphAutoApprove = (await this.#read()).workerAuto as Record<string, unknown> | undefined;
      await this.#write({ workerAuto: { ...perGraphAutoApprove, [this.graph]: value } });
      return value;
    });
  }

  /** Off unless you turn it on, and a damaged value counts as off. */
  async sandbox(): Promise<SandboxChoice> {
    try {
      return cleanSandbox((await this.#read()).sandbox);
    } catch {
      return NO_SANDBOX;
    }
  }

  async setSandbox(raw: unknown): Promise<SandboxChoice> {
    const value = cleanSandbox(raw);
    return this.#enqueueWrite(async () => {
      await this.#write({ sandbox: value });
      return value;
    });
  }

  async aiTagEnabled(): Promise<boolean> {
    return (await this.#read()).aiTagEnabled !== false;
  }

  async setAiTagEnabled(on: unknown): Promise<boolean> {
    if (typeof on !== 'boolean') throw new SettingsError('"aiTagEnabled" must be true or false');

    return this.#enqueueWrite(async () => {
      await this.#write({ aiTagEnabled: on });
      return on;
    });
  }

  /** Whether @ai may search the web, for a model that can. Off unless you turn it on. */
  async workerWeb(): Promise<boolean> {
    return (await this.#read()).workerWeb === true;
  }

  async setWorkerWeb(on: unknown): Promise<boolean> {
    if (typeof on !== 'boolean') throw new SettingsError('"workerWeb" must be true or false');

    return this.#enqueueWrite(async () => {
      await this.#write({ workerWeb: on });
      return on;
    });
  }

  /** How many words of the AI Memory page go with each message; 0 sends none. */
  async memoryWords(): Promise<number> {
    const stored = (await this.#read()).memoryWords;
    return typeof stored === 'number' && MEMORY_WORD_CHOICES.includes(stored) ? stored : DEFAULT_MEMORY_WORDS;
  }

  async setMemoryWords(raw: unknown): Promise<number> {
    if (typeof raw !== 'number' || !MEMORY_WORD_CHOICES.includes(raw)) {
      throw new SettingsError(`"memoryWords" must be one of ${MEMORY_WORD_CHOICES.join(', ')}`);
    }

    return this.#enqueueWrite(async () => {
      await this.#write({ memoryWords: raw });
      return raw;
    });
  }

  /** Whether a memory from what you typed is saved without a card (memory-saving). On unless you turn it off. */
  async memoryAuto(): Promise<boolean> {
    try {
      return (await this.#read()).memoryAuto !== false;
    } catch {
      // A damaged file may have said "always ask".
      return false;
    }
  }

  async setMemoryAuto(on: unknown): Promise<boolean> {
    if (typeof on !== 'boolean') throw new SettingsError('"memoryAuto" must be true or false');

    return this.#enqueueWrite(async () => {
      await this.#write({ memoryAuto: on });
      return on;
    });
  }

  async claudeSource(): Promise<ClaudeSource | null> {
    const { claudeSource } = await this.#read();
    return claudeSource === 'desktop' || claudeSource === 'cli' || isExtraSource(claudeSource) ? claudeSource : null;
  }

  async setClaudeSource(raw: unknown): Promise<ClaudeSource> {
    if (raw !== 'desktop' && raw !== 'cli' && !isExtraSource(raw))
      throw new SettingsError('Choose Claude Desktop or standalone CLI');
    return this.#enqueueWrite(async () => {
      await this.#write({ claudeSource: raw });
      return raw;
    });
  }

  /** The Codex you picked in the panel, or null until you pick: the bridge then uses what it finds. */
  async codexSource(): Promise<CodexSource | null> {
    const stored = (await this.#read()).codexSource;
    return isCodexSource(stored) ? stored : null;
  }

  async setCodexSource(raw: unknown): Promise<CodexSource> {
    if (!isCodexSource(raw)) throw new SettingsError('"codexSource" must be "extension" or "cli"');

    return this.#enqueueWrite(async () => {
      await this.#write({ codexSource: raw });
      return raw;
    });
  }
}
