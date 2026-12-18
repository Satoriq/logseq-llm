import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ACCESS_PROPERTY,
  defaultPrivacyPills,
  HIDDEN_MARK,
  normalizePrivacyPills,
  parsePill,
  parseRule,
  Policy,
  policyLevelsFromPills,
  redactRefs,
  RuleError,
  visibleTo,
} from '../src/engine/privacy/index.ts';
import type { GNode } from '../../core/src/graph/graph-entities.ts';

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

test('plugin engine consumes the shared privacy grammar without a Bridge runtime', () => {
  assert.deepEqual(parseRule('tag:#Private'), { kind: 'tag', tag: 'private', source: 'tag:#Private' });
  assert.deepEqual(parsePill('Project:: Local'), {
    kind: 'property',
    name: 'project',
    value: 'local',
    source: 'Project:: Local',
  });
  assert.throws(() => parseRule('not-a-rule'), RuleError);
});

test('plugin engine shares the Companion fail-closed visibility order', () => {
  const policy = new Policy({ deny: [], allow: [] });
  const page = node({ title: 'Private page', name: 'private page', tags: [{ id: 2, title: 'private', ident: null }] });
  assert.deepEqual(policy.evaluate({ node: page, chain: [] }), { visibility: 'local', reason: '#private' });
  assert.equal(visibleTo('local', 'local'), true);
  assert.equal(visibleTo('local', 'cloud'), false);

  const hidden = node({
    id: 3,
    title: 'Hidden block',
    name: null,
    pageId: page.id,
    parentId: page.id,
    props: new Map([[ACCESS_PROPERTY, ['none']]]),
  });
  assert.deepEqual(policy.evaluate({ node: hidden, chain: [page] }), {
    visibility: 'hidden',
    reason: 'ai-access:: none',
  });
});

test('plugin engine shares the Bridge privacy-list normalizer without owning persistence', () => {
  assert.deepEqual(defaultPrivacyPills(), { local: ['#private'], cloud: [], none: [] });
  const lists = normalizePrivacyPills({ local: [' #Private ', '#private'], cloud: ['Project'], none: [] });
  assert.deepEqual(lists, { local: ['#Private'], cloud: ['Project'], none: [] });
  assert.throws(() => normalizePrivacyPills({ local: [], cloud: [], none: ['x'.repeat(201)] }), RuleError);

  const policy = new Policy({ deny: [], allow: [] });
  policy.setLevels(policyLevelsFromPills(lists));
  const project = node({ title: 'Project', name: 'project' });
  assert.equal(policy.evaluate({ node: project, chain: [] }).visibility, 'cloud');
  const other = node({ title: 'Elsewhere', name: 'elsewhere' });
  assert.equal(policy.evaluate({ node: other, chain: [] }).visibility, 'local');
});

test('plugin engine shares the Bridge hidden-reference redactor without a graph caller', () => {
  const ref = { id: 2, title: 'Secret', uuid: '00000000-0000-4000-8000-000000000002', isPage: true };
  assert.deepEqual(redactRefs(`[[Secret]] #[[Secret]] #Secret ((${ref.uuid})) [[${ref.uuid}]] plain Secret`, [ref]), {
    text: `${HIDDEN_MARK} ${HIDDEN_MARK} ${HIDDEN_MARK} ${HIDDEN_MARK} ${HIDDEN_MARK} plain Secret`,
    count: 5,
  });
});

test('a tag that is itself a privacy rule is hidden like its notes: its name never reaches a model that may not read them', () => {
  const policy = new Policy({ deny: [], allow: [] });
  // Logseq DB keeps a tag as a page; the default rule puts #private in "Local models only".
  const privateTagPage = node({ id: 7, title: 'private', name: 'private' });
  const verdict = policy.evaluate({ node: privateTagPage, chain: [] });
  assert.equal(visibleTo(verdict.visibility, 'local'), true, 'a local model may still see the tag');
  assert.equal(visibleTo(verdict.visibility, 'cloud'), false, 'a cloud model must not learn it exists');
  const ordinaryTagPage = node({ id: 8, title: 'reading', name: 'reading' });
  assert.equal(visibleTo(policy.evaluate({ node: ordinaryTagPage, chain: [] }).visibility, 'cloud'), true);
  // A "No model" rule hides the tag from every model.
  const strict = new Policy({ deny: [parseRule('tag:therapy')], allow: [] });
  assert.equal(
    strict.evaluate({ node: node({ id: 9, title: 'therapy', name: 'therapy' }), chain: [] }).visibility,
    'hidden',
  );
});
