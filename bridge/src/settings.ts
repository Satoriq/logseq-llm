import { readFile } from 'node:fs/promises';
import type { AutoApplyMode } from './config.ts';
import { writeFileAtomic } from './config.ts';

/**
 * Settings you change in the panel. They live in the bridge because the bridge enforces them,
 * and only the panel's token can reach them, so a model can't approve its own changes.
 *
 * Auto-approve is kept per graph, so ticking a box on a test graph says nothing about another.
 * Once saved for a graph, it replaces config.json's autoApply for that graph.
 */

export type AutoApprove = { writes: boolean; edits: boolean; deletes: boolean };

/** A provider and one of its models: who a local model may ask, who answers your voice, who answers @ai. */
export type ModelChoice = { provider: string; model: string };

export class SettingsError extends Error {}

export function cleanAutoApprove(raw: unknown): AutoApprove {
  const v = raw as Partial<AutoApprove> | null;
  if (v === null || typeof v !== 'object' || typeof v.writes !== 'boolean' || typeof v.edits !== 'boolean' || typeof v.deletes !== 'boolean') {
    throw new SettingsError('"autoApprove" needs writes, edits and deletes, each true or false');
  }
  return { writes: v.writes, edits: v.edits, deletes: v.deletes };
}

/** What the boxes show for a graph you never saved them for. */
export function autoApproveFrom(mode: AutoApplyMode): AutoApprove {
  return { writes: mode !== 'none', edits: mode === 'all', deletes: mode === 'all' };
}

type Stored = { autoApprove?: unknown; consult?: unknown; voice?: unknown; worker?: unknown; workerAuto?: unknown; workerWeb?: unknown };

const NOTHING_AUTO: AutoApprove = { writes: false, edits: false, deletes: false };

export class Settings {
  readonly graph: string | null;
  #file: string;
  #fallback: AutoApprove;

  constructor(opts: { file: string; graph: string | null; fallback: AutoApprove }) {
    this.#file = opts.file;
    this.graph = opts.graph;
    this.#fallback = opts.fallback;
  }

  async #read(): Promise<Stored> {
    try {
      const parsed = JSON.parse(await readFile(this.#file, 'utf8')) as unknown;
      return parsed !== null && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  async #all(): Promise<Record<string, unknown>> {
    const { autoApprove } = await this.#read();
    return autoApprove !== null && typeof autoApprove === 'object' ? (autoApprove as Record<string, unknown>) : {};
  }

  async #write(patch: Stored): Promise<void> {
    await writeFileAtomic(this.#file, `${JSON.stringify({ ...(await this.#read()), ...patch }, null, 2)}\n`);
  }

  /** What you saved for this graph. Null if you never did, or the file is damaged: nothing here grants more than config.json. */
  async saved(): Promise<AutoApprove | null> {
    if (this.graph === null) return null;
    try {
      const entry = (await this.#all())[this.graph];
      return entry === undefined ? null : cleanAutoApprove(entry);
    } catch {
      return null;
    }
  }

  async autoApprove(): Promise<AutoApprove> {
    return (await this.saved()) ?? this.#fallback;
  }

  async setAutoApprove(raw: unknown): Promise<AutoApprove> {
    if (this.graph === null) throw new SettingsError('No graph is set in config.json.');
    const value = cleanAutoApprove(raw);
    await this.#write({ autoApprove: { ...(await this.#all()), [this.graph]: value } });
    return value;
  }

  /** undefined: never chosen. null: off, and a damaged value counts as off, so text only goes where you sent it. */
  async consult(): Promise<ModelChoice | null | undefined> {
    const { consult: v } = await this.#read();
    if (v === undefined) return undefined;
    const t = v as Partial<ModelChoice> | null;
    return typeof t?.provider === 'string' && typeof t.model === 'string' ? { provider: t.provider, model: t.model } : null;
  }

  async setConsult(target: ModelChoice | null): Promise<void> {
    await this.#write({ consult: target });
  }

  /** undefined: never chosen, or damaged. */
  async voice(): Promise<ModelChoice | undefined> {
    const t = (await this.#read()).voice as Partial<ModelChoice> | null | undefined;
    return typeof t?.provider === 'string' && typeof t.model === 'string' ? { provider: t.provider, model: t.model } : undefined;
  }

  async setVoice(target: ModelChoice): Promise<void> {
    await this.#write({ voice: target });
  }

  /** undefined: never chosen. null: off, and a damaged value counts as off. */
  async worker(): Promise<ModelChoice | null | undefined> {
    const { worker: v } = await this.#read();
    if (v === undefined) return undefined;
    const t = v as Partial<ModelChoice> | null;
    return typeof t?.provider === 'string' && typeof t.model === 'string' ? { provider: t.provider, model: t.model } : null;
  }

  async setWorker(target: ModelChoice | null): Promise<void> {
    await this.#write({ worker: target });
  }

  /** The Auto-approve boxes for @ai, per graph like the ones for chats. Nothing unless you tick it. */
  async workerAuto(): Promise<AutoApprove> {
    if (this.graph === null) return NOTHING_AUTO;
    const all = (await this.#read()).workerAuto as Record<string, unknown> | undefined;
    try {
      return all?.[this.graph] === undefined ? NOTHING_AUTO : cleanAutoApprove(all[this.graph]);
    } catch {
      return NOTHING_AUTO;
    }
  }

  async setWorkerAuto(raw: unknown): Promise<AutoApprove> {
    if (this.graph === null) throw new SettingsError('No graph is set in config.json.');
    const value = cleanAutoApprove(raw);
    const all = (await this.#read()).workerAuto as Record<string, unknown> | undefined;
    await this.#write({ workerAuto: { ...all, [this.graph]: value } });
    return value;
  }

  /** Whether @ai may search the web, for a model that can. Off unless you turn it on. */
  async workerWeb(): Promise<boolean> {
    return (await this.#read()).workerWeb === true;
  }

  async setWorkerWeb(on: unknown): Promise<boolean> {
    if (typeof on !== 'boolean') throw new SettingsError('"workerWeb" must be true or false');
    await this.#write({ workerWeb: on });
    return on;
  }
}
