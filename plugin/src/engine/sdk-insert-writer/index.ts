import { isUuid } from '../../../../core/src/shared/guards.ts';
import { normalizeOutline } from '../../../../core/src/tools/graph-write-text.ts';
import { ToolInputError } from '../../../../core/src/tools/tool-contracts.ts';
import type {
  PluginEngineSdkAppendPlan,
  PluginEngineSdkInsertWriterOptions,
  SdkBatchBlock,
  SdkInsertOptions,
  SdkInsertPlacement,
} from './types.ts';

const OUTLINE_LINE = /^( *)(?:- )(.*)$/u;

const INDENT_SPACES = 2;

export type {
  PluginEngineSdkAppendPlan,
  PluginEngineSdkInsertWriterOptions,
  SdkBatchBlock,
  SdkInsertBatchEditor,
  SdkInsertedBlock,
  SdkInsertOptions,
  SdkInsertPlacement,
} from './types.ts';

function abortError(): Error {
  const error = new Error('The request was aborted.');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortError();
}

function parseOutlineLine(line: string): { depth: number; content: string } {
  const match = OUTLINE_LINE.exec(line);
  if (!match) throw new ToolInputError('native batch inserts currently accept only "- block" outline lines');

  const [, indent = '', content = ''] = match;

  if (indent.length % INDENT_SPACES !== 0) {
    throw new ToolInputError('native batch insert indentation must use two spaces per level');
  }

  if (content.trim() === '') throw new ToolInputError('native batch inserts cannot contain an empty block');

  return { depth: indent.length / INDENT_SPACES, content };
}

function toBatch(markdown: string): SdkBatchBlock[] {
  const roots: SdkBatchBlock[] = [];
  /** The children list each depth currently adds to; blocks may only go one level deeper at a time. */
  let openLists = [roots];

  for (const line of markdown.split('\n')) {
    const { depth, content } = parseOutlineLine(line);
    const siblings = openLists[depth];
    if (!siblings) throw new ToolInputError('native batch insert outlines cannot skip indentation levels');

    const children: SdkBatchBlock[] = [];
    siblings.push({ content, children });
    openLists = [...openLists.slice(0, depth + 1), children];
  }

  return roots;
}

function assertTargetUuid(value: string): void {
  if (!isUuid(value)) throw new ToolInputError('native batch insert needs a valid target UUID');
}

/** Only the three verified calls reach Logseq (see SdkInsertOptions). */
function verifiedOptions(options: SdkInsertOptions): SdkInsertOptions {
  const keys = Object.keys(options ?? {})
    .sort()
    .join(',');
  const before = (options as { before?: unknown }).before;
  if (keys === 'sibling' && options.sibling === false) return Object.freeze({ sibling: false });
  if (keys === 'sibling' && options.sibling === true) return Object.freeze({ sibling: true });

  if (keys === 'before,sibling' && options.sibling === true && before === true) {
    return Object.freeze({ sibling: true, before: true });
  }

  throw new ToolInputError('native batch insert accepts only the placements verified on Logseq DB');
}

function freezeBatch(batch: SdkBatchBlock[]): readonly SdkBatchBlock[] {
  for (const block of batch) {
    if (block.children) Object.freeze(block.children);
    if (block.children) freezeBatch(block.children as SdkBatchBlock[]);

    Object.freeze(block);
  }

  return Object.freeze(batch);
}

/**
 * Converts a strict proposal outline to Logseq's batch shape and inserts it
 * with one verified call. Content rules (privacy, links, tags), the card,
 * audit and choosing the anchor belong to the tool that composes it.
 */
export class PluginEngineSdkInsertWriter {
  readonly #options: PluginEngineSdkInsertWriterOptions;
  readonly #plans = new WeakSet<PluginEngineSdkAppendPlan>();

  constructor(options: PluginEngineSdkInsertWriterOptions) {
    if (
      !options ||
      !options.editor ||
      typeof options.editor.insertBatchBlock !== 'function' ||
      typeof options.ensureGraph !== 'function'
    ) {
      throw new Error('plugin-engine SDK insert writer requires an editor port and graph guard');
    }

    this.#options = options;
  }

  plan(targetUuid: string, markdownInput: string): PluginEngineSdkAppendPlan {
    assertTargetUuid(targetUuid);
    const { markdown, blocks } = normalizeOutline(markdownInput);
    const batch = toBatch(markdown);

    if (batch.length === 0 || batch.length > blocks) {
      throw new ToolInputError('native batch insert could not form a block outline');
    }

    const plan = Object.freeze({ targetUuid: targetUuid.toLowerCase(), markdown, blocks, batch: freezeBatch(batch) });
    this.#plans.add(plan);
    return plan;
  }

  async insert(
    plan: PluginEngineSdkAppendPlan,
    placement: SdkInsertPlacement,
    signal?: AbortSignal,
  ): Promise<string[]> {
    if (!this.#plans.has(plan)) throw new ToolInputError('native batch insert plan must be created by this writer');

    assertTargetUuid(plan.targetUuid);
    assertTargetUuid(placement?.anchor);
    const options = verifiedOptions(placement.options);

    if (
      !Array.isArray(plan.batch) ||
      plan.batch.length === 0 ||
      !Number.isSafeInteger(plan.blocks) ||
      plan.blocks < plan.batch.length
    ) {
      throw new ToolInputError('native batch insert plan is invalid');
    }

    throwIfAborted(signal);
    await this.#options.ensureGraph();
    throwIfAborted(signal);
    const created = await this.#options.editor.insertBatchBlock(placement.anchor.toLowerCase(), plan.batch, options);

    if (!Array.isArray(created) || created.length !== plan.blocks) {
      throw new Error('Logseq did not confirm every inserted block');
    }

    const uuids = created.map((block: { uuid?: unknown } | null) => block?.uuid);

    if (uuids.some((uuid) => typeof uuid !== 'string' || !isUuid(uuid))) {
      throw new Error('Logseq returned an invalid inserted block UUID');
    }

    return (uuids as string[]).map((uuid) => uuid.toLowerCase());
  }
}
