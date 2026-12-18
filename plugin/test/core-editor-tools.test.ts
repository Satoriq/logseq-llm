import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GraphPort } from '../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../../core/src/graph/graph-entities.ts';
import { ToolInputError } from '../src/engine/tool-runner/index.ts';
import { editorTools } from '../../core/src/tools/editor-tools.ts';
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
  readonly page = node({ id: 1, title: 'Public page', name: 'public page' });
  readonly block = node({
    id: 2,
    uuid: '00000000-0000-4000-8000-000000000002',
    title: 'Visible block',
    pageId: 1,
    parentId: 1,
    parent: this.page,
  });
  readonly privateBlock = node({
    id: 3,
    uuid: '00000000-0000-4000-8000-000000000003',
    title: 'Private block',
    pageId: 1,
    parentId: 1,
    parent: this.page,
    tags: [{ id: 4, title: 'private', ident: null }],
  });

  async pageByTitle(title: string): Promise<GNode | null> {
    return title.toLowerCase() === this.page.title.toLowerCase() ? this.page : null;
  }

  async byUuids(uuids: readonly string[]): Promise<GNode[]> {
    return uuids.flatMap((uuid) => {
      if (uuid === this.block.uuid) return [this.block];
      if (uuid === this.privateBlock.uuid) return [this.privateBlock];
      return [];
    });
  }
}

function catalog() {
  let graphChecks = 0;
  const graph = new FakeGraph();
  const tools = editorTools({
    reader: graph as unknown as GraphPort<GNode, PropertyInfo>,
    policy: new Policy({ deny: [], allow: [] }),
    ensureGraph: async () => {
      graphChecks += 1;
    },
  });
  const byName = (name: string) => {
    const tool = tools.find((candidate) => candidate.name === name);
    assert.ok(tool, `missing ${name}`);
    return tool;
  };
  return { byName, graphChecks: () => graphChecks };
}

test('plugin engine shares UI-only editor navigation definitions without a host caller', async () => {
  const { byName, graphChecks } = catalog();
  const events: Array<{ type: string; data: Record<string, unknown> }> = [];
  const emit = (type: string, data: Record<string, unknown>) => events.push({ type, data });

  assert.deepEqual(await byName('open_page').run({ title: 'Public page' }, { locality: 'cloud', emit }), {
    text: 'Opened page "Public page" in Logseq.',
    sentUuids: [],
    hiddenCount: 0,
  });
  assert.deepEqual(
    await byName('open_block').run({ uuid: '00000000-0000-4000-8000-000000000002' }, { locality: 'cloud', emit }),
    {
      text: 'Opened the block in Logseq.',
      sentUuids: [],
      hiddenCount: 0,
    },
  );
  assert.deepEqual(events, [
    { type: 'editor.open_page', data: { title: 'Public page' } },
    { type: 'editor.open_block', data: { uuid: '00000000-0000-4000-8000-000000000002' } },
  ]);
  assert.equal(graphChecks(), 2);
});

test('shared editor tools keep external and hidden navigation fail-closed', async () => {
  const { byName } = catalog();
  await assert.rejects(
    () => byName('open_page').run({ title: 'Public page' }, { locality: 'local', client: 'external' }),
    ToolInputError,
  );
  await assert.rejects(
    () =>
      byName('open_block').run(
        { uuid: '00000000-0000-4000-8000-000000000003' },
        { locality: 'cloud', emit: () => undefined },
      ),
    ToolInputError,
  );
});
