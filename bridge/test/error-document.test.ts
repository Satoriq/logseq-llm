import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ErrorDocument } from '../src/observability/bridge-logger/error-document.ts';
import { startErrorDocument, log, recordFailedTurn } from '../src/observability/bridge-logger/index.ts';

async function directory(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'lsai-errors-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

test('error document includes sanitized context and failed step timings without raw metadata', async (t) => {
  const doc = startErrorDocument(await directory(t));
  log.warn('Attached context failed', {
    stage: 'ensure-graph',
    code: 'context.graph_read',
    exception: 'GraphError',
    graphCode: 'busy',
    attempt: 2,
  });
  log.warn('rejected origin', { origin: 'PRIVATE' });
  log.warn('Chat warning', { code: 'graph.retry' });
  log.warn('Codex event rejected', {
    version: '0.178.0',
    resumed: true,
    web: false,
    reason: 'Codex emitted an empty item',
  });
  recordFailedTurn({
    version: 1,
    chatId: 'PRIVATE',
    turnId: 'PRIVATE',
    provider: 'codex',
    model: 'PRIVATE',
    locality: 'cloud',
    effort: 'auto',
    startedAt: 100,
    durationMs: 250,
    outcome: 'error',
    steps: [
      {
        id: 'PRIVATE',
        kind: 'model',
        operation: 'PRIVATE',
        startedAt: 120,
        durationMs: 230,
        status: 'error',
        error: 'PRIVATE',
      },
    ],
  });
  await doc.flush();
  const text = await readFile(doc.file, 'utf8');
  assert.match(text, /context.graph_read.*ensure-graph.*attempt=2.*GraphError.*busy/);
  assert.match(text, /graph.retry/);
  assert.match(text, /resumed.*web off.*empty item/);
  assert.match(text, /Turn failed.*codex.*250 ms.*\+20 ms model error \(230 ms\)/);
  assert.doesNotMatch(text, /PRIVATE/);
});

test('serialized writes trim whole oldest entries across restarts without splitting UTF-8', async (t) => {
  const folder = await directory(t);
  const doc = new ErrorDocument(folder, 1000);
  for (let i = 0; i < 100; i++) doc.record('WARN', 'Проба ' + i);
  await doc.flush();
  const next = new ErrorDocument(folder, 1000);
  next.record('ERROR', 'last');
  await next.flush();
  const text = await readFile(next.file, 'utf8');
  assert.ok(Buffer.byteLength(text) <= 1000);
  assert.equal(text.match(/# Logseq AI error log/g)?.length, 1);
  assert.doesNotMatch(text, /Проба 0\n|�/);
  assert.match(text, /Проба 98\n- .*Проба 99\n- .*last\n$/);
  assert.ok(
    text
      .split('\n')
      .slice(4, -1)
      .every((line) => line.startsWith('- ')),
  );
});

test('default file cap trims at 50,000,000 bytes', async (t) => {
  const doc = new ErrorDocument(await directory(t));
  await writeFile(doc.file, 'oldest\n' + '- earlier event\n'.repeat(3125000));
  doc.record('ERROR', 'newest');
  await doc.flush();
  const size = (await stat(doc.file)).size;
  assert.ok(size <= 50_000_000 && size > 45_000_000);
  const text = await readFile(doc.file, 'utf8');
  assert.ok(!text.includes('oldest') && text.endsWith('newest\n'));
});

test('graph failure timeline includes worker counts, attempts and process details without CLI payloads', async (t) => {
  const { GraphDiagnostics } = await import('../src/tools/logseq-cli/diagnostics.ts');
  const { GraphGuard } = await import('../src/tools/graph-read-tools.ts');
  const { LogseqCli } = await import('../src/tools/logseq-cli/index.ts');
  const folder = await directory(t);
  const doc = startErrorDocument(folder);
  const diagnostics = new GraphDiagnostics();
  const result = {
    ok: true,
    exitCode: 0,
    durationMs: 17,
    stderr: 'PRIVATE',
    stdout: 'PRIVATE',
    json: {
      data: {
        servers: [
          { graph: 'PRIVATE', 'owner-source': 'electron' },
          { graph: 'PRIVATE', 'owner-source': 'cli' },
          { graph: 'PRIVATE', 'owner-source': 'PRIVATE' },
        ],
      },
    },
  };
  diagnostics.record('server list', result, 5000, 1, 17);
  diagnostics.record(
    'query',
    {
      ...result,
      ok: false,
      exitCode: 1,
      stderr: 'timed out PRIVATE',
      json: { error: { code: 'PRIVATE', message: 'PRIVATE' } },
    },
    5000,
    2,
    17,
  );
  diagnostics.record('upsert block', { ...result, json: null }, 5000, 1, 17);
  diagnostics.record('server list', { ...result, json: { data: {} } }, 5000, 1, 17);
  const guard = new GraphGuard({
    graph: 'PRIVATE-other',
    serverList: async () => result,
    registered: async () => false,
  });
  await assert.rejects(guard.selectOpenGraph('PRIVATE-other'), /could not find/);
  const cli = new LogseqCli({ bin: join(folder, 'PRIVATE'), writeGraphs: [], timeoutMs: 5000, concurrency: 1 });
  await cli.serverList().catch(() => undefined);
  await doc.flush();
  const text = await readFile(doc.file, 'utf8');
  assert.match(
    text,
    /query · timeout · exitCode=1 durationMs=17 json=parsed timeoutMs=5000 attempt=2 graphCode=other workers=3 electron=1 cli=1 other=1/,
  );
  assert.match(text, /upsert block · missing-json .*json=invalid/);
  assert.match(text, /server list · invalid-server-list/);
  assert.match(text, /Graph discovery · selected worker absent/);
  assert.match(text, /Graph selection · graph-unavailable/);
  assert.match(text, /server list · (ENOENT|launch-error)/);
  assert.doesNotMatch(text, /PRIVATE/);
});
