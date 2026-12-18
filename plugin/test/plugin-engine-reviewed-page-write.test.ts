import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuditEntry } from '../../core/src/contracts/audit.ts';
import type { ApprovalRequest, ApprovalResponse, ApprovalView } from '../../core/src/contracts/approval.ts';
import type { GraphPort } from '../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../../core/src/graph/graph-entities.ts';
import { policyLevelsFromPills } from '../../core/src/policy/privacy-levels.ts';
import { Policy } from '../src/engine/privacy/index.ts';
import { pluginEngineReviewedPageWriteTools } from '../src/engine/reviewed-page-write/index.ts';
import type { ToolContext } from '../src/engine/tool-runner/index.ts';

const PAGE_UUID = '00000000-0000-4000-8000-0000000000a1';

function page(title = 'Roadmap', overrides: Partial<GNode> = {}): GNode {
  return {
    id: 9,
    uuid: PAGE_UUID,
    title,
    name: title.toLowerCase(),
    ident: null,
    pageId: null,
    parentId: null,
    order: '',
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

function response(
  request: ApprovalRequest,
  decision: ApprovalResponse['decision'] = { decision: 'apply', reason: 'user' },
): ApprovalResponse {
  return { view: { ...request, id: 'approval-1', chatId: 'chat-1', turnId: 'turn-1', createdAt: 1 }, decision };
}

function fixture(existing: Record<string, GNode> = {}, setup: { blocks?: GNode[]; policy?: Policy } = {}) {
  const created: string[] = [];
  const deleted: string[] = [];
  const renamed: Array<[string, string, string]> = [];
  const audit: AuditEntry[] = [];
  const requests: ApprovalRequest[] = [];
  const resolved: Array<[string, string]> = [];
  const reader = {
    pageByTitle: async (title: string) => existing[title.toLowerCase()] ?? null,
    pageBlocksWithChains: async () => setup.blocks ?? [],
  } as unknown as GraphPort<GNode, PropertyInfo>;
  const tools = pluginEngineReviewedPageWriteTools({
    reader,
    policy: setup.policy ?? new Policy({ deny: [], allow: [] }),
    ensureGraph: async () => undefined,
    editor: {
      createPage: async (title) => void created.push(title),
      deletePage: async (title) => void deleted.push(title),
      renamePage: async (oldTitle, newTitle, expectedUuid) => void renamed.push([oldTitle, newTitle, expectedUuid]),
    },
    audit: { record: async (entry) => audit.push(entry) },
  });
  const context = (decision?: ApprovalResponse['decision']): ToolContext => ({
    locality: 'local',
    chatId: 'chat-1',
    turnId: 'turn-1',
    approve: async (request) => {
      requests.push(request);
      return response(request, decision);
    },
    resolved: (_view, outcome, detail) => resolved.push([outcome, detail]),
  });
  return {
    tools: new Map(tools.map((tool) => [tool.name, tool])),
    context,
    created,
    deleted,
    renamed,
    audit,
    requests,
    resolved,
  };
}

test('native page creation is previewed, policy checked, and only reaches the SDK after approval', async () => {
  const actual = fixture();
  const result = await actual.tools.get('create_page')?.run({ title: 'Plan 2027' }, actual.context());

  assert.equal(result?.text, 'Applied: created page "Plan 2027".');
  assert.deepEqual(actual.created, ['Plan 2027']);
  assert.deepEqual(actual.requests, [
    {
      tool: 'create_page',
      title: 'Create a page?',
      target: 'new page',
      body: { kind: 'text', text: 'Plan 2027' },
      warnings: [],
      alwaysAsk: true,
    },
  ]);
  assert.deepEqual(actual.resolved, [['applied', '1 page']]);
  assert.deepEqual(actual.audit, [
    {
      kind: 'write',
      chatId: 'chat-1',
      turnId: 'turn-1',
      tool: 'create_page',
      outcome: 'applied',
      targetUuids: [],
      locality: 'local',
    },
  ]);
});

test('native page rename and deletion retain their separate reviewed SDK actions', async () => {
  const roadmap = page();
  const actual = fixture({ roadmap });
  const renamed = await actual.tools
    .get('rename_page')
    ?.run({ page: 'Roadmap', title: 'Delivery plan' }, actual.context());
  assert.equal(renamed?.text, 'Applied: renamed page "Roadmap" to "Delivery plan".');
  assert.deepEqual(actual.renamed, [['Roadmap', 'Delivery plan', PAGE_UUID]]);

  const rejected = await actual.tools
    .get('remove_pages')
    ?.run({ pages: ['Roadmap'] }, actual.context({ decision: 'reject', reason: 'user' }));
  assert.match(rejected?.text ?? '', /rejected/);
  assert.equal(actual.requests[1]?.title, 'Delete 1 page?');
  assert.deepEqual(actual.deleted, []);
  assert.deepEqual(
    actual.audit.map((entry) => [entry.tool, entry.outcome, entry.targetUuids]),
    [
      ['rename_page', 'applied', [PAGE_UUID]],
      ['remove_pages', 'rejected', [PAGE_UUID]],
    ],
  );
});

test('native page deletion refuses a page that changed while its approval card was open', async () => {
  let reads = 0;
  const changingReader = {
    pageByTitle: async () => {
      reads += 1;
      return reads === 1 ? page() : page('Roadmap', { id: 10 });
    },
  } as unknown as GraphPort<GNode, PropertyInfo>;
  const deleted: string[] = [];
  const tool = pluginEngineReviewedPageWriteTools({
    reader: changingReader,
    policy: new Policy({ deny: [], allow: [] }),
    ensureGraph: async () => undefined,
    editor: {
      createPage: async () => undefined,
      deletePage: async (title) => void deleted.push(title),
      renamePage: async () => undefined,
    },
    audit: { record: async () => undefined },
  }).find((candidate) => candidate.name === 'remove_pages');
  if (!tool) throw new Error('expected page deletion tool');
  const result = await tool.run(
    { pages: ['Roadmap'] },
    {
      locality: 'local',
      chatId: 'chat-1',
      turnId: 'turn-1',
      approve: async (request) => response(request),
    },
  );
  assert.match(result.text, /page changed while approval was open/);
  assert.deepEqual(deleted, []);
});

function levels(pills: { local?: string[]; cloud?: string[]; none?: string[] }): Policy {
  const policy = new Policy({ deny: [], allow: [] });
  policy.setLevels(
    policyLevelsFromPills({ local: pills.local ?? ['#private'], cloud: pills.cloud ?? [], none: pills.none ?? [] }),
  );
  return policy;
}

test('a rename that would make the page or a block more visible, or touch a privacy tag, is refused', async () => {
  const run = async (
    target: GNode,
    title: string,
    setup: { blocks?: GNode[]; policy?: Policy } = {},
    existing: Record<string, GNode> = {},
  ) => {
    const actual = fixture({ [target.title.toLowerCase()]: target, ...existing }, setup);
    const result = actual.tools.get('rename_page')!.run({ page: target.title, title }, actual.context());
    return { result, actual };
  };
  // "Diary" is local-only by a page rule: renaming it would put it in front of cloud models.
  const diary = await run(page('Diary'), 'Daily', { policy: levels({ local: ['#private', 'Diary'] }) });
  await assert.rejects(diary.result, /more visible/);
  // A privacy tag is matched by its title wherever it is used.
  const tagPage = page('private', { ident: 'user.class/private-x' });
  await assert.rejects((await run(tagPage, 'personal')).result, /privacy tag/);
  const toPrivacyName = await run(page('notes', { ident: 'user.class/notes-x' }), 'secret', {
    policy: levels({ local: ['#private', '#secret'] }),
  });
  await assert.rejects(toPrivacyName.result, /privacy tag/);
  // A page holding a block this model can't see.
  const hiddenBlock = page('Roadmap');
  const block = {
    ...page('Hidden', { id: 11, uuid: '00000000-0000-4000-8000-0000000000b1' }),
    pageId: 9,
    parentId: 9,
    parent: hiddenBlock,
    tags: [{ id: 30, title: 'secret', ident: null }],
  } as GNode;
  await assert.rejects(
    (await run(hiddenBlock, 'Delivery', { blocks: [block], policy: levels({ none: ['#secret'] }) })).result,
    /cannot see/,
  );
  await assert.rejects(
    (await run(page('Roadmap'), 'Plan', {}, { plan: page('Plan', { id: 12 }) })).result,
    /already exists/,
  );
  // An ordinary tag can be renamed; the SDK gets the checked UUID.
  const plainTag = await run(page('reading', { ident: 'user.class/reading-x' }), 'reading-list');
  assert.equal((await plainTag.result).text, 'Applied: renamed page "reading" to "reading-list".');
  assert.deepEqual(plainTag.actual.renamed, [['reading', 'reading-list', PAGE_UUID]]);
});
