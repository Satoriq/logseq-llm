import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GNode, Ref } from '../../core/src/graph/graph-entities.ts';
import { ToolInputError } from '../src/engine/tool-runner/index.ts';
import { filterNames, inRange } from '../../core/src/tools/graph-read-filters.ts';
import { GraphReadCollector, renderReferenceText } from '../../core/src/tools/graph-read-rendering.ts';
import { Policy } from '../src/engine/privacy/index.ts';

function node(overrides: Partial<GNode> = {}): GNode {
  return {
    id: 1,
    uuid: null,
    title: 'Visible page',
    name: 'visible page',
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

test('plugin engine shares privacy-aware rendering without a graph caller', () => {
  const policy = new Policy({ deny: [], allow: [] });
  const page = node();
  const privateBlock = node({
    id: 2,
    uuid: '00000000-0000-4000-8000-000000000002',
    title: 'Private block',
    name: null,
    pageId: page.id,
    parentId: page.id,
    tags: [{ id: 3, title: 'private', ident: null }],
  });
  const collector = new GraphReadCollector(policy, 'cloud');
  assert.equal(collector.isVisible(privateBlock, [page]), false);
  collector.markSent(page);
  assert.deepEqual(collector.output('visible'), {
    text: 'visible',
    sentUuids: [],
    hiddenCount: 0,
  });

  const hidden: Ref = {
    id: 4,
    title: 'Secret',
    uuid: '00000000-0000-4000-8000-000000000004',
    isPage: true,
  };
  assert.equal(
    renderReferenceText('See [[Secret]] and plain Secret', [hidden], new Map([[hidden.id, hidden]])),
    'See [hidden] and plain Secret',
  );
  assert.equal(filterNames([' #one ', 'two'], 'tags'), 'one,two');
  assert.equal(inRange('2026-11-05 14:00', { from: '2026-11', to: '2026-11-05' }, false), true);
  assert.equal(inRange('4', { from: '3', to: '5' }, true), true);
});

test('shared read rendering keeps malformed filters as tool-input errors', () => {
  assert.throws(() => filterNames([], 'tags'), ToolInputError);
});
