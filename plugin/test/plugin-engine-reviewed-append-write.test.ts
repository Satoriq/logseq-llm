import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuditEntry } from '../../core/src/contracts/audit.ts';
import type { ApprovalRequest, ApprovalResponse, ApprovalView } from '../../core/src/contracts/approval.ts';
import type { GraphPort } from '../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../../core/src/graph/graph-entities.ts';
import { Policy } from '../src/engine/privacy/index.ts';
import { pluginEngineReviewedAppendWriteTool } from '../src/engine/reviewed-append-write/index.ts';
import { PluginEngineSdkInsertWriter } from '../src/engine/sdk-insert-writer/index.ts';
import type { SdkInsertOptions } from '../src/engine/sdk-insert-writer/index.ts';
import type { ToolContext } from '../src/engine/tool-runner/index.ts';

const uuidOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PAGE = uuidOf(9);
const PARENT = uuidOf(1);
const CREATED = [uuidOf(101), uuidOf(102)];

function node(overrides: Partial<GNode> = {}): GNode {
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

function view(request: ApprovalRequest): ApprovalView {
  return { ...request, id: 'approval-1', chatId: 'native-chat-1', turnId: 'turn-1', createdAt: 1 };
}

const reject: Pick<ApprovalResponse, 'decision'> = { decision: { decision: 'reject', reason: 'user' } };
const apply: Pick<ApprovalResponse, 'decision'> = { decision: { decision: 'apply', reason: 'user' } };

/**
 * Page "Public page" (id 9): blocks Intro (2), Target (1) with children C1 (3)
 * and C2 (4), and Outro (5). A tag "idea" exists.
 */
function fixture(
  options: { privateOnSecondRead?: boolean; handles?: boolean; targetTags?: GNode['tags']; policy?: Policy } = {},
) {
  let reads = 0;
  let graphChecks = 0;
  const inserted: Array<{ anchor: string; options: SdkInsertOptions; batch: unknown }> = [];
  const requests: ApprovalRequest[] = [];
  const resolved: Array<{ outcome: string; detail: string }> = [];
  const audit: AuditEntry[] = [];
  const page = node({ id: 9, uuid: PAGE, title: 'Public page', name: 'public page' });
  const block = (id: number, title: string, parentId: number, order: string, extra: Partial<GNode> = {}) =>
    node({ id, uuid: uuidOf(id), title, pageId: 9, parentId, order, parent: parentId === 9 ? page : null, ...extra });
  const target = block(1, 'Target', 9, 'b', { tags: options.targetTags ?? [] });
  const privateTarget = block(1, 'Target', 9, 'b', {
    tags: [{ id: 20, title: 'private', ident: null }] as GNode['tags'],
  });
  const blocks = [
    block(2, 'Intro', 9, 'a'),
    target,
    block(3, 'C1', 1, 'a', { parent: target }),
    block(4, 'C2', 1, 'b', { parent: target }),
    block(5, 'Outro', 9, 'c'),
  ];
  const idea = node({ id: 30, uuid: uuidOf(30), title: 'idea', name: 'idea', ident: 'user.class/idea-x' });
  const reader = {
    async byUuids(uuids: readonly string[]): Promise<GNode[]> {
      reads += 1;
      if (uuids[0] === PAGE) return [page];
      return options.privateOnSecondRead && reads > 1 ? [privateTarget] : [target];
    },
    async pageByTitle(title: string): Promise<GNode | null> {
      return [page, idea].find((candidate) => candidate.title.toLowerCase() === title.toLowerCase()) ?? null;
    },
    async pageBlocks(): Promise<GNode[]> {
      return blocks;
    },
    async byIds(ids: readonly number[]): Promise<GNode[]> {
      return blocks.filter((candidate) => ids.includes(candidate.id));
    },
  } as unknown as GraphPort<GNode, PropertyInfo>;
  const ensureGraph = async (): Promise<void> => {
    graphChecks += 1;
  };
  const writer = new PluginEngineSdkInsertWriter({
    ensureGraph,
    editor: {
      insertBatchBlock: async (anchor, batch, insertOptions) => {
        inserted.push({ anchor, options: insertOptions, batch });
        return CREATED.map((uuid) => ({ uuid }));
      },
    },
  });
  const tool = pluginEngineReviewedAppendWriteTool({
    reader,
    policy: options.policy ?? new Policy({ deny: [], allow: [] }),
    ensureGraph,
    writer,
    audit: { record: async (entry) => audit.push(entry) },
    ...(options.handles
      ? {
          resolveParentRef: (reference: string) => {
            if (reference !== 'b1') throw new Error('unknown append handle');
            return PARENT;
          },
        }
      : {}),
  });
  const context = (
    response: Pick<ApprovalResponse, 'decision'>,
    locality: 'local' | 'cloud' = 'cloud',
  ): ToolContext => ({
    locality,
    chatId: 'native-chat-1',
    turnId: 'turn-1',
    approve: async (request) => {
      requests.push(request);
      return { view: view(request), ...response };
    },
    resolved: (_approval, outcome, detail) => resolved.push({ outcome, detail }),
  });
  return { tool, context, inserted, requests, resolved, audit, reads: () => reads, graphChecks: () => graphChecks };
}

test('the native add-blocks tool previews the outline and records a rejection without writing', async () => {
  const actual = fixture();
  const result = await actual.tool.run(
    { parent_uuid: PARENT, markdown: '- Parent\n  - Child' },
    actual.context(reject),
  );
  assert.match(result.text, /rejected/);
  assert.deepEqual(actual.inserted, []);
  assert.equal(actual.reads(), 1);
  assert.deepEqual(actual.requests, [
    {
      tool: 'append_blocks',
      title: 'Add 2 blocks?',
      target: 'at the end of the selected block on page "Public page"',
      body: { kind: 'blocks', text: '- Parent\n  - Child' },
      warnings: [],
      alwaysAsk: true,
    },
  ]);
  assert.deepEqual(actual.resolved, [{ outcome: 'rejected', detail: 'user' }]);
  assert.deepEqual(actual.audit, [
    {
      kind: 'write',
      chatId: 'native-chat-1',
      turnId: 'turn-1',
      tool: 'append_blocks',
      outcome: 'rejected',
      targetUuids: [PARENT],
      locality: 'cloud',
    },
  ]);
});

test('the selected add-blocks shape accepts only an opaque current-turn parent reference', async () => {
  const actual = fixture({ handles: true });
  assert.deepEqual((actual.tool.inputSchema.properties as Record<string, unknown>).parent_ref, {
    type: 'string',
    description: 'Opaque append reference from get_page in this same turn',
  });
  await actual.tool.run({ parent_ref: 'b1', markdown: '- Safe' }, actual.context(reject));
  await assert.rejects(
    () => actual.tool.run({ parent_uuid: PARENT, markdown: '- Safe' }, actual.context(reject)),
    /parent_uuid.*not supported/,
  );
  assert.deepEqual(actual.inserted, []);
});

test('every position lands through a verified call, with last-child after the existing children', async () => {
  const placements: Record<string, { anchor: string; options: SdkInsertOptions; target: string }> = {};
  for (const position of ['last-child', 'first-child', 'before', 'after'] as const) {
    const actual = fixture();
    const result = await actual.tool.run(
      { parent_uuid: PARENT, markdown: '- New\n- Two', position },
      actual.context(apply),
    );
    assert.equal(result.text, 'Applied: added 2 blocks.');
    placements[position] = { ...actual.inserted[0]!, target: actual.requests[0]!.target } as never;
  }
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(placements).map(([position, placement]) => [
        position,
        [placement.anchor, placement.options, placement.target],
      ]),
    ),
    {
      'last-child': [uuidOf(4), { sibling: true }, 'at the end of the selected block on page "Public page"'],
      'first-child': [PARENT, { sibling: false }, 'first under the selected block on page "Public page"'],
      before: [PARENT, { sibling: true, before: true }, 'before the selected block on page "Public page"'],
      after: [PARENT, { sibling: true }, 'after the selected block on page "Public page"'],
    },
  );
});

test('a page target goes to its end (after the last top-level block) or its top, never beside it', async () => {
  const end = fixture();
  await end.tool.run({ page: 'Public page', markdown: '- New' }, end.context(apply));
  assert.deepEqual(
    [end.inserted[0]?.anchor, end.inserted[0]?.options, end.requests[0]?.target],
    [uuidOf(5), { sibling: true }, 'page "Public page", at the end'],
  );
  const top = fixture();
  await top.tool.run({ page: 'Public page', markdown: '- New', position: 'first-child' }, top.context(apply));
  assert.deepEqual(
    [top.inserted[0]?.anchor, top.inserted[0]?.options, top.requests[0]?.target],
    [PAGE, { sibling: false }, 'page "Public page", at the top'],
  );
  const beside = fixture();
  await assert.rejects(
    () => beside.tool.run({ page: 'Public page', markdown: '- New', position: 'after' }, beside.context(apply)),
    /need a block reference/,
  );
  await assert.rejects(
    () => beside.tool.run({ parent_uuid: PARENT, markdown: '- New', position: 'inside' }, beside.context(apply)),
    /"position" must be/,
  );
  assert.deepEqual(beside.inserted, []);
});

test('new blocks may use links and tags; the card names new pages and tags, and unsafe text is refused', async () => {
  const actual = fixture();
  await actual.tool.run(
    { parent_uuid: PARENT, markdown: '- Plan for [[Launch Notes]] #idea\n  - next step #fresh' },
    actual.context(apply),
  );
  assert.deepEqual(actual.requests[0]?.warnings, ['Creates a new tag #fresh.', 'Creates a new page "Launch Notes".']);
  for (const [markdown, pattern] of [
    ['- Keep [hidden]', /privacy settings hide/],
    ['- {{query (todo now)}}', /Macros/],
    [`- see ((${uuidOf(3)}))`, /Block references/],
  ] as const) {
    const refused = fixture();
    await assert.rejects(() => refused.tool.run({ parent_uuid: PARENT, markdown }, refused.context(apply)), pattern);
    assert.deepEqual(refused.inserted, []);
  }
});

test('blocks placed beside a local-only block are flagged as not private', async () => {
  const actual = fixture({ targetTags: [{ id: 20, title: 'private', ident: null }] as GNode['tags'] });
  await actual.tool.run(
    { parent_uuid: PARENT, markdown: '- Summary', position: 'after' },
    actual.context(apply, 'local'),
  );
  assert.deepEqual(actual.requests[0]?.warnings, [
    'These blocks go beside, not inside, a block only local models can read, so they will not be private.',
  ]);
  const inside = fixture({ targetTags: [{ id: 20, title: 'private', ident: null }] as GNode['tags'] });
  await inside.tool.run({ parent_uuid: PARENT, markdown: '- Summary' }, inside.context(apply, 'local'));
  assert.deepEqual(inside.requests[0]?.warnings, [], "children inherit the block's privacy");
});

test('the native add-blocks tool rechecks visibility, inserts only after approval, and records all touched UUIDs', async () => {
  const actual = fixture();
  const result = await actual.tool.run({ parent_uuid: PARENT, markdown: '- Parent\n  - Child' }, actual.context(apply));
  assert.equal(result.text, 'Applied: added 2 blocks.');
  assert.equal(actual.inserted.length, 1);
  assert.equal(actual.reads(), 2);
  assert.equal(actual.graphChecks(), 3, 'target preflight, target recheck, and writer guard');
  assert.deepEqual(actual.resolved, [{ outcome: 'applied', detail: '2 blocks' }]);
  assert.deepEqual(actual.audit, [
    {
      kind: 'write',
      chatId: 'native-chat-1',
      turnId: 'turn-1',
      tool: 'append_blocks',
      outcome: 'applied',
      targetUuids: [PARENT, ...CREATED],
      locality: 'cloud',
    },
  ]);
});

test('the native add-blocks tool fails closed for stale privacy and aborts', async () => {
  const stale = fixture({ privateOnSecondRead: true });
  const staleResult = await stale.tool.run({ parent_uuid: PARENT, markdown: '- Safe' }, stale.context(apply));
  assert.match(staleResult.text, /target page or block is unavailable/);
  assert.deepEqual(stale.inserted, []);
  assert.deepEqual(stale.resolved, [{ outcome: 'failed', detail: 'The target page or block is unavailable.' }]);

  const aborted = fixture();
  const controller = new AbortController();
  controller.abort();
  const abortResult = await aborted.tool.run(
    { parent_uuid: PARENT, markdown: '- Safe' },
    aborted.context({ decision: { decision: 'apply', signal: controller.signal } }),
  );
  assert.match(abortResult.text, /aborted/);
  assert.deepEqual(aborted.inserted, []);
  assert.deepEqual(aborted.resolved, [{ outcome: 'aborted', detail: 'nothing applied' }]);
});
