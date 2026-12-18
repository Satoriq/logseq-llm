import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Policy } from '../../core/src/policy/privacy-policy.ts';
import { parseRules } from '../../core/src/policy/privacy-rules.ts';
import type { GNode } from '../../core/src/graph/graph-entities.ts';
import { NATIVE_RAG_LEGACY_INDEX_KEY, NativeRag } from '../src/engine/native-rag.ts';
import type { NativeRagOptions } from '../src/engine/native-rag.ts';
import type { FileStorageLike } from '../src/engine/storage/index.ts';
import type { SdkGraphPort } from '../src/engine/sdk-graph/index.ts';
import { handleRagStoreRequest } from '../src/engine/native-rag/vector-store-protocol.ts';
import { RagVectorStore } from '../src/engine/native-rag/vector-store.ts';
import { RagStoreConnection } from '../src/engine/native-rag/rag-store-client.ts';
import { toFloat16 } from '../src/engine/native-rag/vector-codec.ts';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function node(overrides: Partial<GNode>): GNode {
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

/** A tiny in-memory DB graph: pages hold blocks; each block's parent chain ends at its page. */
class FakeGraph {
  pages = new Map<number, GNode>();
  blocks = new Map<number, GNode>();
  pageReads: number[] = [];
  changedPages: number[] | null = null;

  addPage(id: number, title: string): GNode {
    const page = node({ id, uuid: uuid(id), title, name: title.toLowerCase() });
    this.pages.set(id, page);
    return page;
  }

  addBlock(id: number, pageId: number, title: string, overrides: Partial<GNode> = {}): GNode {
    const page = this.pages.get(pageId)!;
    const block = node({
      id,
      uuid: uuid(id),
      title,
      pageId,
      parentId: pageId,
      parent: page,
      order: String(id),
      ...overrides,
    });
    this.blocks.set(id, block);
    return block;
  }

  port(): SdkGraphPort {
    return {
      indexPageIdsComplete: async () => [...this.pages.keys()],
      pageBlocksWithChainsComplete: async (pageId: number) => {
        this.pageReads.push(pageId);
        return [...this.blocks.values()].filter((block) => block.pageId === pageId);
      },
      byIds: async (ids: readonly number[]) => ids.flatMap((id) => this.blocks.get(id) ?? this.pages.get(id) ?? []),
      byUuids: async (uuids: readonly string[]) =>
        uuids.flatMap((wanted) =>
          [...this.blocks.values(), ...this.pages.values()].filter((item) => item.uuid === wanted.toLowerCase()),
        ),
      searchBlocks: async (text: string) =>
        [...this.blocks.values()].filter((block) => block.title.toLowerCase().includes(text)).map((block) => block.id),
      indexChangedPageIds: async () => this.changedPages ?? [...this.pages.keys()],
    } as unknown as SdkGraphPort;
  }
}

function storage(): FileStorageLike & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: async (key) => values.get(key),
    setItem: async (key, value) => {
      values.set(key, value);
    },
    removeItem: async (key) => {
      values.delete(key);
    },
    hasItem: async (key) => values.has(key),
    allKeys: async () => [...values.keys()],
  };
}

const locks = {
  locks: {
    request: async <T>(_name: string, _options: { mode: 'exclusive' }, operation: () => Promise<T>) => operation(),
  },
};

/** A deterministic "embedding": topic words light up fixed dimensions. */
const TOPICS = ['launch', 'budget', 'garden', 'recipe'];
function embedText(text: string): number[] {
  const lower = text.toLowerCase();
  const vector = TOPICS.map((topic) => (lower.includes(topic) ? 1 : 0.01));
  const norm = Math.hypot(...vector);
  return vector.map((value) => value / norm);
}

function rag(graph: FakeGraph, store: FileStorageLike, overrides: Partial<NativeRagOptions> = {}) {
  const embedded: string[] = [];
  const instance = new NativeRag({
    graphName: 'DB graph',
    graph: graph.port(),
    policy: new Policy({ deny: [], allow: [] }),
    storage: store,
    embed: async (texts) => {
      embedded.push(...texts);
      return texts.map(embedText);
    },
    ensureGraph: async () => undefined,
    policyUpdatedAt: 1,
    bannedWords: async () => [],
    locks,
    ...overrides,
  });
  return { instance, embedded };
}

function sampleGraph(): FakeGraph {
  const graph = new FakeGraph();
  graph.addPage(1, 'Project');
  graph.addPage(2, 'Home');
  graph.addBlock(11, 1, 'The launch moves to Friday after the review.');
  graph.addBlock(12, 1, 'Budget numbers are final for Q3.');
  graph.addBlock(21, 2, 'Garden: plant tomatoes in May.');
  return graph;
}

test('a build stores vectors only (no note text), deletes the v1 text index, and search re-reads live text', async () => {
  const graph = sampleGraph();
  const store = storage();
  const { instance } = rag(graph, store);
  await instance.rebuild();
  const stored = [...store.values.entries()].filter(([key]) => key.includes('/rag/'));
  assert.ok(stored.some(([key]) => key.endsWith('rag/v3/manifest.json')));
  assert.ok(stored.some(([key]) => /rag\/v3\/shard-\d{4}\.json$/u.test(key)));
  for (const [, value] of stored) {
    assert.ok(
      !value.includes('Friday') && !value.includes('tomatoes') && !value.includes('Budget numbers'),
      'no note text is stored',
    );
  }
  const results = await instance.search('When is the launch?');
  assert.equal(results[0]?.uuid, uuid(11));
  assert.match(results[0]?.text ?? '', /launch moves to Friday/);
  assert.match(results[0]?.label ?? '', /Project/);
  assert.equal(await instance.hasIndex(), true);
});

test('a build removes the v1 plaintext index', async () => {
  const graph = sampleGraph();
  const store = storage();
  const { instance } = rag(graph, store);
  await instance.rebuild();
  const scope = [...store.values.keys()]
    .find((key) => key.endsWith('rag/v3/manifest.json'))!
    .replace('rag/v3/manifest.json', '');
  store.values.set(scope + NATIVE_RAG_LEGACY_INDEX_KEY, '{"entries":[{"text":"old plaintext"}]}');
  graph.changedPages = [];
  const { instance: second } = rag(graph, store);
  await second.rebuild();
  assert.equal(store.values.has(scope + NATIVE_RAG_LEGACY_INDEX_KEY), false);
});

test('a v2 index counts as absent, and the next build deletes its files', async () => {
  const graph = sampleGraph();
  const store = storage();
  await rag(graph, store).instance.rebuild();
  for (const [key, value] of [...store.values.entries()]) {
    if (!key.includes('rag/v3/')) continue;
    store.values.delete(key);
    store.values.set(key.replace('rag/v3/', 'rag/v2/'), value.replace('"version":3', '"version":2'));
  }
  const { instance } = rag(graph, store);
  assert.equal(await instance.hasIndex(), false);
  assert.deepEqual(await instance.search('When is the launch?'), []);
  await instance.rebuild();
  assert.equal(
    [...store.values.keys()].some((key) => key.includes('rag/v2/')),
    false,
  );
  assert.equal((await instance.search('When is the launch?'))[0]?.uuid, uuid(11));
});

test('a normal chat search does not start a first-time whole-graph build', async () => {
  const graph = sampleGraph();
  let embedded = 0;
  const { instance } = rag(graph, storage(), {
    embed: async () => {
      embedded += 1;
      return [[1, 0, 0, 0]];
    },
  });
  assert.deepEqual(await instance.search('test'), []);
  assert.equal(embedded, 0);
  assert.deepEqual(graph.pageReads, []);
  assert.equal(await instance.hasIndex(), false);
});

test('banned words and hidden notes are never embedded', async () => {
  const graph = sampleGraph();
  graph.addPage(3, 'Secret');
  graph.addBlock(31, 3, 'Secret launch codes.');
  graph.addBlock(13, 1, 'Salary bands for the launch team.');
  const { instance, embedded } = rag(graph, storage(), {
    policy: new Policy({ deny: parseRules(['page:Secret']), allow: [] }),
    bannedWords: async () => ['salary'],
  });
  await instance.rebuild();
  assert.ok(embedded.length > 0);
  assert.ok(embedded.every((text) => !text.includes('Secret launch') && !text.includes('Salary')));
});

test('an interrupted build resumes without embedding finished pages again', async () => {
  const graph = new FakeGraph();
  for (let page = 1; page <= 4; page += 1) {
    graph.addPage(page, `Page ${page}`);
    for (let block = 0; block < 150; block += 1) {
      graph.addBlock(page * 1000 + block, page, `Launch note ${page}.${block} with enough words to matter.`);
    }
  }
  const store = storage();
  let calls = 0;
  const { instance } = rag(graph, store, {
    embedJobSize: 32,
    embed: async (texts) => {
      calls += 1;
      if (calls === 12) throw new Error('WebGPU device lost');
      return texts.map(embedText);
    },
  });
  await assert.rejects(() => instance.rebuild(), /device lost/);
  const { instance: resumed, embedded } = rag(graph, store, { embedJobSize: 32 });
  await resumed.rebuild();
  assert.ok(embedded.length > 0);
  assert.ok(embedded.length < 600, `resume embedded ${embedded.length} of 600 chunks`);
  assert.ok((await resumed.search('launch')).length > 0);
});

test('a refresh re-embeds only the edited fragment of the edited page', async () => {
  const graph = sampleGraph();
  const store = storage();
  const { instance, embedded } = rag(graph, store);
  await instance.rebuild();
  embedded.length = 0;
  graph.pageReads.length = 0;
  graph.blocks.get(12)!.title = 'Budget numbers moved to Q4.';
  await instance.refresh([uuid(12)]);
  assert.deepEqual(graph.pageReads, [1], 'only the edited page is read');
  assert.equal(embedded.length, 1);
  assert.match(embedded[0]!, /Q4/);
});

test('retrieval re-checks privacy live: deleted and newly hidden blocks never come back', async () => {
  const graph = sampleGraph();
  const policy = new Policy({ deny: parseRules(['tag:secret']), allow: [] });
  const { instance } = rag(graph, storage(), { policy });
  await instance.rebuild();
  assert.equal((await instance.search('launch'))[0]?.uuid, uuid(11));
  graph.blocks.get(11)!.tags = [{ id: 99, title: 'secret', ident: null }];
  assert.ok(
    (await instance.search('launch')).every((result) => result.uuid !== uuid(11)),
    'a block hidden after indexing is not returned',
  );
  graph.blocks.delete(12);
  assert.ok(
    (await instance.search('budget')).every((result) => result.uuid !== uuid(12)),
    'a deleted block is not returned',
  );
});

test('a privacy-snapshot change re-chunks pages but reuses unchanged vectors', async () => {
  const graph = sampleGraph();
  const store = storage();
  const { instance } = rag(graph, store);
  await instance.rebuild();
  const { instance: updated, embedded } = rag(graph, store, { policyUpdatedAt: 2 });
  await updated.rebuild();
  assert.deepEqual(graph.pageReads.slice(-2).sort(), [1, 2]);
  assert.equal(embedded.length, 0, 'unchanged fragments keep their vectors');
});

test('exact text matches are fused with vector hits', async () => {
  const graph = sampleGraph();
  graph.addBlock(22, 2, 'Zucchini notes for later.');
  const { instance } = rag(graph, storage());
  await instance.rebuild();
  const results = await instance.search('zucchini');
  assert.equal(results[0]?.uuid, uuid(22), 'the only block containing the word ranks first');
});

test('embedding jobs span pages and respect the job size', async () => {
  const updates: number[][] = [];
  const graph = new FakeGraph();
  for (let page = 1; page <= 5; page += 1) {
    graph.addPage(page, `Page ${page}`);
    graph.addBlock(page * 10, page, `Recipe ${page}.`);
  }
  const jobs: number[] = [];
  const { instance } = rag(graph, storage(), {
    embedJobSize: 3,
    onProgress: (progress) => {
      if (progress.phase === 'indexing') updates.push([progress.scanned, progress.pages, progress.embedded]);
    },
    embed: async (texts, report) => {
      report?.(1);
      jobs.push(texts.length);
      return texts.map(embedText);
    },
  });
  await instance.rebuild();
  assert.deepEqual(jobs, [3, 2]);
  assert.ok(updates.some(([scanned, pages, embedded]) => scanned === 3 && pages === 0 && embedded === 1));
  assert.ok(updates.some(([, , embedded]) => embedded === 4));
  assert.deepEqual(updates.at(-1), [5, 5, 5]);
});

test('Bridge chats get block references only, already filtered for the provider locality', async () => {
  const graph = sampleGraph();
  graph.addBlock(14, 1, 'Private launch worries.', { tags: [{ id: 98, title: 'private', ident: null }] });
  const { instance } = rag(graph, storage());
  await instance.rebuild();
  const local = await instance.searchRefs('launch', { locality: 'local', purpose: 'automatic' });
  const cloud = await instance.searchRefs('launch', { locality: 'cloud', purpose: 'automatic' });
  assert.ok(
    local.some((ref) => ref.uuid === uuid(14)),
    'a local model may see the #private note',
  );
  assert.ok(
    cloud.every((ref) => ref.uuid !== uuid(14)),
    'a cloud model never gets the #private note',
  );
  assert.ok(
    cloud.every((ref) => Object.keys(ref).sort().join() === 'ordinal,uuid'),
    'only references, never text',
  );
});

test('a question gets only related notes: no unrelated ones, and a shared word alone is not enough', async () => {
  const graph = sampleGraph();
  graph.addBlock(13, 1, 'Budget for the zucchini order.');
  const { instance } = rag(graph, storage());
  await instance.rebuild();
  const results = await instance.search('launch zucchini');
  assert.deepEqual(
    results.map((result) => result.uuid),
    [uuid(11)],
    'the budget note shares the word "zucchini" but not the meaning',
  );
  assert.deepEqual(await instance.search('launch zucchini', { purpose: 'requested' }), results);
});

/** A fake vector worker: the real request handler, answering asynchronously like postMessage. */
class FakeRagWorker {
  readonly stores = new Map<string, RagVectorStore>();
  readonly transfers: number[] = [];
  #message: ((event: { data: unknown }) => void) | null = null;
  #error: ((event: { message?: string }) => void) | null = null;
  terminated = false;
  addEventListener(type: 'message' | 'error', listener: (event: never) => void): void {
    if (type === 'message') this.#message = listener as (event: { data: unknown }) => void;
    else this.#error = listener as (event: { message?: string }) => void;
  }
  postMessage(message: unknown, transfer: Transferable[] = []): void {
    this.transfers.push(transfer.length);
    // Structured clone, as postMessage does: the handler sees a copy.
    const copy = structuredClone(message);
    setTimeout(() => {
      const reply = handleRagStoreRequest(this.stores, copy);
      if (reply) this.#message?.({ data: reply });
    }, 0);
  }
  crash(): void {
    this.#error?.({ message: 'out of memory' });
  }
  terminate(): void {
    this.terminated = true;
  }
}

test("the vector store round-trips shards, reuses vectors by hash and returns each block's best fragment", () => {
  const store = new RagVectorStore();
  const a = uuid(1);
  const b = uuid(2);
  store.setPage(5, 0, [
    { uuid: a, ordinal: 0, hash: 'h1', vector: toFloat16([1, 0]) },
    { uuid: a, ordinal: 1, hash: 'h2', vector: toFloat16([0.6, 0.8]) },
    { uuid: b, ordinal: 0, hash: 'h3', vector: toFloat16([0, 1]) },
  ]);
  const raw = store.serialize(0, 2)!;
  assert.equal(store.serialize(9, 2), null, 'an unused shard serializes to nothing');
  const loaded = new RagVectorStore();
  assert.deepEqual(loaded.loadShard({ shard: 0, raw, dims: 2, pageIds: [5] }), [
    { pageId: 5, uuids: [a, a, b], hashes: ['h1', 'h2', 'h3'] },
  ]);
  assert.deepEqual(
    loaded.loadShard({ shard: 0, raw, dims: 2, pageIds: [6] }),
    [],
    'pages the manifest puts elsewhere are skipped',
  );
  assert.deepEqual(
    loaded.search(Float32Array.from([0, 1]), 5).map((hit) => [hit.uuid, hit.ordinal]),
    [
      [b, 0],
      [a, 1],
    ],
  );
  loaded.setPage(5, 0, [{ uuid: a, ordinal: 0, hash: 'h2', vector: null }]);
  assert.equal(loaded.size(), 1);
  assert.throws(
    () => loaded.setPage(5, 0, [{ uuid: a, ordinal: 0, hash: 'unknown', vector: null }]),
    /no earlier vector/,
  );
});

test('the vector worker protocol refuses malformed requests and frees a graph on dispose', () => {
  const stores = new Map<string, RagVectorStore>();
  assert.equal(handleRagStoreRequest(stores, { op: 'clear' }), null, 'no id, no reply');
  assert.deepEqual(handleRagStoreRequest(stores, { id: 1, store: 'g', op: 'search', query: [1, 2], limit: 3 }), {
    id: 1,
    ok: false,
    error: 'Invalid native RAG search.',
  });
  assert.equal(handleRagStoreRequest(stores, { id: 2, store: 'g', op: 'drop-everything' })?.ok, false);
  assert.equal(handleRagStoreRequest(stores, { id: 3, store: '', op: 'clear' })?.ok, false);
  assert.equal(
    handleRagStoreRequest(stores, {
      id: 4,
      store: 'g',
      op: 'set-page',
      pageId: 1,
      shard: 0,
      items: [{ uuid: uuid(1), ordinal: 0, hash: 'h', vector: [1, 2] }],
    })?.ok,
    false,
    'vectors must be float16 arrays',
  );
  assert.deepEqual(handleRagStoreRequest(stores, { id: 5, store: 'g', op: 'clear' }), { id: 5, ok: true, value: null });
  assert.equal(stores.has('g'), true);
  handleRagStoreRequest(stores, { id: 6, store: 'g', op: 'dispose' });
  assert.equal(stores.has('g'), false);
});

test('through the vector worker, build and search give the same answers and new vectors are handed over', async () => {
  const graph = sampleGraph();
  const store = storage();
  const worker = new FakeRagWorker();
  const connection = new RagStoreConnection(() => worker);
  const { instance } = rag(graph, store, { vectors: connection.store('DB graph') });
  await instance.rebuild();
  assert.ok(
    worker.transfers.some((count) => count > 0),
    'new vectors are transferred, not copied',
  );
  assert.equal(worker.stores.get('DB graph')?.size(), 3);
  const results = await instance.search('When is the launch?');
  assert.equal(results[0]?.uuid, uuid(11));

  const inProcess = rag(sampleGraph(), storage());
  await inProcess.instance.rebuild();
  assert.deepEqual(
    (await inProcess.instance.search('When is the launch?')).map((result) => result.uuid),
    results.map((result) => result.uuid),
  );
});

test('a vector worker that dies is restarted and the index loads its shards again', async () => {
  const graph = sampleGraph();
  const store = storage();
  const workers: FakeRagWorker[] = [];
  const connection = new RagStoreConnection(() => {
    const worker = new FakeRagWorker();
    workers.push(worker);
    return worker;
  });
  const { instance } = rag(graph, store, { vectors: connection.store('DB graph') });
  await instance.rebuild();
  assert.equal((await instance.search('garden tomatoes'))[0]?.uuid, uuid(21));
  const pending = connection.call('DB graph', { op: 'serialize', shard: 0, dims: 4 });
  workers[0]!.crash();
  await assert.rejects(pending, /out of memory/);
  assert.equal(workers[0]!.terminated, true);
  assert.equal(connection.generation, 1);
  // The next search starts a fresh worker, reloads the saved shards and still finds the note.
  assert.equal((await instance.search('garden tomatoes'))[0]?.uuid, uuid(21));
  assert.equal(workers.length, 2);
  assert.equal(workers[1]!.stores.get('DB graph')?.size(), 3);
});
