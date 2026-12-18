import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRuntime } from '../../src/application/bridge-runtime/index.ts';
import type { Graph, Runtime } from '../../src/application/bridge-runtime/index.ts';
import { loadOrCreateTokens } from '../../src/security/token-authentication/index.ts';
import type { Tokens } from '../../src/security/token-authentication/index.ts';
import {
  dataPaths,
  defaultConfig,
  ensureDataDirs,
  mergeConfig,
} from '../../src/configuration/bridge-configuration/index.ts';
import type { DataPaths } from '../../src/configuration/bridge-configuration/index.ts';
import { Settings } from '../../src/configuration/bridge-settings/index.ts';
import { MemoryPage } from '../../src/memory/memory-page/index.ts';
import { memorySaving, sendsNamesOnly } from '../../src/memory/memory-saving/index.ts';
import { readMemoryTool } from '../../src/memory/read-memory-tool.ts';
import type { ToolDef } from '../../src/tools/tool-contracts/index.ts';
import { GraphReader } from '../../src/graph/graph-reader/index.ts';
import { Policy } from '../../src/policy/privacy-policy/index.ts';
import { LogseqCli } from '../../src/tools/logseq-cli/index.ts';
import { GraphGuard, readTools } from '../../src/tools/graph-read-tools.ts';
import { graphWrites } from '../../src/tools/graph-write-tools/index.ts';
import { FakeLogseq } from './fake-graph.ts';

const NO_BOXES = { writes: false, edits: false, deletes: false };
const FAKE_CLAUDE = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url));

export type WriteRuntime = {
  rt: Runtime;
  logseq: FakeLogseq;
  paths: DataPaths;
  tokens: Tokens;
  base: string;
  api: (method: string, path: string, body?: unknown, token?: string) => Promise<{ status: number; json: any }>;
};

/** A bridge on the fake graph, with the real write tools and a writable graph. `dir` reuses a data folder, like a restart. */
export async function writeRuntime(
  ollamaUrl: string,
  dir?: string,
  { withMemory = false } = {},
): Promise<WriteRuntime> {
  const paths = dataPaths(dir ?? (await mkdtemp(join(tmpdir(), 'lsai-writes-'))));
  await ensureDataDirs(paths);
  const tokens = await loadOrCreateTokens(paths.tokens);
  const config = mergeConfig(defaultConfig(), {
    graph: 'AI Sandbox',
    writeGraphs: ['AI Sandbox'],
    ollamaUrl,
    // The memory tests read tool results back, which need more room than the tool list leaves in 8K.
    ollamaContext: withMemory ? 32_768 : 8192,
    claudeBin: FAKE_CLAUDE,
  });
  const logseq = new FakeLogseq();
  const reader = new GraphReader({ run: logseq.run, graph: 'AI Sandbox' });
  const policy = new Policy({ deny: [], allow: [] });
  const guard = new GraphGuard({ graph: 'AI Sandbox', serverList: logseq.serverList });
  const ensureGraph = (): Promise<void> => guard.ensureGraphOpen();
  const reads = readTools({ reader, policy, ensureGraph });
  const getPage = reads.find((tool) => tool.name === 'get_page') as ToolDef;
  const memory = new MemoryPage({
    title: 'AI Memory',
    read: (locality) => getPage.run({ title: 'AI Memory', depth: 2, include_ids: true }, { locality }),
  });
  const settings = new Settings({ file: paths.settings, graph: 'AI Sandbox', fallback: () => NO_BOXES });
  const writes = graphWrites({
    run: logseq.run,
    reader,
    policy,
    ensureGraph,
    graph: 'AI Sandbox',
    writeGraphs: ['AI Sandbox'],
    runDir: paths.run,
    aiTag: 'ai',
    aiTagEnabled: () => settings.aiTagEnabled(),
    ...(withMemory
      ? {
          memory: {
            title: memory.title,
            invalidate: () => memory.invalidate(),
            savesSilently: (reply) =>
              memorySaving({
                store: rt.store,
                settings,
                areNamesOnly: (uuids) => sendsNamesOnly(reader, uuids),
              })(reply),
          },
        }
      : {}),
  });
  const graph: Graph = {
    cli: new LogseqCli({ bin: '/bin/false', writeGraphs: [], timeoutMs: 1000, concurrency: 1 }),
    reader,
    policy,
    guard,
    tools: [...reads, ...(withMemory ? [readMemoryTool(memory)] : []), ...writes.tools],
    actions: writes.actions,
    ...(withMemory ? { memory } : {}),
  };
  const rt: Runtime = await createRuntime({
    config,
    paths,
    tokens,
    graph,
    secrets: { has: async () => false, get: async () => null },
  });
  const base = `http://127.0.0.1:${await rt.listen(0)}`;
  const api: WriteRuntime['api'] = async (method, path, body, token = tokens.plugin) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, json: await r.json() };
  };
  return { rt, logseq, paths, tokens, base, api };
}
