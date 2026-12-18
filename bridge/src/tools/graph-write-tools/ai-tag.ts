import type { GNode } from '../../graph/graph-entities/index.ts';
import { cliMessage } from '../cli-result-utils.ts';
import { ToolInputError } from '../tool-contracts/index.ts';
import { hasTag, tagExists } from './graph-tags.ts';
import type { GraphWriter } from './graph-writer.ts';

// Graph event notifications can echo an untagged @ai reply back to the worker.
const ECHO_WINDOW_MS = 60_000;

/** The tag on the top block of whatever the AI writes. */
export class AiTag {
  readonly title: string;
  readonly #recent = new Map<string, number>();

  wasWritten(graph: string | null, id: number): boolean {
    return (this.#recent.get(`${graph}:${id}`) ?? 0) > Date.now();
  }

  #remember(graph: string, ids: number[]): void {
    const now = Date.now();
    for (const [key, expiry] of this.#recent) {
      if (expiry > now) break;
      this.#recent.delete(key);
    }
    for (const id of ids) {
      const key = `${graph}:${id}`;
      this.#recent.delete(key);
      this.#recent.set(key, now + ECHO_WINDOW_MS);
    }
  }

  readonly #checkedGraphs = new Set<string>();

  constructor(title: string) {
    this.title = title;
  }

  /** It must exist before it's used; in a writable graph the bridge creates it once. */
  async forWrite(writer: GraphWriter): Promise<AiTag | null> {
    if ((await writer.dependencies.aiTagEnabled?.()) === false) {
      writer.onWritten = (ids) => this.#remember(writer.graph, ids);
      return null;
    }
    if (this.#checkedGraphs.has(writer.graph)) return this;

    if (!(await tagExists(writer, this.title))) await this.#create(writer);

    this.#checkedGraphs.add(writer.graph);
    return this;
  }

  async #create(writer: GraphWriter): Promise<void> {
    const cliResult = await writer.run(['upsert', 'tag'], { name: this.title });

    if (!cliResult.ok) {
      throw new ToolInputError(
        `The tag "${this.title}" doesn't exist and couldn't be created (${cliMessage(cliResult)}). The user can create it with: logseq upsert tag --graph="${writer.graph}" --name=${this.title}`,
      );
    }

    void writer.dependencies.audit?.record({
      kind: 'write',
      chatId: 'bridge',
      tool: 'create_ai_tag',
      outcome: 'applied',
    });
  }

  /** True if the block, a parent, or the page already carries the tag. */
  covers(nodes: readonly GNode[]): boolean {
    return nodes.some((node) => hasTag(node.tags, this.title));
  }
}
