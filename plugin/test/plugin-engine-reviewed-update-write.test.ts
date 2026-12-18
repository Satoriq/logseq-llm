import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuditEntry } from '../../core/src/contracts/audit.ts';
import type { ApprovalRequest, ApprovalResponse, ApprovalView } from '../../core/src/contracts/approval.ts';
import type { GraphPort } from '../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo, Ref } from '../../core/src/graph/graph-entities.ts';
import { policyLevelsFromPills } from '../../core/src/policy/privacy-levels.ts';
import { Policy } from '../src/engine/privacy/index.ts';
import { pluginEngineReviewedUpdateWriteTool } from '../src/engine/reviewed-update-write/index.ts';
import type { ToolContext } from '../src/engine/tool-runner/index.ts';

const UUID = '00000000-0000-4000-8000-0000000000a1';
const uuidOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function base(overrides: Partial<GNode> = {}): GNode {
  return {
    id: 0,
    uuid: null,
    title: '',
    name: null,
    ident: null,
    pageId: null,
    parentId: null,
    order: '0',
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

const PUBLIC_PAGE = base({ id: 9, title: 'Public', name: 'public' });

function block(overrides: Partial<GNode> = {}): GNode {
  return base({ id: 1, uuid: UUID, title: 'Before', pageId: 9, parentId: 9, parent: PUBLIC_PAGE, ...overrides });
}

/** Pages by lower-case title; a tag is a page whose ident is a class. */
function graph(target: GNode, pages: GNode[] = []) {
  let reads = 0;
  const reader = {
    async byUuids(): Promise<GNode[]> {
      reads += 1;
      return [target];
    },
    async byIds(ids: readonly number[]): Promise<GNode[]> {
      return ids.flatMap((id) => pages.filter((page) => page.id === id));
    },
    async pageByTitle(title: string): Promise<GNode | null> {
      return pages.find((page) => page.title.toLowerCase() === title.toLowerCase()) ?? null;
    },
  } as unknown as GraphPort<GNode, PropertyInfo>;
  return { reader, reads: () => reads };
}

function approval(request: ApprovalRequest): ApprovalResponse {
  const view: ApprovalView = { ...request, id: 'approval-1', chatId: 'chat-1', turnId: 'turn-1', createdAt: 1 };
  return { view, decision: { decision: 'apply', reason: 'user' } };
}

function setup(
  target: GNode,
  pages: GNode[] = [],
  policy = new Policy({ deny: [], allow: [] }),
  locality: 'local' | 'cloud' = 'local',
) {
  const updates: Array<[string, string]> = [];
  const audit: AuditEntry[] = [];
  const resolutions: Array<[string, string]> = [];
  const cards: ApprovalRequest[] = [];
  const { reader, reads } = graph(target, pages);
  const tool = pluginEngineReviewedUpdateWriteTool({
    reader,
    policy,
    ensureGraph: async () => undefined,
    editor: { updateBlock: async (uuid, text) => void updates.push([uuid, text]) },
    audit: { record: async (entry) => audit.push(entry) },
    resolveBlockRef: (reference) => {
      if (reference !== 'b1') throw new Error('unexpected raw block identifier');
      return UUID;
    },
  });
  const context: ToolContext = {
    locality,
    chatId: 'chat-1',
    turnId: 'turn-1',
    approve: async (request) => {
      cards.push(request);
      return approval(request);
    },
    resolved: (_view, outcome, detail) => resolutions.push([outcome, detail]),
  };
  return { tool, context, updates, audit, resolutions, cards, reads };
}

test('the selected native update tool previews a diff, rechecks the block, and edits only an opaque handle target', async () => {
  const { tool, context, updates, audit, resolutions, reads } = setup(block());
  const result = await tool.run({ block_ref: 'b1', text: 'After' }, context);
  assert.equal(result.text, 'Applied: updated 1 block.');
  assert.equal(reads(), 2);
  assert.deepEqual(updates, [[UUID, 'After']]);
  assert.deepEqual(resolutions, [['applied', '1 block']]);
  assert.deepEqual(audit, [
    {
      kind: 'write',
      chatId: 'chat-1',
      turnId: 'turn-1',
      tool: 'update_block',
      outcome: 'applied',
      targetUuids: [UUID],
      locality: 'local',
    },
  ]);
  await assert.rejects(() => tool.run({ block_uuid: UUID, text: 'No' }, context), /block_uuid.*not supported/);
});

test('links, tags and several lines are written, and the card names every new page and tag', async () => {
  const alpha = base({ id: 20, uuid: uuidOf(20), title: 'Alpha', name: 'alpha' });
  const project = base({
    id: 21,
    uuid: uuidOf(21),
    title: 'project',
    name: 'project',
    ident: 'user.class/project-abc',
  });
  const projectRef: Ref = { id: 21, title: 'project', uuid: uuidOf(21), isPage: true };
  const target = block({
    title: `Old plan #[[${uuidOf(21)}]]`,
    refs: [projectRef],
    tags: [{ id: 21, title: 'project', ident: 'user.class/project-abc' }] as GNode['tags'],
  });
  const { tool, context, updates, cards } = setup(target, [alpha, project]);
  const text = 'Plan for [[Alpha]] and [[Launch Notes]] #project #fresh\nsecond line with https://example.com';
  assert.equal((await tool.run({ block_ref: 'b1', text }, context)).text, 'Applied: updated 1 block.');
  assert.deepEqual(updates, [[UUID, text]]);
  const card = cards[0]!;
  assert.equal(card.title, 'Edit a block?');
  assert.deepEqual(
    card.body,
    { kind: 'diff', before: 'Old plan #[[project]]', after: text },
    'the card shows titles, not stored UUID links',
  );
  assert.deepEqual(card.warnings, [
    'Contains 1 web link(s): https://example.com',
    'Creates a new tag #fresh.',
    'Creates a new page "Launch Notes".',
  ]);
});

test('privacy and graph-shape rules refuse unsafe text before any card', async () => {
  const policy = new Policy({ deny: [], allow: [] });
  policy.setLevels(policyLevelsFromPills({ local: ['#private'], cloud: ['#public'], none: [] }));
  const plainPage = base({ id: 30, uuid: uuidOf(30), title: 'Reading', name: 'reading' });
  const { tool, context, updates, cards } = setup(block(), [plainPage], policy);
  const refuse = async (text: string, pattern: RegExp) =>
    assert.rejects(() => tool.run({ block_ref: 'b1', text }, context), pattern, text);
  await refuse('Share this #public', /more visible/);
  await refuse('Notes on #reading', /exists but is not a tag/);
  await refuse('Keep [hidden] here', /privacy settings hide/);
  await refuse(`See ((${uuidOf(5)}))`, /Block references/);
  await refuse(`See [[Some block]] (id:${uuidOf(5)})`, /Block references/);
  await refuse('{{query (todo now)}}', /Macros/);
  await refuse('status:: Done', /update_tags_and_properties/);
  await refuse('   ', /empty/);
  assert.deepEqual(updates, []);
  assert.deepEqual(cards, []);
});

test('adding a privacy tag is allowed and explained; dropping one is refused', async () => {
  const privateTag = base({
    id: 40,
    uuid: uuidOf(40),
    title: 'private',
    name: 'private',
    ident: 'user.class/private-x',
  });
  const adding = setup(block(), [privateTag]);
  await adding.tool.run({ block_ref: 'b1', text: 'Salary notes #private' }, adding.context);
  assert.deepEqual(adding.cards[0]?.warnings, [
    'Adds #private, one of your privacy tags: only local models can read this block afterwards.',
  ]);

  const privateRef: Ref = { id: 40, title: 'private', uuid: uuidOf(40), isPage: true };
  const tagged = block({
    title: `Salary #[[${uuidOf(40)}]]`,
    refs: [privateRef],
    tags: [{ id: 40, title: 'private', ident: 'user.class/private-x' }] as GNode['tags'],
  });
  const dropping = setup(tagged, [privateTag]);
  await assert.rejects(
    () => dropping.tool.run({ block_ref: 'b1', text: 'Salary' }, dropping.context),
    /drops #private/,
  );
  assert.equal(
    (await dropping.tool.run({ block_ref: 'b1', text: 'Salary, updated #private' }, dropping.context)).text,
    'Applied: updated 1 block.',
    'keeping the tag is fine',
  );
});

test('a block that links to something hidden, or to another block, is left to the user', async () => {
  const policy = new Policy({ deny: [], allow: [] });
  policy.setLevels(policyLevelsFromPills({ local: ['#private'], cloud: [], none: ['Diary'] }));
  const diary = base({ id: 50, uuid: uuidOf(50), title: 'Diary', name: 'diary' });
  const hiddenLink = setup(
    block({ title: `See [[${uuidOf(50)}]]`, refs: [{ id: 50, title: 'Diary', uuid: uuidOf(50), isPage: true }] }),
    [diary],
    policy,
  );
  await assert.rejects(
    () => hiddenLink.tool.run({ block_ref: 'b1', text: 'See later' }, hiddenLink.context),
    /links to 1 note you can't see/,
  );
  const blockRef = setup(
    block({ title: `See ((${uuidOf(51)}))`, refs: [{ id: 51, title: 'other', uuid: uuidOf(51), isPage: false }] }),
  );
  await assert.rejects(
    () => blockRef.tool.run({ block_ref: 'b1', text: 'See later' }, blockRef.context),
    /block references/,
  );
  assert.deepEqual([...hiddenLink.updates, ...blockRef.updates], []);
});

test('a link to a page the model cannot see is shown on the card', async () => {
  const policy = new Policy({ deny: [], allow: [] });
  policy.setLevels(policyLevelsFromPills({ local: ['#private', 'Diary'], cloud: [], none: [] }));
  const diary = base({ id: 60, uuid: uuidOf(60), title: 'Diary', name: 'diary' });
  const { tool, context, cards } = setup(block(), [diary], policy, 'cloud');
  await tool.run({ block_ref: 'b1', text: 'Move this to [[Diary]]' }, context);
  assert.deepEqual(cards[0]?.warnings, ['Links to "Diary", a page this AI can\'t see.']);
});
