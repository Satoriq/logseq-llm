import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GraphError, PROPERTIES_QUERY } from '../../core/src/graph/graph-query.ts';
import { normalizeSdkEntity, sdkResultRows, sdkResultTupleCount } from '../../core/src/graph/sdk-result-normalizer.ts';
import {
  SDK_DB_SCHEMA_QUERY,
  SDK_GRAPH_PAGE_SIZE,
  SDK_LEGACY_SCHEMA_QUERY,
  SdkGraphPort,
} from '../src/engine/sdk-graph/index.ts';
import type { SdkDatabase } from '../src/engine/sdk-graph/index.ts';

const UUID = '00000000-0000-4000-8000-000000000002';
const PROPERTY = 'user.property/priority-Ab12cdEf';

type Call = { query: string; inputs: unknown[] };

class FakeSdkDatabase implements SdkDatabase {
  readonly calls: Call[] = [];

  async datascriptQuery<T = unknown>(query: string, ...inputs: unknown[]): Promise<T> {
    this.calls.push({ query, inputs });
    if (query === SDK_DB_SCHEMA_QUERY) return [[1]] as T;
    if (query === SDK_LEGACY_SCHEMA_QUERY) return [] as T;
    if (query === PROPERTIES_QUERY) {
      return [
        [
          {
            id: 30,
            ident: `:${PROPERTY}`,
            title: 'Priority',
            type: ':number',
            cardinality: ':db.cardinality/one',
            content: 'this must not reach property parsing',
            'full-title': 'Private property title',
          },
        ],
      ] as T;
    }
    if (query.includes(':block/name ?name')) {
      return [
        [
          {
            id: 1,
            uuid: '00000000-0000-4000-8000-000000000001',
            title: 'Visible page',
            name: String(inputs[0] ?? ''),
            content: 'block body from the host must be ignored',
            'full-title': 'Hidden descendant title',
            [`:${PROPERTY}`]: 4,
          },
        ],
      ] as T;
    }
    if (query.includes('(or [?e :block/uuid')) {
      return [
        [
          {
            id: 2,
            uuid: UUID,
            title: 'Visible block',
            page: { id: 1, title: 'Visible page', 'full-title': 'Page title not exposed' },
            parent: { id: 1, title: 'Visible page', content: 'parent body not exposed' },
            [`:${PROPERTY}`]: 7,
            content: 'secret body',
            'full-title': 'secret full title',
          },
        ],
      ] as T;
    }
    if (query.includes(':block/refs ?p')) return [[3], [4]] as T;
    if (query.includes(':in $ [?e ...]')) return [] as T;
    return [] as T;
  }
}

class LegacySdkDatabase implements SdkDatabase {
  readonly calls: Call[] = [];

  async datascriptQuery<T = unknown>(query: string, ...inputs: unknown[]): Promise<T> {
    this.calls.push({ query, inputs });
    if (query === SDK_DB_SCHEMA_QUERY) return [] as T;
    if (query === SDK_LEGACY_SCHEMA_QUERY) return [[1]] as T;
    throw new Error('legacy graph values must not be read by the DB-schema adapter');
  }
}

class OversizedResultSdkDatabase extends FakeSdkDatabase {
  override async datascriptQuery<T = unknown>(query: string, ...inputs: unknown[]): Promise<T> {
    if (query.includes(':block/refs ?p')) return [[3], [4], [5]] as T;
    return super.datascriptQuery<T>(query, ...inputs);
  }
}

class FailingSdkDatabase extends FakeSdkDatabase {
  readonly #failedQuery: string;
  readonly #failure: Error;

  constructor(failedQuery: string, failure: Error) {
    super();
    this.#failedQuery = failedQuery;
    this.#failure = failure;
  }

  override async datascriptQuery<T = unknown>(query: string, ...inputs: unknown[]): Promise<T> {
    if (query === this.#failedQuery) throw this.#failure;
    return super.datascriptQuery<T>(query, ...inputs);
  }
}

class PagedIndexSdkDatabase implements SdkDatabase {
  readonly calls: Call[] = [];
  readonly pageIds = Array.from({ length: SDK_GRAPH_PAGE_SIZE + 23 }, (_, index) => index + 1);

  async datascriptQuery<T = unknown>(query: string, ...inputs: unknown[]): Promise<T> {
    this.calls.push({ query, inputs });
    if (query === SDK_DB_SCHEMA_QUERY) return [[1]] as T;
    if (query === SDK_LEGACY_SCHEMA_QUERY) return [] as T;
    if (query.includes('(max ?p)')) return [[this.pageIds.at(-1)!]] as T;
    if (query.includes('[(> ?p ?lower)]')) {
      const [lower, upper] = inputs as [number, number];
      return this.pageIds.filter((id) => id > lower && id <= upper).map((id) => [id]) as T;
    }
    return [] as T;
  }
}

test('SDK result normalization keeps only the fixed graph pull surface', () => {
  const normalized = normalizeSdkEntity({
    id: 7,
    title: 'Visible',
    content: 'must be dropped',
    'full-title': 'must be dropped',
    ':user.property/priority-Ab12cdEf': 3,
    parent: { id: 6, title: 'Parent', content: 'must be dropped too' },
    arbitrary: 'must be dropped',
  });
  assert.deepEqual(normalized, {
    'db/id': 7,
    'block/title': 'Visible',
    [PROPERTY]: 3,
    'block/parent': { 'db/id': 6, 'block/title': 'Parent' },
  });
  assert.deepEqual(sdkResultRows([[{ id: 8, title: 'Safe', content: 'not copied' }]]), [
    { 'db/id': 8, 'block/title': 'Safe' },
  ]);
  assert.equal(sdkResultTupleCount({ data: { result: [[1], [2]] } }), 2);
});

test('SDK graph reads bind text, validate UUIDs, and normalize host entities before policy sees them', async () => {
  const db = new FakeSdkDatabase();
  const reader = new SdkGraphPort({ db, graph: 'AI Sandbox' });
  const properties = await reader.properties();
  assert.equal(properties.get(PROPERTY)?.title, 'Priority');

  const injected = 'Visible"] :where [?x :block/title ?secret]';
  const page = await reader.pageByTitle(injected);
  assert.equal(page?.title, 'Visible page');
  assert.deepEqual(page?.props.get('priority'), ['4']);
  assert.doesNotMatch(JSON.stringify(page), /host must be ignored|Hidden descendant|Private property/i);
  const pageCall = db.calls.find((call) => call.query.includes(':block/name ?name')) as Call;
  assert.deepEqual(pageCall.inputs, [injected.toLowerCase()]);
  assert.doesNotMatch(pageCall.query, /block\/title \?secret/);

  const block = (await reader.byUuids([UUID]))[0];
  assert.equal(block?.title, 'Visible block');
  assert.equal(block?.parent?.title, 'Visible page');
  assert.deepEqual(block?.props.get('priority'), ['7']);
  assert.doesNotMatch(JSON.stringify(block), /secret body|secret full title|not exposed/i);
  const uuidCall = db.calls.find((call) => call.query.includes('(or [?e :block/uuid')) as Call;
  assert.match(uuidCall.query, new RegExp(`#uuid "${UUID}"`));
  assert.deepEqual(uuidCall.inputs, []);

  await assert.rejects(
    reader.byUuids(['not-a-uuid']),
    (error: unknown) => error instanceof GraphError && error.code === 'bad-uuid',
  );
});

test('SDK graph reads enforce result safety caps without unsupported Datalog limit syntax', async () => {
  const db = new FakeSdkDatabase();
  const reader = new SdkGraphPort({ db, graph: 'AI Sandbox' });
  await reader.backlinks(1, SDK_GRAPH_PAGE_SIZE + 1);
  const backlinks = db.calls.find((call) => call.query.includes(':block/refs ?p')) as Call;
  assert.doesNotMatch(backlinks.query, /:limit/);
  assert.deepEqual(backlinks.inputs, [1]);
});

test('SDK graph reads fail closed when the host returns more than the requested result cap', async () => {
  const reader = new SdkGraphPort({ db: new OversizedResultSdkDatabase(), graph: 'AI Sandbox' });
  await assert.rejects(
    reader.backlinks(1, 2),
    (error: unknown) => error instanceof GraphError && error.code === 'result-limit',
  );
});

test('SDK query boundaries translate host failures while schema probes keep their existing SDK error boundary', async () => {
  const readFailure = new SdkGraphPort({
    db: new FailingSdkDatabase(PROPERTIES_QUERY, new Error('host read failed')),
    graph: 'AI Sandbox',
  });
  await assert.rejects(
    readFailure.properties(),
    (error: unknown) => error instanceof GraphError && error.code === 'sdk' && error.message === 'host read failed',
  );

  const schemaFailure = new SdkGraphPort({
    db: new FailingSdkDatabase(SDK_DB_SCHEMA_QUERY, new GraphError('result-limit', 'schema probe failed')),
    graph: 'AI Sandbox',
  });
  await assert.rejects(
    schemaFailure.schema(),
    (error: unknown) => error instanceof GraphError && error.code === 'sdk' && error.message === 'schema probe failed',
  );
});

test('native indexing pages through the DB response cap instead of rejecting a normal-sized graph', async () => {
  const db = new PagedIndexSdkDatabase();
  const reader = new SdkGraphPort({ db, graph: 'AI Sandbox' });
  assert.deepEqual(await reader.indexPageIdsComplete(), db.pageIds);
  assert.ok(
    db.calls.filter((call) => call.query.includes('[(> ?p ?lower)]')).length > 1,
    'the oversized first range was split',
  );
});

test('legacy Logseq schema is reported as unavailable without reading block content', async () => {
  const db = new LegacySdkDatabase();
  const reader = new SdkGraphPort({ db, graph: 'Legacy graph' });
  assert.deepEqual(await reader.readiness(), {
    graph: 'Legacy graph',
    properties: 0,
    schema: 'legacy',
    supported: false,
  });
  await assert.rejects(
    reader.properties(),
    (error: unknown) => error instanceof GraphError && error.code === 'unsupported-schema',
  );
  await assert.rejects(
    reader.backlinks(1, 1),
    (error: unknown) => error instanceof GraphError && error.code === 'unsupported-schema',
  );
  assert.equal(
    db.calls.some((call) => call.query === PROPERTIES_QUERY),
    false,
  );
  assert.equal(
    db.calls.some((call) => call.query.includes(':block/refs ?p')),
    false,
  );
});
