import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GraphPort } from '../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../../core/src/graph/graph-entities.ts';
import { ToolInputError } from '../src/engine/tool-runner/index.ts';
import { readTools } from '../../core/src/tools/graph-read-tools.ts';
import { Policy } from '../src/engine/privacy/index.ts';

function node(overrides: Partial<GNode> = {}): GNode {
  return {
    id: 1,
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

class FakeGraph {
  graph = 'synthetic';
  readonly page = node({
    id: 1,
    uuid: '00000000-0000-4000-8000-000000000001',
    title: 'Public page',
    name: 'public page',
  });
  readonly secret = node({
    id: 4,
    uuid: '00000000-0000-4000-8000-000000000004',
    title: 'Secret page',
    name: 'secret page',
    tags: [{ id: 8, title: 'private', ident: null }],
  });
  readonly privateBlock = node({
    id: 2,
    uuid: '00000000-0000-4000-8000-000000000002',
    title: 'Private block',
    pageId: 1,
    parentId: 1,
    order: '0',
    tags: [{ id: 8, title: 'private', ident: null }],
    parent: this.page,
  });
  readonly visibleBlock = node({
    id: 3,
    uuid: '00000000-0000-4000-8000-000000000003',
    title: 'Visible [[Secret page]]',
    pageId: 1,
    parentId: 1,
    order: '1',
    refs: [{ id: 4, title: 'Secret page', uuid: '00000000-0000-4000-8000-000000000004', isPage: true }],
    parent: this.page,
  });

  async pageByTitle(title: string): Promise<GNode | null> {
    return title.toLowerCase() === this.page.title.toLowerCase() ? this.page : null;
  }

  async pageBlocks(pageId: number): Promise<GNode[]> {
    return pageId === this.page.id ? [this.privateBlock, this.visibleBlock] : [];
  }

  async byIds(ids: readonly number[]): Promise<GNode[]> {
    return ids.flatMap((id) => (id === this.secret.id ? [this.secret] : []));
  }
}

function namedTool(name: string) {
  let graphChecks = 0;
  const graph = new FakeGraph();
  const tools = readTools({
    reader: graph as unknown as GraphPort<GNode, PropertyInfo>,
    policy: new Policy({ deny: [], allow: [] }),
    ensureGraph: async () => {
      graphChecks += 1;
    },
  });
  const tool = tools.find((candidate) => candidate.name === name);
  assert.ok(tool, `missing ${name}`);
  return { tool, graphChecks: () => graphChecks, tools };
}

test('plugin engine shares the privacy-filtered read-tool catalog without a graph caller', async () => {
  const { tool, graphChecks, tools } = namedTool('get_page');
  const output = await tool.run({ title: 'Public page' }, { locality: 'cloud' });

  assert.deepEqual(output, {
    text: 'Page "Public page"\n- Visible [hidden]',
    sentUuids: ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003'],
    hiddenCount: 1,
  });
  assert.equal(output.text.includes('Secret page'), false);
  assert.equal(output.text.includes('Private block'), false);
  assert.equal(graphChecks(), 1);
  assert.equal(
    tools.every((candidate) => candidate.kind === 'read'),
    true,
  );
});

test('shared read tools keep malformed block ids as canonical tool-input errors', async () => {
  const { tool } = namedTool('get_block');
  await assert.rejects(() => tool.run({ uuid: 'not-a-uuid' }, { locality: 'local' }), ToolInputError);
});
