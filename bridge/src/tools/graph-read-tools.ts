import { GraphError } from '../../../core/src/graph/graph-query.ts';

/** Compatibility exports while browser-safe graph read tools move into core. */
export { readTools, tagSuffix, valueText } from '../../../core/src/tools/graph-read-tools.ts';
export type { PropertyMode, ReadToolDeps } from '../../../core/src/tools/graph-read-contracts.ts';

/**
 * Refuses graph access unless the configured graph is served by the Logseq app.
 * Otherwise any CLI call would start a background CLI worker for that graph.
 */
/**
 * Follows the graph Logseq has open, so switching graphs in the app moves the bridge too.
 * config.json's "graph" is only where it starts. Only the app's own worker counts: for a closed
 * graph the CLI would start one of its own. A read that races a switch can still cause that, so a
 * CLI worker on a graph the bridge has used gets stopped at the next look. With two windows on
 * different graphs it stays on the one it's on, until that closes.
 */
export type GraphGuardPort = {
  readonly graph: string | null;
  onMove(listener: (graph: string) => void): void;
  ensure(): Promise<void>;
  selectOpenGraph(graph: string): Promise<void>;
  refresh(): Promise<void>;
};

export class GraphGuard implements GraphGuardPort {
  readonly ttlMs: number;
  #graph: string | null;
  #serverList: () => Promise<{ ok: boolean; json: unknown }>;
  #okUntil = 0;
  #moved: ((graph: string) => void)[] = [];
  #used: Set<string>;
  #stopWorker: ((graph: string) => Promise<unknown>) | undefined;

  constructor(options: { graph: string | null; serverList: () => Promise<{ ok: boolean; json: unknown }>; ttlMs?: number; stopWorker?: (graph: string) => Promise<unknown> }) {
    this.#graph = options.graph;
    this.#serverList = options.serverList;
    this.ttlMs = options.ttlMs ?? 10_000;
    this.#used = new Set(options.graph === null ? [] : [options.graph]);
    this.#stopWorker = options.stopWorker;
  }

  get graph(): string | null {
    return this.#graph;
  }

  onMove(listener: (graph: string) => void): void {
    this.#moved.push(listener);
  }

  async #openGraphNames(): Promise<{ ok: boolean; names: string[] }> {
    const serverListResult = await this.#serverList();
    const serverData = (serverListResult.json as { data?: { servers?: unknown } } | null)?.data?.servers;
    const servers = (Array.isArray(serverData) ? serverData : []) as { graph?: unknown; 'owner-source'?: unknown }[];
    for (const server of servers) {
      if (server['owner-source'] === 'cli' && typeof server.graph === 'string' && this.#used.has(server.graph)) await this.#stopWorker?.(server.graph).catch(() => undefined);
    }
    return {
      ok: serverListResult.ok,
      names: servers.filter((server) => server['owner-source'] === 'electron' && typeof server.graph === 'string').map((server) => server.graph as string),
    };
  }

  #moveTo(graph: string): void {
    if (this.#graph === graph) return;
    this.#graph = graph;
    this.#used.add(graph);
    for (const listener of this.#moved) listener(graph);
  }

  async ensure(): Promise<void> {
    if (this.#graph === null) throw new GraphError('no-graph', 'Set "graph" in config.json (use your sandbox graph while testing).');
    if (Date.now() < this.#okUntil) return;
    const openGraphs = await this.#openGraphNames();
    const nextGraph = openGraphs.names[0];
    if (!openGraphs.ok || nextGraph === undefined) {
      throw new GraphError('graph-not-open', `Open the graph "${this.#graph}" in Logseq first. The bridge only reads graphs the app has open.`);
    }
    if (!openGraphs.names.includes(this.#graph)) this.#moveTo(nextGraph);
    this.#okUntil = Date.now() + this.ttlMs;
  }

  /**
   * Pins one plugin-originated request to the exact graph already served by the app. This avoids
   * choosing an unrelated first server when two Logseq windows/builds are open, and never starts
   * a CLI-owned graph worker.
   */
  async selectOpenGraph(graph: string): Promise<void> {
    if (graph.trim() === '') throw new GraphError('bad-graph', 'invalid active graph');
    const openGraphs = await this.#openGraphNames();
    if (!openGraphs.ok || !openGraphs.names.includes(graph)) throw new GraphError('graph-not-open', 'the requested Logseq graph is not open in the app');
    this.#moveTo(graph);
    this.#okUntil = Date.now() + this.ttlMs;
  }

  /** Looks now, instead of trusting the last look. */
  async refresh(): Promise<void> {
    this.#okUntil = 0;
    await this.ensure();
  }
}
