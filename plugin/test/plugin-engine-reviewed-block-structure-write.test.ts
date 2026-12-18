import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuditEntry } from '../../core/src/contracts/audit.ts';
import type { ApprovalRequest, ApprovalResponse, ApprovalView } from '../../core/src/contracts/approval.ts';
import type { GraphPort } from '../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../../core/src/graph/graph-entities.ts';
import { Policy } from '../src/engine/privacy/index.ts';
import { pluginEngineReviewedBlockStructureWriteTools } from '../src/engine/reviewed-block-structure-write/index.ts';
import type { ToolContext } from '../src/engine/tool-runner/index.ts';

const FIRST = '00000000-0000-4000-8000-0000000000a1';
const SECOND = '00000000-0000-4000-8000-0000000000b1';
const DESTINATION = '00000000-0000-4000-8000-0000000000c1';

function block(id: number, uuid: string, title: string, overrides: Partial<GNode> = {}): GNode {
  return {
    id,
    uuid,
    title,
    name: null,
    ident: null,
    pageId: 9,
    parentId: 9,
    order: String(id),
    journalDay: null,
    status: null,
    tags: [],
    refs: [],
    props: new Map(),
    properties: [],
    createdAt: null,
    updatedAt: null,
    createdFromProperty: null,
    parent: null,
    ...overrides,
  };
}

function approval(
  request: ApprovalRequest,
  decision: ApprovalResponse['decision'] = { decision: 'apply', reason: 'user' },
): ApprovalResponse {
  return { view: { ...request, id: 'approval-1', chatId: 'chat-1', turnId: 'turn-1', createdAt: 1 }, decision };
}

function fixture() {
  const graphPage = block(9, '00000000-0000-4000-8000-0000000000d1', 'Public page', {
    name: 'public page',
    pageId: null,
    parentId: null,
  });
  const nodes = new Map([
    [FIRST, block(1, FIRST, 'First visible block', { parent: graphPage })],
    [SECOND, block(2, SECOND, 'Second visible block', { parent: graphPage })],
    [DESTINATION, block(3, DESTINATION, 'Destination', { parent: graphPage })],
  ]);
  const extraBlocks: GNode[] = [];
  const removed: string[] = [];
  const moved: Array<[string, string, { before: boolean; children: boolean }]> = [];
  const audit: AuditEntry[] = [];
  const requests: ApprovalRequest[] = [];
  const toolByName = new Map(
    pluginEngineReviewedBlockStructureWriteTools({
      reader: {
        byUuids: async (uuids: string[]) =>
          uuids.map((uuid) => nodes.get(uuid)).filter((node): node is GNode => node !== undefined),
        byIds: async (ids: number[]) =>
          ids.flatMap((id) =>
            id === graphPage.id ? [graphPage] : [...nodes.values(), ...extraBlocks].filter((node) => node.id === id),
          ),
        pageBlocks: async () => [...nodes.values(), ...extraBlocks],
      } as unknown as GraphPort<GNode, PropertyInfo>,
      policy: new Policy({ deny: [], allow: [] }),
      ensureGraph: async () => undefined,
      editor: {
        removeBlock: async (uuid) => void removed.push(uuid),
        moveBlock: async (source, target, options) => void moved.push([source, target, options]),
      },
      audit: { record: async (entry) => audit.push(entry) },
      resolveBlockRef: (reference) =>
        ({ b1: FIRST, b2: SECOND, b3: DESTINATION })[reference] ??
        (() => {
          throw new Error('unknown opaque reference');
        })(),
    }).map((tool) => [tool.name, tool]),
  );
  const context = (decision?: ApprovalResponse['decision']): ToolContext => ({
    locality: 'local',
    chatId: 'chat-1',
    turnId: 'turn-1',
    approve: async (request) => {
      requests.push(request);
      return approval(request, decision);
    },
  });
  return { extraBlocks, pageUuid: graphPage.uuid as string, toolByName, context, removed, moved, audit, requests };
}

test('native block deletion uses opaque handles and waits for a destructive approval card', async () => {
  const actual = fixture();
  const tool = actual.toolByName.get('remove_blocks');
  if (!tool) throw new Error('expected removal tool');
  const result = await tool.run({ block_refs: ['b1', 'b2'] }, actual.context());

  assert.equal(result.text, 'Applied: deleted 2 blocks.');
  assert.deepEqual(actual.removed, [FIRST, SECOND]);
  assert.deepEqual(actual.requests[0], {
    tool: 'remove_blocks',
    title: 'Delete 2 blocks?',
    target: '2 visible blocks and their children',
    body: { kind: 'remove', text: 'First visible block\nSecond visible block' },
    warnings: ['Deleting a block also deletes every child below it.'],
    alwaysAsk: true,
  });
  assert.deepEqual(
    actual.audit.map((entry) => [entry.tool, entry.outcome, entry.targetUuids]),
    [['remove_blocks', 'applied', [FIRST, SECOND]]],
  );
  await assert.rejects(() => tool.run({ block_refs: [FIRST] }, actual.context()), /opaque reference/);
});

test('native block moves recheck visible sources and use only the verified placement calls', async () => {
  const actual = fixture();
  const tool = actual.toolByName.get('move_blocks');
  if (!tool) throw new Error('expected move tool');
  const result = await tool.run(
    { block_refs: ['b1', 'b2'], target_ref: 'b3', position: 'first-child' },
    actual.context(),
  );

  assert.equal(result.text, 'Applied: moved 2 blocks.');
  // Verified host behaviour: first child is { children: true } on the parent;
  // every further block goes directly after the previous one, keeping order.
  assert.deepEqual(actual.moved, [
    [FIRST, DESTINATION, { before: false, children: true }],
    [SECOND, FIRST, { before: false, children: false }],
  ]);
  assert.deepEqual(
    actual.audit.map((entry) => [entry.tool, entry.outcome, entry.targetUuids]),
    [['move_blocks', 'applied', [FIRST, SECOND, DESTINATION]]],
  );
});

test('native structural writes do not execute after a rejection', async () => {
  const actual = fixture();
  const tool = actual.toolByName.get('move_blocks');
  if (!tool) throw new Error('expected move tool');
  const result = await tool.run(
    { block_refs: ['b1'], target_ref: 'b3', position: 'after' },
    actual.context({ decision: 'reject', reason: 'user' }),
  );
  assert.match(result.text, /rejected/);
  assert.equal(actual.requests[0]?.title, 'Move 1 block?');
  assert.deepEqual(actual.moved, []);
  assert.deepEqual(
    actual.audit.map((entry) => [entry.tool, entry.outcome]),
    [['move_blocks', 'rejected']],
  );
});

test('before is placed after the previous real sibling, or first on the page when there is none', async () => {
  const ZERO = '00000000-0000-4000-8000-0000000000e1';
  const first = fixture();
  // Sits between SECOND (order 2) and DESTINATION (order 3).
  first.extraBlocks.push(block(0, ZERO, 'Hidden sibling just before the destination', { order: '2.5' }));
  const move = first.toolByName.get('move_blocks')!;
  await move.run({ block_refs: ['b1'], target_ref: 'b3', position: 'before' }, first.context());
  assert.deepEqual(
    first.moved,
    [[FIRST, ZERO, { before: false, children: false }]],
    'a hidden sibling still counts for the position',
  );

  const second = fixture();
  await second.toolByName
    .get('move_blocks')!
    .run({ block_refs: ['b1', 'b2'], target_ref: 'b3', position: 'before' }, second.context());
  assert.deepEqual(second.moved, [
    [FIRST, second.pageUuid, { before: false, children: true }],
    [SECOND, FIRST, { before: false, children: false }],
  ]);
});

test('last child goes after the existing last child', async () => {
  const CHILD = '00000000-0000-4000-8000-0000000000f1';
  const actual = fixture();
  actual.extraBlocks.push(block(10, CHILD, 'Existing child', { parentId: 3 }));
  await actual.toolByName
    .get('move_blocks')!
    .run({ block_refs: ['b1'], target_ref: 'b3', position: 'last-child' }, actual.context());
  assert.deepEqual(actual.moved, [[FIRST, CHILD, { before: false, children: false }]]);
});
