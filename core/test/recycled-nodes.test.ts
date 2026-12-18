import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isRecycledEntity, toNode } from '../src/graph/graph-entities.ts';
import { nodePullPattern } from '../src/graph/graph-query.ts';

const props = new Map();

test('pages and blocks in the recycle bin are gone for every reader', () => {
  const live = {
    'db/id': 10,
    'block/uuid': '00000000-0000-4000-8000-000000000010',
    'block/title': 'Live note',
    'block/page': { 'db/id': 1 },
  };
  assert.equal(toNode(live, props)?.title, 'Live note');

  const recycledPage = {
    'db/id': 2,
    'block/title': 'Old page',
    'block/name': 'old page',
    'logseq.property/deleted-at': 1796604297962,
  };
  assert.equal(toNode(recycledPage, props), null);

  const blockOnRecycledPage = {
    'db/id': 20,
    'block/title': 'Text on a deleted page',
    'block/page': { 'db/id': 2, 'logseq.property/deleted-at': 1796604297962 },
  };
  assert.equal(toNode(blockOnRecycledPage, props), null);

  const recycledBlock = {
    'db/id': 30,
    'block/title': 'Deleted block',
    'logseq.property/deleted-at': 1796604297962,
    'block/page': { 'db/id': 1 },
  };
  assert.equal(toNode(recycledBlock, props), null);

  const childOfRecycledParent = {
    'db/id': 40,
    'block/title': 'Child of a deleted block',
    'block/page': { 'db/id': 1 },
    'block/parent': {
      'db/id': 30,
      'block/title': 'Deleted block',
      'logseq.property/deleted-at': 1796604297962,
      'block/parent': { 'db/id': 1 },
    },
  };
  assert.equal(isRecycledEntity(childOfRecycledParent), true);
  assert.equal(toNode(childOfRecycledParent, props), null);
});

test('the shared pull pattern asks for the recycle marker on the node, its page and its parent', () => {
  for (const recursive of [true, false]) {
    const pattern = nodePullPattern(props, recursive);
    assert.match(pattern, /^\[:db\/id .*:logseq\.property\/deleted-at /u);
    assert.match(pattern, /\{:block\/page \[:db\/id :logseq\.property\/deleted-at\]\}/u);
  }
  assert.match(nodePullPattern(props, false), /\{:block\/parent \[:db\/id :logseq\.property\/deleted-at\]\}/u);
});
