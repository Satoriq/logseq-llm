import type { Server } from 'node:http';
import { createRuntime } from '../application/bridge-runtime/index.ts';
import type { Runtime } from '../application/bridge-runtime/index.ts';
import { agentControllerFor } from '../automation/agent-control.ts';
import { isBridgeHealthy } from '../automation/bridge-process.ts';
import { createMicrophoneLauncher, defaultMicrophoneLauncherDeps } from '../automation/microphone-launcher/index.ts';
import { BRIDGE_NAME, BRIDGE_VERSION, MAX_PORT, MIN_PORT } from '../configuration/bridge-configuration/index.ts';
import { shutdown } from '../http/bridge-http-server/index.ts';
import { log, startErrorDocument } from '../observability/bridge-logger/index.ts';
import { createPanelPairing, PAIRING_REQUEST_FILE } from '../security/panel-pairing/index.ts';
import { loadOrCreateTokens } from '../security/token-authentication/index.ts';
import { readFlagValue } from './command-arguments.ts';
import type { CommandContext } from './command-arguments.ts';

const FORCED_EXIT_DELAY_MS = 3_000;
/** The Bridge that is being replaced needs a moment to stop; until then both would use the same data. */
const REPLACE_FLAG = '--replace';
const REPLACE_WAIT_MS = 15_000;
const REPLACE_POLL_MS = 250;

/** `start`: serves the panel and connected apps until it is told to stop. */
export async function runStartCommand(context: CommandContext): Promise<void> {
  const { args, config, paths } = context;
  const port = requestedPort(args, config.port);
  if (args.includes(REPLACE_FLAG)) await waitForOldBridge(port);

  const diagnostics = startErrorDocument(paths.logs);
  const runtime = await createRuntime({
    config,
    paths,
    tokens: await loadOrCreateTokens(paths.tokens),
    ...systemControls(context, port),
  });
  const actualPort = await listenOrExit(runtime, port);
  log.info(`${BRIDGE_NAME} ${BRIDGE_VERSION} listening on http://127.0.0.1:${actualPort}`, {
    dataDir: paths.root,
    allowedOrigins: config.allowedOrigins,
    graph: config.graph,
  });
  stopOnSignals(runtime, () => diagnostics.flush());
}

async function waitForOldBridge(port: number): Promise<void> {
  for (let waited = 0; waited < REPLACE_WAIT_MS && (await isBridgeHealthy(port)); waited += REPLACE_POLL_MS) {
    await new Promise((resolve) => setTimeout(resolve, REPLACE_POLL_MS));
  }
}

function requestedPort(args: readonly string[], configuredPort: number): number {
  const flag = readFlagValue(args, '--port');
  const port = flag !== undefined ? Number(flag) : configuredPort;
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) throw new Error('--port must be 1024-65535');

  return port;
}

/**
 * A plugin may manage only the login agent that launched this exact configured bridge, and pair only with
 * it. A one-off `start --port` is deliberately given neither.
 */
function systemControls(
  { config, paths }: CommandContext,
  port: number,
): Pick<Parameters<typeof createRuntime>[0], 'agentControl' | 'microphoneLauncher' | 'pairing'> {
  if (port !== config.port) return {};

  const microphoneLauncher = createMicrophoneLauncher(defaultMicrophoneLauncherDeps());
  return {
    agentControl: agentControllerFor({ paths, port }),
    pairing: createPanelPairing({ file: PAIRING_REQUEST_FILE, userId: process.getuid?.() }),
    ...(microphoneLauncher ? { microphoneLauncher } : {}),
  };
}

async function listenOrExit(runtime: Runtime, port: number): Promise<number> {
  try {
    return await runtime.listen(port);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;

    process.stderr.write(`${BRIDGE_NAME}: port ${port} is already in use (another bridge running?).\n`);
    // Under the login agent, exit "successfully" so launchd or systemd doesn't retry every 10 s.
    process.exit(process.env.LOGSEQ_AI_AGENT === '1' ? 0 : 1);
  }
}

function stopOnSignals(
  { server, turns }: { server: Server; turns: Runtime['turns'] },
  flush: () => Promise<void>,
): void {
  const stop = (): void => {
    log.info('shutting down');
    turns.cancelAll();
    void shutdown(server)
      .then(flush)
      .then(() => process.exit(0));
    setTimeout(() => process.exit(0), FORCED_EXIT_DELAY_MS).unref();
  };

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
