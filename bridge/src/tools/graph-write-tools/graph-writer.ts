import { cliMessage, resultIds } from '../cli-result-utils.ts';
import type { CliRequest, CliResult } from '../logseq-cli/index.ts';
import { ToolInputError } from '../tool-contracts/index.ts';
import type { WriteToolDeps } from './types.ts';

/** Runs approved CLI writes in one graph. */
export class GraphWriter {
  readonly dependencies: WriteToolDeps;
  readonly graph: string;
  onWritten?: (ids: number[]) => void;

  constructor(dependencies: WriteToolDeps, graph: string) {
    this.dependencies = dependencies;
    this.graph = graph;
  }

  /** A writer for the open graph, refused unless the user allows writes there. */
  static forOpenGraph(dependencies: WriteToolDeps): GraphWriter {
    const { graph, writeGraphs } = dependencies;
    if (graph === null) throw new ToolInputError('Writes are turned off (no graph configured).');

    if (!writeGraphs.includes(graph)) {
      throw new ToolInputError(
        `Writes are turned off for the graph "${graph}". The user can allow them in the plugin settings, under Privacy rules.`,
      );
    }

    return new GraphWriter(dependencies, graph);
  }

  run(command: CliRequest['command'], options: CliRequest['options']): Promise<CliResult> {
    return this.dependencies.run({ command, graph: this.graph, allowWrite: true, ...(options ? { options } : {}) });
  }

  /** Runs the command and throws Logseq's own message, after `failurePrefix`, when it's refused. */
  async apply(command: CliRequest['command'], options: CliRequest['options'], failurePrefix = ''): Promise<CliResult> {
    const cliResult = await this.run(command, options);
    if (!cliResult.ok) throw new Error(`${failurePrefix}${cliMessage(cliResult)}`);

    this.onWritten?.(resultIds(cliResult.json));
    return cliResult;
  }

  async uuidsOf(ids: number[]): Promise<string[]> {
    if (ids.length === 0) return [];

    return (await this.dependencies.reader.byIds(ids))
      .map((node) => node.uuid)
      .filter((uuid): uuid is string => uuid !== null);
  }

  /** The uuids of what a create or update command reported. */
  resultUuids(cliResult: CliResult): Promise<string[]> {
    return this.uuidsOf(resultIds(cliResult.json));
  }
}
