import { readFileSync } from 'node:fs';
import { writeFileAtomic } from '../../configuration/bridge-configuration/index.ts';
import { SettingsError } from '../../configuration/bridge-settings/index.ts';
import {
  defaultPrivacyPills,
  normalizePrivacyPills,
  policyLevelsFromPills,
} from '../../../../core/src/policy/privacy-levels.ts';
import type { Levels } from '../../../../core/src/policy/privacy-policy.ts';
import type { Policy } from '../privacy-policy/index.ts';
import { RuleError } from '../privacy-rules/index.ts';
import type { Pills, PrivacyRulesOptions, PrivacyState, StoredPrivacy } from './types.ts';
import { MAX_GRAPH_NAME_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { LINE_BREAK_CHARACTER } from '../../../../core/src/shared/text-patterns.ts';

export type { Pills } from './types.ts';

/**
 * The Local, Cloud and None lists from the plugin settings, as you typed them. The bridge keeps them
 * because it enforces them, and only the panel's token can reach them.
 *
 * The panel's per-graph lists are the source: it sends the open graph's lists before every Bridge
 * chat and whenever you edit them, and the bridge applies the lists of the graph it is on. The
 * older single list stays only for a graph the panel hasn't sent yet.
 *
 * Unlike the other settings, these aren't safe to lose: a damaged file stops the bridge, the same as
 * a broken rule in config.json, because skipping a rule would show notes it was hiding.
 */

const MAX_WRITE_GRAPH_NAME_CHARS = 200;

const MAX_GRAPHS = 50;

function defaults(): Pills {
  return defaultPrivacyPills();
}

function cleanPills(raw: unknown): Pills {
  return normalizePrivacyPills(raw);
}

function graphNames(raw: unknown): string[] {
  const isNamedGraph = (name: unknown): boolean =>
    typeof name === 'string' &&
    name.trim() !== '' &&
    name.length <= MAX_WRITE_GRAPH_NAME_CHARS &&
    !LINE_BREAK_CHARACTER.test(name);

  if (!Array.isArray(raw) || raw.length > MAX_GRAPHS || !raw.every(isNamedGraph)) {
    throw new RuleError('"writeGraphs" must be a list of graph names');
  }

  return [...new Set(raw as string[])];
}

function graphName(raw: unknown): string {
  if (
    typeof raw !== 'string' ||
    raw.trim() === '' ||
    raw.length > MAX_GRAPH_NAME_CHARS ||
    LINE_BREAK_CHARACTER.test(raw)
  ) {
    throw new RuleError('"graph" must be a graph name');
  }

  return raw;
}

function graphPills(raw: unknown): Map<string, Pills> {
  if (raw === undefined) return new Map();

  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RuleError('"graphs" must map graph names to lists');
  }

  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_GRAPHS) throw new RuleError(`"graphs" has more than ${MAX_GRAPHS} graphs`);

  return new Map(entries.map(([name, pills]) => [graphName(name), cleanPills(pills)]));
}

function levelsFrom(pills: Pills): Levels {
  return policyLevelsFromPills(pills);
}

function readStored(file: string): StoredPrivacy {
  let text: string;

  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { pills: defaults(), graphs: new Map() };

    throw error;
  }

  try {
    const parsed = JSON.parse(text) as { writeGraphs?: unknown; graphs?: unknown };
    return {
      pills: cleanPills(parsed),
      graphs: graphPills(parsed?.graphs),
      ...(parsed?.writeGraphs !== undefined ? { writeGraphs: graphNames(parsed.writeGraphs) } : {}),
    };
  } catch (error) {
    throw new Error(`privacy.json can't be used, so nothing was started: ${(error as Error).message}`, {
      cause: error,
    });
  }
}

export class PrivacyRules {
  #file: string;
  #policy: Policy;
  #fixed: number;
  #changed: (() => void) | undefined;
  #pills: Pills;
  #writeGraphs: string[];
  #writesSaved: boolean;
  #graphs: Map<string, Pills>;
  #current: string | null = null;

  /**
   * `fixed`: how many rules config.json adds, which these lists can't take away.
   * `writeGraphs`: config's own list, changed in place because the CLI and the write tools hold it.
   * Once you've saved a choice, it replaces what config.json says.
   */
  constructor(options: PrivacyRulesOptions) {
    this.#file = options.file;
    this.#policy = options.policy;
    this.#fixed = options.fixed;
    this.#changed = options.changed;
    this.#writeGraphs = options.writeGraphs ?? [];
    const storedPrivacy = readStored(options.file);
    this.#pills = storedPrivacy.pills;
    this.#graphs = storedPrivacy.graphs;
    this.#writesSaved = storedPrivacy.writeGraphs !== undefined;
    if (storedPrivacy.writeGraphs) this.#writeGraphs.splice(0, this.#writeGraphs.length, ...storedPrivacy.writeGraphs);

    options.policy.setLevels(levelsFrom(this.#pills));
  }

  state(): PrivacyState {
    return {
      rules: this.#pills,
      fixed: this.#fixed,
      writeGraphs: [...this.#writeGraphs],
      syncedGraphs: [...this.#graphs.keys()],
    };
  }

  /** The lists in force: the panel's for the current graph, else the older single list. */
  active(): Pills {
    return (this.#current !== null ? this.#graphs.get(this.#current) : undefined) ?? this.#pills;
  }

  #applyActiveLevels(): void {
    this.#policy.setLevels(levelsFrom(this.active()));
    this.#changed?.();
  }

  /** Follows the graph the bridge reads; its lists apply from now on. */
  useGraph(graph: string | null): void {
    if (graph === this.#current) return;

    this.#current = graph;
    this.#applyActiveLevels();
  }

  /** One graph's lists, sent by the panel. In force at once when that graph is open. */
  async setForGraph(rawGraph: unknown, raw: unknown): Promise<Pills> {
    let name: string;
    let nextPills: Pills;

    try {
      name = graphName(rawGraph);
      nextPills = cleanPills(raw);
    } catch (error) {
      if (error instanceof RuleError) throw new SettingsError(error.message);

      throw error;
    }

    const updatedGraphs = new Map(this.#graphs);
    updatedGraphs.delete(name);
    updatedGraphs.set(name, nextPills);
    // The least recently sent graph goes first; the panel sends it again when it opens.
    while (updatedGraphs.size > MAX_GRAPHS) updatedGraphs.delete(updatedGraphs.keys().next().value as string);
    await this.#store(this.#pills, this.#writesSaved ? this.#writeGraphs : null, updatedGraphs);
    this.#graphs = updatedGraphs;
    if (name === this.#current) this.#applyActiveLevels();

    return nextPills;
  }

  /** A removed graph is a deliberate choice; only an untouched settings file gets the all-graphs default. */
  get hasWriteGraphChoice(): boolean {
    return this.#writesSaved;
  }

  async #store(pills: Pills, writeGraphs: string[] | null, graphs: Map<string, Pills> = this.#graphs): Promise<void> {
    const synced = graphs.size > 0 ? { graphs: Object.fromEntries(graphs) } : {};
    await writeFileAtomic(
      this.#file,
      `${JSON.stringify({ ...pills, ...(writeGraphs ? { writeGraphs } : {}), ...synced }, null, 2)}\n`,
    );
  }

  /** The graphs the AI may change. In force as soon as it returns. */
  async setWriteGraphs(raw: unknown): Promise<string[]> {
    let nextWriteGraphs: string[];

    try {
      nextWriteGraphs = graphNames(raw);
    } catch (error) {
      if (error instanceof RuleError) throw new SettingsError(error.message);

      throw error;
    }

    await this.#store(this.#pills, nextWriteGraphs);
    this.#writesSaved = true;
    this.#writeGraphs.splice(0, this.#writeGraphs.length, ...nextWriteGraphs);
    return nextWriteGraphs;
  }

  /** In force as soon as it returns. If the file can't be written, nothing changes. */
  async set(raw: unknown): Promise<Pills> {
    let nextPills: Pills;

    try {
      nextPills = cleanPills(raw);
    } catch (error) {
      if (error instanceof RuleError) throw new SettingsError(error.message);

      throw error;
    }

    await this.#store(nextPills, this.#writesSaved ? this.#writeGraphs : null);
    this.#pills = nextPills;
    this.#applyActiveLevels();
    return nextPills;
  }
}
