import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import { chainOf } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode } from '../../../../core/src/graph/graph-entities.ts';
import { plural, truncate } from '../../../../core/src/shared/text-format.ts';

import {
  assertOnlyFields,
  hasMethods,
  hasWritePorts,
  inSteps,
  runReviewedWrite,
  VisibleNotes,
} from '../reviewed-write/index.ts';
import type { ReviewedWrite, ReviewedWritePorts } from '../reviewed-write/index.ts';
import { MOVE_POSITIONS, movePlacement } from './move-placement.ts';
import type { MovePosition, Placement } from './move-placement.ts';
import { ToolInputError } from '../tool-runner/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-runner/index.ts';

const LINE_BREAK_RUN = /[\r\n]+/gu;

const MAX_CARD_LINE_CHARS = 200;
const MAX_BLOCK_REF_CHARS = 64;

const MAX_BLOCKS = 20;

const BLOCK_CHANGED = 'A selected block changed while approval was open. Read it again first.';

const BLOCK_REFERENCES_SCHEMA = { type: 'array', minItems: 1, maxItems: MAX_BLOCKS, items: { type: 'string' } };

export type SdkBlockStructureEditor = {
  removeBlock(uuid: string): Promise<void>;
  moveBlock(sourceUuid: string, targetUuid: string, options: { before: boolean; children: boolean }): Promise<void>;
};

export type PluginEngineReviewedBlockStructureWriteOptions = ReviewedWritePorts & {
  editor: SdkBlockStructureEditor;
  resolveBlockRef(reference: string, context: ToolContext): string;
};

function oneLine(text: string): string {
  const normalized = text.replace(LINE_BREAK_RUN, ' ').trim();
  return truncate(normalized, MAX_CARD_LINE_CHARS);
}

function uuidsOf(nodes: readonly GNode[]): string[] {
  return nodes.flatMap((node) => (node.uuid ? [node.uuid] : []));
}

/** Blocks that are not inside another selected block: changing a block takes its children along. */
function outermost(nodes: readonly GNode[]): GNode[] {
  const ids = new Set(nodes.map((node) => node.id));
  return nodes.filter((node) => !chainOf(node).some((ancestor) => ids.has(ancestor.id)));
}

function movePosition(value: unknown): MovePosition {
  const position = MOVE_POSITIONS.find((candidate) => candidate === value);
  if (!position) throw new ToolInputError('"position" must be before, after, first-child, or last-child');

  return position;
}

function blockList(nodes: readonly GNode[]): string {
  return nodes.map((node) => oneLine(node.title)).join('\n');
}

class BlockStructureWrites {
  readonly #options: PluginEngineReviewedBlockStructureWriteOptions;
  readonly #notes: VisibleNotes;

  constructor(options: PluginEngineReviewedBlockStructureWriteOptions) {
    this.#options = options;
    this.#notes = new VisibleNotes(options);
  }

  async remove(args: Record<string, unknown>, context: ToolContext): Promise<ToolOutput> {
    assertOnlyFields(args, ['block_refs'], () => 'native remove_blocks only accepts "block_refs"');
    const selected = await this.#selected(args.block_refs, context);
    return runReviewedWrite(context, this.#options.audit, {
      tool: 'remove_blocks',
      noun: 'deletion',
      card: {
        title: `Delete ${selected.length} ${plural(selected.length, 'block')}?`,
        target:
          selected.length === 1
            ? 'one visible block and its children'
            : `${selected.length} visible blocks and their children`,
        body: { kind: 'remove', text: blockList(selected) },
        warnings: ['Deleting a block also deletes every child below it.'],
      },
      targetUuids: uuidsOf(selected),
      ...inSteps(selected, { noun: 'deletion', done: 'deleted', unit: 'block' }, async (node) => {
        if (!node.uuid) throw new ToolInputError('A selected block cannot be safely deleted.');

        this.#assertUnchanged(node, await this.#target(node.uuid, context));
        await this.#options.editor.removeBlock(node.uuid);
      }),
    });
  }

  async move(args: Record<string, unknown>, context: ToolContext): Promise<ToolOutput> {
    assertOnlyFields(
      args,
      ['block_refs', 'target_ref', 'position'],
      () => 'native move_blocks accepts only block_refs, target_ref, and position',
    );
    const selected = await this.#selected(args.block_refs, context);
    const destination = await this.#destination(args.target_ref, context);
    const position = movePosition(args.position);
    const movedIds = new Set(selected.map((node) => node.id));

    if ([destination, ...chainOf(destination)].some((node) => movedIds.has(node.id))) {
      throw new ToolInputError('A block cannot be moved into itself or one of its children.');
    }

    return runReviewedWrite(context, this.#options.audit, {
      tool: 'move_blocks',
      noun: 'move',
      card: {
        title: `Move ${selected.length} ${plural(selected.length, 'block')}?`,
        target: `the visible destination block, ${position.replace('-', ' ')}`,
        body: { kind: 'text', text: blockList(selected) },
        warnings: [],
      },
      targetUuids: uuidsOf([...selected, destination]),
      ...this.#moveSteps(selected, { block: destination, position, movedIds }, context),
    });
  }

  /**
   * Placement comes from the live outline after approval, so a sibling added
   * meanwhile is respected. Each later block follows the previous one.
   */
  #moveSteps(
    selected: readonly GNode[],
    destination: { block: GNode; position: MovePosition; movedIds: ReadonlySet<number> },
    context: ToolContext,
  ): Required<Pick<ReviewedWrite, 'apply' | 'refused'>> {
    let placement: Placement | null = null;
    const steps = inSteps(selected, { noun: 'move', done: 'moved', unit: 'block' }, async (node) => {
      if (!node.uuid || !destination.block.uuid || !placement) {
        throw new ToolInputError('A selected block cannot be safely moved.');
      }

      const [current, currentDestination] = await Promise.all([
        this.#target(node.uuid, context),
        this.#target(destination.block.uuid, context),
      ]);
      this.#assertUnchanged(node, current);
      if (currentDestination.id !== destination.block.id) throw new ToolInputError(BLOCK_CHANGED);

      await this.#options.editor.moveBlock(node.uuid, placement.uuid, {
        before: false,
        children: placement.kind === 'first-child',
      });
      placement = { kind: 'after', uuid: node.uuid };
    });
    return {
      ...steps,
      apply: async (change) => {
        placement = await movePlacement(this.#options.reader, destination);
        return steps.apply(change);
      },
    };
  }

  async #target(uuid: string, context: ToolContext): Promise<GNode> {
    await this.#options.ensureGraph();
    const node = await this.#notes.block(uuid, context.locality);
    if (!node) throw new ToolInputError('A selected block is unavailable. Read it again first.');

    return node;
  }

  #assertUnchanged(approved: GNode, current: GNode): void {
    if (current.id !== approved.id || current.title !== approved.title) throw new ToolInputError(BLOCK_CHANGED);
  }

  async #selected(references: unknown, context: ToolContext): Promise<GNode[]> {
    if (!Array.isArray(references) || references.length === 0 || references.length > MAX_BLOCKS) {
      throw new ToolInputError(`"block_refs" must contain 1 to ${MAX_BLOCKS} opaque block references`);
    }

    const uuids = references.map((reference) => {
      if (typeof reference !== 'string' || reference.length > MAX_BLOCK_REF_CHARS) {
        throw new ToolInputError('"block_refs" must contain opaque block references');
      }

      return this.#options.resolveBlockRef(reference, context).toLowerCase();
    });
    return outermost(await Promise.all([...new Set(uuids)].map((uuid) => this.#target(uuid, context))));
  }

  async #destination(reference: unknown, context: ToolContext): Promise<GNode> {
    if (typeof reference !== 'string' || reference.length > MAX_BLOCK_REF_CHARS) {
      throw new ToolInputError('"target_ref" must be an opaque block reference');
    }

    return this.#target(this.#options.resolveBlockRef(reference, context), context);
  }
}

/** SDK-backed destructive/move tools restricted to opaque visible block references. */
export function pluginEngineReviewedBlockStructureWriteTools(
  options: PluginEngineReviewedBlockStructureWriteOptions,
): ToolDef[] {
  if (
    !hasWritePorts(options) ||
    !hasMethods(options.editor, ['removeBlock', 'moveBlock']) ||
    !hasMethods(options, ['resolveBlockRef'])
  ) {
    throw new Error(
      'plugin-engine reviewed block structure writes require reader, policy, graph guard, SDK editor, audit, and block references',
    );
  }

  const writes = new BlockStructureWrites(options);

  return [
    {
      name: 'remove_blocks',
      kind: 'write',
      chatOnly: true,
      description:
        'Propose deleting visible blocks and their children. Use only opaque block references from this turn. The user must approve it.',
      inputSchema: objectInput({ block_refs: BLOCK_REFERENCES_SCHEMA }, ['block_refs']),
      label: () => 'proposing block deletion',
      run: (args, context) => writes.remove(args, context),
    },
    {
      name: 'move_blocks',
      kind: 'write',
      chatOnly: true,
      description:
        'Propose moving visible blocks relative to another visible block from this turn. The user must approve it.',
      inputSchema: objectInput(
        {
          block_refs: BLOCK_REFERENCES_SCHEMA,
          target_ref: { type: 'string' },
          position: { type: 'string', enum: [...MOVE_POSITIONS] },
        },
        ['block_refs', 'target_ref', 'position'],
      ),
      label: () => 'proposing a block move',
      run: (args, context) => writes.move(args, context),
    },
  ];
}
