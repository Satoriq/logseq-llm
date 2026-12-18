import { log } from '../observability/bridge-logger/index.ts';
import { measurements, workerSummary } from './logseq-cli/diagnostics.ts';
import { GraphError } from '../../../core/src/graph/graph-query.ts';

/** Compatibility exports while browser-safe graph read tools move into core. */
export { readTools, tagSuffix, valueText } from '../../../core/src/tools/graph-read-tools.ts';
export type { PropertyMode, ReadToolDeps } from '../../../core/src/tools/graph-read-contracts.ts';

const DEFAULT_TTL_MS = 10_000;

// Desktop servers guide graph switching. Reads can also use an existing CLI worker
// or start one for the selected database when the desktop worker is absent.
export type GraphGuardPort = {
  readonly graph: string | null;
  onMove(listener: (graph: string) => void): void;
  ensureGraphOpen(): Promise<void>;
  selectOpenGraph(graph: string): Promise<void>;
  refresh(): Promise<void>;
};

export class GraphGuard implements GraphGuardPort {
  readonly ttlMs: number;
  #graph: string | null;
  #serverList: () => Promise<{ ok: boolean; json: unknown }>;
  #okUntil = 0;
  #moved: ((graph: string) => void)[] = [];
  readonly #registered?: (name: string) => Promise<boolean>;
  #pinned = false;

  constructor(options: {
    graph: string | null;
    serverList: () => Promise<{ ok: boolean; json: unknown }>;
    ttlMs?: number;
    registered?: (name: string) => Promise<boolean>;
  }) {
    this.#graph = options.graph;
    this.#serverList = options.serverList;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.#registered = options.registered;
  }

  get graph(): string | null {
    return this.#graph;
  }

  onMove(listener: (graph: string) => void): void {
    this.#moved.push(listener);
  }

  async #servers(target: string) {
    const result = await this.#serverList().catch(() => null);
    const data = (result?.json as { data?: { servers?: unknown } } | undefined)?.data?.servers;
    const servers: { graph: string; 'owner-source'?: string }[] =
      result?.ok && Array.isArray(data) ? data.filter((s) => typeof s?.graph === 'string' && s.graph.trim()) : [];
    if (!servers.some((s) => s.graph === target)) {
      const details = result ? measurements(result) : 'server-list-exception';
      log.warn(`Graph discovery · selected worker absent · ${details} ${workerSummary(result?.json)}`);
    }
    return {
      desktop: servers.filter((s) => s['owner-source'] === 'electron').map((s) => s.graph),
      all: servers.map((s) => s.graph),
    };
  }

  async #requireKnown(graph: string, servers: string[]) {
    if (servers.includes(graph) || (await this.#registered?.(graph))) return;
    log.warn('Graph selection · graph-unavailable');
    throw new GraphError(
      'graph-unavailable',
      'Logseq could not find the selected database. Check the graph name and CLI access.',
    );
  }

  #moveTo(graph: string): void {
    if (this.#graph === graph) return;

    this.#graph = graph;
    for (const listener of this.#moved) listener(graph);
  }

  async ensureGraphOpen(): Promise<void> {
    if (this.#graph === null) {
      log.warn('Graph selection · no-graph');
      throw new GraphError('no-graph', 'Set "graph" in config.json (use your sandbox graph while testing).');
    }

    if (Date.now() < this.#okUntil) return;

    const { desktop, all } = await this.#servers(this.#graph);
    if (desktop.includes(this.#graph)) this.#pinned = false;
    else if (!this.#pinned && desktop[0]) this.#moveTo(desktop[0]);
    else await this.#requireKnown(this.#graph, all);
    this.#okUntil = Date.now() + this.ttlMs;
  }

  /** Exact plugin selection wins even if only another graph has a desktop worker. */
  async selectOpenGraph(graph: string): Promise<void> {
    if (!graph.trim()) {
      log.warn('Graph selection · bad-graph');
      throw new GraphError('bad-graph', 'invalid active graph');
    }
    const { desktop, all } = await this.#servers(graph);
    await this.#requireKnown(graph, all);
    this.#pinned = !desktop.includes(graph);
    this.#moveTo(graph);
    this.#okUntil = Date.now() + this.ttlMs;
  }

  /** Looks now, instead of trusting the last look. */
  async refresh(): Promise<void> {
    this.#okUntil = 0;
    await this.ensureGraphOpen();
  }
}
