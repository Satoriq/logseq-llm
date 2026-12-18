import { execFile, spawn } from 'node:child_process';
import { mkdir, open, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isRecord } from '../../../../core/src/shared/guards.ts';
import { toBytes } from '../../../../core/src/shared/units.ts';
import { OWNER_ONLY_DIRECTORY_MODE } from '../../security/file-modes.ts';
import { createLimitedProcessEnvironment, environmentValue } from '../../runtime/process-environment.ts';
import { runtimeEnvironment, runtimeProgram } from '../../runtime/logseq-runtime.ts';
import { BRIDGE_SCRIPT, isBridgeHealthy, LOGIN_START_VARIABLE } from '../bridge-process.ts';
import type { CommandResult, ServiceDeps, ServicePlatform, ServiceProgram } from './types.ts';

const SYSTEMCTL_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 2_000;
const FORCED_STOP_DELAY_MS = 5_000;
const STOP_POLL_MS = 250;
const MAX_LOG_BYTES = toBytes({ mebibytes: 5 });
const LOG_FILE = 'bridge.log';
const LOG_FILE_MODE = 0o600;
/** How systemctl finds this login session. */
const SYSTEMCTL_ENVIRONMENT_KEYS = ['HOME', 'PATH', 'LANG', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'] as const;
/** A login file starts with a bare environment; these make the Bridge find the same programs and data as now. */
const KEPT_VARIABLES: Readonly<Record<ServicePlatform, readonly string[]>> = {
  linux: ['PATH', 'LANG', 'LOGSEQ_AI_DATA_DIR'],
  win32: ['LOGSEQ_AI_DATA_DIR'],
};

export type ServiceDependencyOptions = {
  platform: ServicePlatform;
  logDir: string;
  port: number;
  /** This user's own panel token, which the running Bridge accepts. */
  readToken: () => Promise<string>;
};

function runSystemctl(args: string[]): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      'systemctl',
      ['--user', ...args],
      {
        shell: false,
        windowsHide: true,
        timeout: SYSTEMCTL_TIMEOUT_MS,
        encoding: 'utf8',
        env: createLimitedProcessEnvironment(SYSTEMCTL_ENVIRONMENT_KEYS),
      },
      (error, stdout, stderr) => resolve({ ok: !error, out: `${stdout}${stderr}`.trim() }),
    );
  });
}

/** The old log is started over once it is large. */
async function openLog(logFile: string): Promise<Awaited<ReturnType<typeof open>>> {
  await mkdir(dirname(logFile), { recursive: true, mode: OWNER_ONLY_DIRECTORY_MODE });
  const size = await stat(logFile).then(
    (details) => details.size,
    () => 0,
  );
  return open(logFile, size > MAX_LOG_BYTES ? 'w' : 'a', LOG_FILE_MODE);
}

async function launchBridge({ node, script, environment }: ServiceProgram, logFile: string): Promise<void> {
  const log = await openLog(logFile);

  try {
    await new Promise<void>((resolve, reject) => {
      const bridge = spawn(node, [script, 'start', '--replace'], {
        cwd: dirname(dirname(script)),
        detached: true,
        env: { ...process.env, ...environment },
        shell: false,
        stdio: ['ignore', log.fd, log.fd],
        windowsHide: true,
      });
      bridge.once('error', reject);
      bridge.once('spawn', () => {
        bridge.unref();
        resolve();
      });
    });
  } finally {
    await log.close();
  }
}

/** The process to end when the Bridge agreed to stop but did not; only its own answer names it. */
async function askToStop(port: number, token: string): Promise<number | null> {
  const response = await fetch(`http://127.0.0.1:${port}/v1/agent`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'stop' }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body: unknown = await response.json();
  const agent = isRecord(body) ? body.agent : undefined;
  const status = isRecord(agent) ? agent.status : undefined;
  return isRecord(status) && typeof status.pid === 'number' ? status.pid : null;
}

async function stopRunningBridge({ port, readToken }: ServiceDependencyOptions): Promise<void> {
  const processId = await askToStop(port, await readToken()).catch(() => null);
  if (processId === null || processId === process.pid) return;

  for (let waited = 0; waited < FORCED_STOP_DELAY_MS; waited += STOP_POLL_MS) {
    await sleep(STOP_POLL_MS);
    if (!(await isBridgeHealthy(port))) return;
  }

  try {
    process.kill(processId);
  } catch {
    // It ended in the meantime.
  }
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function configFolder(platform: ServicePlatform, home: string): string {
  return platform === 'win32'
    ? (environmentValue('APPDATA') ?? join(home, 'AppData', 'Roaming'))
    : (environmentValue('XDG_CONFIG_HOME') ?? join(home, '.config'));
}

function keptVariables(platform: ServicePlatform): Record<string, string> {
  const variables: Record<string, string> = {};

  for (const name of KEPT_VARIABLES[platform]) {
    const value = environmentValue(name);
    if (value !== undefined) variables[name] = value;
  }

  return variables;
}

export function defaultServiceDeps(options: ServiceDependencyOptions): ServiceDeps {
  const { platform, port } = options;
  const logFile = join(options.logDir, LOG_FILE);
  const program: ServiceProgram = {
    node: runtimeProgram(),
    script: BRIDGE_SCRIPT,
    environment: { [LOGIN_START_VARIABLE]: '1', ...keptVariables(platform), ...runtimeEnvironment() },
  };
  return {
    ...program,
    platform,
    home: homedir(),
    configFolder: configFolder(platform, homedir()),
    logFile,
    port,
    isService: process.env[LOGIN_START_VARIABLE] === '1',
    systemctl: runSystemctl,
    launch: () => launchBridge(program, logFile),
    stopRunning: () => stopRunningBridge(options),
    stopSelf: () => void process.emit('SIGTERM', 'SIGTERM'),
    health: () => isBridgeHealthy(port),
    sleep,
    out: (line) => process.stdout.write(`${line}\n`),
  };
}
