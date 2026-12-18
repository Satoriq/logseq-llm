import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { GraphReader } from '../../src/graph/graph-reader/index.ts';
import { connectClient, readClientTokens } from '../../src/mcp/client-connections/index.ts';
import { Policy } from '../../src/policy/privacy-policy/index.ts';
import { LogseqCli } from '../../src/tools/logseq-cli/index.ts';
import { GraphGuard, readTools } from '../../src/tools/graph-read-tools.ts';
import type { ToolDef } from '../../src/tools/tool-contracts/index.ts';
import { FakeLogseq } from './fake-graph.ts';

/** Stands in for a write tool: shows a card, then reports the answer the way the real ones do. */
export const cardTool: ToolDef = {
  name: 'insert_blocks',
  description: 'write',
  inputSchema: { type: 'object' },
  kind: 'write',
  label: () => 'write',
  run: async (_args, ctx) => {
    if (!ctx.approve) throw new Error('no approve in the tool context');
    const { view, decision } = await ctx.approve({
      tool: 'insert_blocks',
      title: 'Add a block',
      target: 'page "AI Test"',
      body: { kind: 'text', text: 'x' },
      warnings: [],
    });
    const outcome = decision.decision === 'apply' ? 'applied' : 'rejected';
    ctx.resolved?.(view, outcome, decision.reason ?? '');
    return {
      text: outcome === 'applied' ? 'Applied: added a block' : `Not applied: ${decision.reason ?? ''}`,
      sentUuids: [],
      hiddenCount: 0,
    };
  },
};

/** A bridge on the fake graph with Claude Desktop connected. Nothing listens until you call rt.listen. */
export async function clientRuntime(): Promise<{
  rt: Runtime;
  paths: DataPaths;
  home: string;
  token: string;
  tokens: Tokens;
}> {
  const paths = dataPaths(await mkdtemp(join(tmpdir(), 'lsai-clients-')));
  const home = await mkdtemp(join(tmpdir(), 'lsai-home-'));
  await ensureDataDirs(paths);
  const tokens = await loadOrCreateTokens(paths.tokens);
  const config = mergeConfig(defaultConfig(), { graph: 'AI Sandbox' });
  const fake = new FakeLogseq();
  const reader = new GraphReader({ run: fake.run, graph: 'AI Sandbox' });
  const policy = new Policy({ deny: [], allow: [] });
  const guard = new GraphGuard({ graph: 'AI Sandbox', serverList: fake.serverList });
  // Write tools next to the reads, as in a real graph. Memory must stay out of a connected app's reach.
  const remember: ToolDef = {
    name: 'remember',
    description: 'memory',
    inputSchema: { type: 'object' },
    kind: 'write',
    label: () => 'memory',
    run: async () => {
      throw new Error('a connected app reached the memory tools');
    },
  };
  const readMemory: ToolDef = { ...remember, name: 'read_memory', kind: 'read' };
  const graph: Graph = {
    cli: new LogseqCli({ bin: '/bin/false', writeGraphs: [], timeoutMs: 1000, concurrency: 1 }),
    reader,
    policy,
    guard,
    tools: [
      ...readTools({ reader, policy, ensureGraph: () => guard.ensureGraphOpen() }),
      cardTool,
      remember,
      readMemory,
    ],
  };
  const rt = await createRuntime({ config, paths, tokens, graph });
  await connectClient('claude-desktop', {
    tokensFile: paths.mcpClients,
    home,
    node: '/opt/node',
    script: '/opt/bridge.ts',
  });
  return { rt, paths, home, tokens, token: (await readClientTokens(paths.mcpClients))['claude-desktop'] as string };
}
