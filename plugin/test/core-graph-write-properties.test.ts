import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GraphError } from '../../core/src/graph/graph-query.ts';
import type { PropEntry } from '../../core/src/graph/graph-entities.ts';
import { cardValue, ednKeyword } from '../../core/src/tools/graph-write-properties.ts';

test('plugin engine shares guarded property EDN and approval-card display without a writer', () => {
  assert.equal(ednKeyword('user.property/priority'), ':user.property/priority');
  assert.equal(ednKeyword('logseq.property/status'), ':logseq.property/status');
  assert.throws(() => ednKeyword('user.property/not safe'), GraphError);

  const entry: PropEntry = {
    info: {
      id: 1,
      ident: 'user.property/example',
      title: 'example',
      type: 'node',
      many: true,
      builtIn: false,
      choices: [],
    },
    values: [
      { text: 'Project', raw: 'Project', target: { id: 2, title: 'Project', uuid: null, isPage: true }, refs: [] },
      {
        text: 'Child',
        raw: 'Child',
        target: { id: 3, title: 'Child', uuid: '00000000-0000-4000-8000-000000000003', isPage: false },
        refs: [],
      },
      { text: 'plain value', raw: 'plain value', target: null, refs: [] },
    ],
  };
  assert.equal(cardValue(entry), '[[Project]], ((00000000-0000-4000-8000-000000000003)), plain value');
});
