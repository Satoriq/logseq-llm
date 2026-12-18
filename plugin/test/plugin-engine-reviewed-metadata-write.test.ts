import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalRequest, ApprovalResponse } from '../../core/src/contracts/approval.ts';
import type { GraphPort } from '../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../../core/src/graph/graph-entities.ts';
import { Policy } from '../src/engine/privacy/index.ts';
import { pluginEngineReviewedMetadataWriteTool } from '../src/engine/reviewed-metadata-write/index.ts';
import type { ToolContext } from '../src/engine/tool-runner/index.ts';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const status: PropertyInfo = {
  id: 40,
  ident: 'logseq.property/status',
  title: 'Status',
  type: 'default',
  many: false,
  builtIn: true,
  choices: [
    { id: 1, title: 'Todo' },
    { id: 2, title: 'Done' },
  ],
};
const owner: PropertyInfo = {
  id: 41,
  ident: 'user.property/owner-q3',
  title: 'Owner',
  type: 'node',
  many: false,
  builtIn: false,
  choices: [],
};
const deck: PropertyInfo = {
  id: 42,
  ident: 'plugin.property.anki-sync/deck',
  title: 'deck',
  type: 'default',
  many: false,
  builtIn: false,
  choices: [],
};
const access: PropertyInfo = {
  id: 43,
  ident: 'user.property/ai-access',
  title: 'ai-access',
  type: 'default',
  many: false,
  builtIn: false,
  choices: [],
};
const published: PropertyInfo = {
  id: 44,
  ident: 'logseq.property/publishing-public?',
  title: 'Publishing public?',
  type: 'checkbox',
  many: false,
  builtIn: true,
  choices: [],
};
const WEBSITE_TITLE = 'Website';
const website: PropertyInfo = {
  id: 45,
  ident: 'user.property/website-q3',
  title: WEBSITE_TITLE,
  type: 'url',
  many: false,
  builtIn: false,
  choices: [],
};

function entity(id: number, title: string, extra: Partial<GNode> = {}): GNode {
  return {
    id,
    uuid: uuid(id),
    title,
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
    ...extra,
  };
}

function graph() {
  const page = entity(9, 'Reading', { name: 'reading' });
  const maria = entity(10, 'Maria', { name: 'maria' });
  const secret = entity(11, 'Diary', {
    name: 'diary',
    tags: [{ id: 50, title: 'private', ident: 'user.class/private' }],
  });
  const book = entity(20, 'book', { name: 'book', ident: 'user.class/book-x1' });
  const privateTag = entity(50, 'private', { name: 'private', ident: 'user.class/private' });
  const taskTag = entity(51, 'Task', { name: 'task', ident: 'logseq.class/Task' });
  const first = entity(1, 'Dune by Frank Herbert', { pageId: 9, parentId: 9, parent: page });
  const second = entity(2, 'Hyperion', {
    pageId: 9,
    parentId: 9,
    parent: page,
    tags: [{ id: 20, title: 'book', ident: 'user.class/book-x1' }],
  });
  const all = [page, maria, secret, book, privateTag, taskTag, first, second];
  const reader = {
    byUuids: async (uuids: readonly string[]) => all.filter((node) => uuids.includes(node.uuid as string)),
    byIds: async (ids: readonly number[]) => all.filter((node) => ids.includes(node.id)),
    pageByTitle: async (title: string) =>
      [page, maria, secret].find((node) => node.title.toLowerCase() === title.toLowerCase()) ?? null,
    searchTags: async (text: string) =>
      [book, privateTag, taskTag].filter((tag) => tag.title.toLowerCase().includes(text)).map((tag) => tag.id),
    properties: async () =>
      new Map([status, owner, deck, access, published, website].map((info) => [info.ident, info])),
    journalByDay: async () => null,
  } as unknown as GraphPort<GNode, PropertyInfo>;
  return { reader, first, second };
}

function setup() {
  const calls: string[] = [];
  const cards: ApprovalRequest[] = [];
  let decision: 'apply' | 'reject' = 'apply';
  const { reader } = graph();
  const tool = pluginEngineReviewedMetadataWriteTool({
    reader,
    policy: new Policy({ deny: [], allow: [] }),
    ensureGraph: async () => undefined,
    editor: {
      upsertBlockProperty: async (target, key, value) =>
        void calls.push(`set ${target.slice(-2)} ${key}=${String(value)}`),
      removeBlockProperty: async (target, key) => void calls.push(`unset ${target.slice(-2)} ${key}`),
      addBlockTag: async (target, tag) => void calls.push(`tag ${target.slice(-2)} +${tag.slice(-2)}`),
      removeBlockTag: async (target, tag) => void calls.push(`tag ${target.slice(-2)} -${tag.slice(-2)}`),
      createTag: async (title) => {
        calls.push(`create #${title}`);
        return uuid(99);
      },
    },
    audit: { record: async () => undefined },
    resolveBlockRef: (reference) => {
      if (reference === 'b1') return uuid(1);
      if (reference === 'b2') return uuid(2);
      throw new Error('unknown ref');
    },
  });
  const context: ToolContext = {
    locality: 'cloud',
    chatId: 'chat-1',
    turnId: 'turn-1',
    approve: async (request: ApprovalRequest): Promise<ApprovalResponse> => {
      cards.push(request);
      return {
        view: { ...request, id: 'a1', chatId: 'chat-1', turnId: 'turn-1', createdAt: 1 },
        decision: { decision, reason: 'user' },
      };
    },
  };
  return { tool, calls, cards, context, reject: () => void (decision = 'reject') };
}

test('one card tags many blocks and a page, creates a new tag, and sets properties', async () => {
  const { tool, calls, cards, context } = setup();
  const out = await tool.run(
    {
      blocks: ['b1', 'b2'],
      pages: ['Reading'],
      add_tags: ['book', '#sci-fi'],
      set_properties: { status: 'done', owner: '[[Maria]]', deck: 'Novels' },
    },
    context,
  );
  assert.equal(out.text, 'Applied to 3 items.');
  assert.equal(cards.length, 1, 'one card for the whole run');
  assert.equal(cards[0]?.alwaysAsk, true);
  assert.equal(cards[0]?.body.kind, 'diffs');
  assert.match(
    JSON.stringify(cards[0]?.body),
    /"before":"Hyperion: #book","after":"Hyperion: #book #sci-fi · Status:: Done · Owner:: \[\[Maria\]\] · deck:: Novels"/,
    'each item shows before and after',
  );
  assert.deepEqual(cards[0]?.warnings, ['Creates the new tag #sci-fi.']);
  assert.equal(calls[0], 'create #sci-fi', 'the new tag is made once, after approval');
  assert.ok(
    calls.includes('tag 01 +20') && calls.includes('tag 09 +20') && !calls.includes('tag 02 +20'),
    'a block that already has #book is left alone',
  );
  assert.ok(calls.includes('tag 02 +99'), 'the new tag goes on every item');
  assert.ok(calls.includes('set 01 user.property/owner-q3=10'), 'a page value goes by db id, never a title');
  assert.ok(calls.includes('set 09 plugin.property.anki-sync/deck=Novels'), "another plugin's property can be set");
  assert.ok(calls.includes('set 02 logseq.property/status=Done'));
});

test('privacy limits hold, and a rejected card changes nothing', async () => {
  const { tool, calls, context, reject } = setup();
  await assert.rejects(
    () => tool.run({ pages: ['Diary'], add_tags: ['book'] }, context),
    /no page "Diary" you can see/,
    'a #private page is not visible to a cloud model',
  );
  await assert.rejects(
    () => tool.run({ blocks: ['b1'], remove_tags: ['private'] }, context),
    /privacy tags.*only be added/,
  );
  await assert.rejects(
    () => tool.run({ blocks: ['b1'], set_properties: { 'ai-access': 'cloud' } }, context),
    /privacy property/,
  );
  await assert.rejects(
    () => tool.run({ blocks: ['b1'], set_properties: { 'Publishing public?': true } }, context),
    /not a property the AI may change/,
  );
  await assert.rejects(
    () => tool.run({ blocks: ['b1'], add_tags: ['Maria'] }, context),
    /page named "Maria" exists but isn't a tag/,
  );
  await assert.rejects(() => tool.run({ blocks: ['b1'], add_tags: ['Task'] }, context), /built-in tag/);
  await assert.rejects(() => tool.run({ blocks: ['b1', 'b1'], add_tags: ['book'] }, context), /listed twice/);
  await assert.rejects(() => tool.run({ blocks: ['b1'] }, context), /Nothing to change/);
  assert.equal(calls.length, 0, 'refused calls never reach Logseq');
  reject();
  const out = await tool.run({ blocks: ['b1'], add_tags: ['private', 'brand-new'] }, context);
  assert.match(out.text, /rejected/);
  assert.equal(calls.length, 0, 'not even the new tag is created');
});

test('the plugin metadata writer accepts only full http(s) URL property values', async () => {
  const { tool, calls, context } = setup();
  await assert.rejects(
    () => tool.run({ blocks: ['b1'], set_properties: { Website: 'javascript://example.test/action' } }, context),
    /full http\(s\) URL/,
  );

  const out = await tool.run({ blocks: ['b1'], set_properties: { Website: 'https://example.test/action' } }, context);
  assert.equal(out.text, 'Applied to 1 item.');
  assert.ok(calls.includes('set 01 user.property/website-q3=https://example.test/action'));
});
