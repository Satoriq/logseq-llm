import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import type {
  AgentController,
  AgentControlStatus,
  AgentDeps,
  AgentPlistOptions,
  DefaultAgentDepsOptions,
  LaunchctlResult,
} from './types.ts';
import { runtimeEnvironment } from '../../runtime/logseq-runtime.ts';
import { BRIDGE_SCRIPT, isBridgeHealthy } from '../bridge-process.ts';
import { toBytes } from '../../../../core/src/shared/units.ts';

const AMPERSAND = /&/g;
const LESS_THAN = /</g;
const GREATER_THAN = />/g;
const DOUBLE_QUOTE = /"/g;
const APOSTROPHE = /'/g;
const UNSAFE_PATH_CHARACTER = /[\n\r\0]/;
const LAUNCHCTL_STATE = /\bstate = (\w+)/;
const LAUNCHCTL_PROCESS_ID = /\bpid = (\d+)/;
const LAUNCHCTL_LAST_EXIT_CODE = /last exit code = ([^\n]+)/;

export { BRIDGE_SCRIPT } from '../bridge-process.ts';
export type { AgentControlAction, AgentController, AgentControlStatus, AgentDeps } from './types.ts';

/**
 * Start the bridge at login with a macOS LaunchAgent (plan §6, approved).
 *
 * `agent install` writes ONE file, ~/Library/LaunchAgents/local.logseq-ai.bridge.plist,
 * and loads it into your login session with launchctl. That session has your Keychain,
 * so claude's Pro login keeps working. launchd restarts the bridge if it crashes (not when it
 * exits cleanly). Output goes to <data>/logs/bridge.log. `agent uninstall` removes it all.
 *
 * Only launchctl is run, with fixed arguments (no shell).
 */

const HEALTH_POLL_MS = 500;
const HEALTH_POLLS_PER_SECOND = 2;
const HEALTH_WAIT_SECONDS = 10;
const RESTART_DELAY_MS = 600;
const UNLOAD_POLL_MS = 250;
const MAX_UNLOAD_POLLS = 40;
const STATUS_LOG_LINES = 15;

export const AGENT_LABEL = 'local.logseq-ai.bridge';
const MAX_LOG_BYTES = toBytes({ mebibytes: 5 });

function escapeXml(value: string): string {
  return value
    .replace(AMPERSAND, '&amp;')
    .replace(LESS_THAN, '&lt;')
    .replace(GREATER_THAN, '&gt;')
    .replace(DOUBLE_QUOTE, '&quot;')
    .replace(APOSTROPHE, '&apos;');
}

export function agentPlistPath(home: string): string {
  return join(home, 'Library', 'LaunchAgents', `${AGENT_LABEL}.plist`);
}

export function agentLogPath(logDir: string): string {
  return join(logDir, 'bridge.log');
}

/** The LaunchAgent property list. Every value is XML-escaped; paths with spaces are fine. */
export function agentPlist(options: AgentPlistOptions): string {
  for (const filePath of [options.node, options.script, options.logFile]) {
    if (!isAbsolute(filePath) || UNSAFE_PATH_CHARACTER.test(filePath)) {
      throw new Error(`not a usable absolute path: ${filePath}`);
    }
  }

  const asPlistString = (value: string): string => `<string>${escapeXml(value)}</string>`;
  const runtimeEntries = Object.entries(options.runtimeEnvironment ?? {});
  // Node's own folder first, so a `#!/usr/bin/env node` CLI finds the same Node. Logseq's has no `node` in it.
  const nodeDirectories = runtimeEntries.length === 0 ? [dirname(options.node)] : [];
  const launchPath = [...nodeDirectories, ...(options.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin').split(':')]
    .filter((pathEntry, index, entries) => pathEntry !== '' && entries.indexOf(pathEntry) === index)
    .join(':');
  const environmentEntries: [string, string][] = [
    ['LOGSEQ_AI_AGENT', '1'],
    ['PATH', launchPath],
    ...(options.env.LANG ? ([['LANG', options.env.LANG]] as [string, string][]) : []),
    ...(options.env.LOGSEQ_AI_DATA_DIR
      ? ([['LOGSEQ_AI_DATA_DIR', options.env.LOGSEQ_AI_DATA_DIR]] as [string, string][])
      : []),
    ...runtimeEntries,
  ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key>${asPlistString(AGENT_LABEL)}`,
    `  <key>ProgramArguments</key><array>${asPlistString(options.node)}${asPlistString(options.script)}${asPlistString('start')}</array>`,
    `  <key>WorkingDirectory</key>${asPlistString(dirname(dirname(options.script)))}`,
    `  <key>EnvironmentVariables</key><dict>${environmentEntries.map(([key, value]) => `<key>${escapeXml(key)}</key>${asPlistString(value)}`).join('')}</dict>`,
    '  <key>RunAtLoad</key><true/>',
    // Restart after a crash, not after a clean exit (e.g. port already taken by a Terminal bridge).
    '  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>',
    '  <key>ThrottleInterval</key><integer>10</integer>',
    `  <key>StandardOutPath</key>${asPlistString(options.logFile)}`,
    `  <key>StandardErrorPath</key>${asPlistString(options.logFile)}`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

export function realLaunchctl(args: string[]): Promise<LaunchctlResult> {
  return new Promise((resolve) => {
    execFile('/bin/launchctl', args, { shell: false, timeout: 15000, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ ok: !error, out: `${stdout}${stderr}`.trim() });
    });
  });
}

export function defaultAgentDeps(options: DefaultAgentDepsOptions): AgentDeps {
  return {
    platform: process.platform,
    home: homedir(),
    uid: process.getuid?.() ?? -1,
    node: process.execPath,
    env: {
      ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
      ...(process.env.LANG ? { LANG: process.env.LANG } : {}),
      ...(process.env.LOGSEQ_AI_DATA_DIR ? { LOGSEQ_AI_DATA_DIR: process.env.LOGSEQ_AI_DATA_DIR } : {}),
    },
    runtimeEnvironment: runtimeEnvironment(),
    dataDir: options.dataDir,
    logDir: options.logDir,
    port: options.port,
    launchctl: realLaunchctl,
    health: () => isBridgeHealthy(options.port),
    sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    out: (line) => process.stdout.write(`${line}\n`),
  };
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

function agentService(dependencies: AgentDeps): { target: string; service: string; plist: string; log: string } {
  if (dependencies.uid < 0) throw new Error('agent: could not tell your user id');

  const target = `gui/${dependencies.uid}`;
  return {
    target,
    service: `${target}/${AGENT_LABEL}`,
    plist: agentPlistPath(dependencies.home),
    log: agentLogPath(dependencies.logDir),
  };
}

/** A structured version of `agent status`, deliberately without log contents or filesystem paths. */
export async function agentControlStatus(dependencies: AgentDeps): Promise<AgentControlStatus> {
  if (dependencies.platform !== 'darwin' || dependencies.uid < 0) {
    return {
      supported: false,
      installed: false,
      loaded: false,
      state: null,
      pid: null,
      lastExit: null,
      bridgeHealthy: false,
    };
  }

  const { service, plist } = agentService(dependencies);
  const [installed, launchctlStatus, bridgeHealthy] = await Promise.all([
    fileExists(plist),
    dependencies.launchctl(['print', service]),
    dependencies.health(),
  ]);
  const state = LAUNCHCTL_STATE.exec(launchctlStatus.out)?.[1] ?? null;
  const pid = Number(LAUNCHCTL_PROCESS_ID.exec(launchctlStatus.out)?.[1]);
  const lastExit = LAUNCHCTL_LAST_EXIT_CODE.exec(launchctlStatus.out)?.[1]?.trim() ?? null;
  return {
    supported: true,
    installed,
    loaded: launchctlStatus.ok,
    state,
    pid: Number.isSafeInteger(pid) ? pid : null,
    lastExit,
    bridgeHealthy,
  };
}

async function waitHealthy(dependencies: AgentDeps, seconds: number): Promise<boolean> {
  for (let attempt = 0; attempt < seconds * HEALTH_POLLS_PER_SECOND; attempt++) {
    if (await dependencies.health()) return true;

    await dependencies.sleep(HEALTH_POLL_MS);
  }

  return false;
}

async function readLastLines(filePath: string, lineCount: number): Promise<string[]> {
  try {
    return (await readFile(filePath, 'utf8')).trimEnd().split('\n').slice(-lineCount);
  } catch {
    return [];
  }
}

/** Keeps the log from growing forever: emptied when it passes 5 MB, at (re)start. */
async function trimLog(filePath: string): Promise<void> {
  try {
    if ((await stat(filePath)).size > MAX_LOG_BYTES) await truncate(filePath, 0);
  } catch {
    // no log yet
  }
}

async function writeAgentPlist(dependencies: AgentDeps): Promise<void> {
  const { plist, log } = agentService(dependencies);
  await mkdir(dirname(plist), { recursive: true });
  await mkdir(dependencies.logDir, { recursive: true, mode: 0o700 });
  const content = agentPlist({
    node: dependencies.node,
    script: BRIDGE_SCRIPT,
    logFile: log,
    env: dependencies.env,
    ...(dependencies.runtimeEnvironment ? { runtimeEnvironment: dependencies.runtimeEnvironment } : {}),
  });
  // launchd refuses plists that others can write.
  await writeFile(plist, content, { mode: 0o644 });
}

/**
 * The panel reaches this only through the already-authenticated local bridge. It creates the
 * same plist as the CLI but intentionally permits this known, currently-serving bridge to hand
 * itself over to launchd after the HTTP response is delivered.
 */
async function installForCurrentBridge(dependencies: AgentDeps): Promise<AgentControlStatus> {
  if (dependencies.platform !== 'darwin') throw new Error('LaunchAgent control is available on macOS only.');

  const before = await agentControlStatus(dependencies);
  const { target, plist, log } = agentService(dependencies);

  if (!before.installed) {
    await writeAgentPlist(dependencies);
  }

  if (!before.loaded) {
    await trimLog(log);
    const bootstrap = await dependencies.launchctl(['bootstrap', target, plist]);
    if (!bootstrap.ok) throw new Error(`launchctl bootstrap failed: ${bootstrap.out}`);
  }

  return agentControlStatus(dependencies);
}

/** Ask launchd to replace this bridge shortly after its authenticated HTTP reply is on the wire. */
function scheduleAgentRestart(dependencies: AgentDeps): void {
  const { service } = agentService(dependencies);
  const timer = setTimeout(() => {
    void dependencies.launchctl(['kickstart', '-k', service]).then((result) => {
      if (!result.ok) dependencies.out(`agent: restart request failed: ${result.out}`);
    });
    // Give the HTTP response enough time to leave the process before launchd stops it.
  }, RESTART_DELAY_MS);
  timer.unref?.();
}

/** Fixed, panel-safe controller. It cannot execute paths or arguments supplied by the panel. */
export function createAgentController(dependencies: AgentDeps): AgentController {
  return {
    status: () => agentControlStatus(dependencies),
    install: async () => {
      const status = await installForCurrentBridge(dependencies);
      if (!status.loaded) throw new Error('The LaunchAgent did not load.');

      scheduleAgentRestart(dependencies);
      return {
        status,
        scheduled: true,
        message: 'Launch at login was installed. The bridge is restarting under launchd.',
      };
    },
    restart: async () => {
      const status = await agentControlStatus(dependencies);
      if (!status.supported) throw new Error('LaunchAgent control is available on macOS only.');
      if (!status.loaded) throw new Error('The login agent is not running. Install it first.');

      scheduleAgentRestart(dependencies);
      return { status, scheduled: true, message: 'The bridge is restarting.' };
    },
  };
}

async function isLoaded(dependencies: AgentDeps): Promise<boolean> {
  return (await dependencies.launchctl(['print', agentService(dependencies).service])).ok;
}

/** bootout returns before launchd has finished unloading, and a bootstrap right after it fails with error 5. */
async function unloadAgent(dependencies: AgentDeps): Promise<void> {
  if (!(await isLoaded(dependencies))) return;

  await dependencies.launchctl(['bootout', agentService(dependencies).service]);

  for (let attempt = 0; attempt < MAX_UNLOAD_POLLS && (await isLoaded(dependencies)); attempt++) {
    await dependencies.sleep(UNLOAD_POLL_MS);
  }
}

/** Null when launchd refused the agent; otherwise whether the bridge then answered. */
async function loadAgent(dependencies: AgentDeps): Promise<{ isHealthy: boolean } | null> {
  const { target, plist, log } = agentService(dependencies);
  await trimLog(log);
  const bootstrapResult = await dependencies.launchctl(['bootstrap', target, plist]);

  if (!bootstrapResult.ok) {
    dependencies.out(`agent: launchctl bootstrap failed: ${bootstrapResult.out}`);
    return null;
  }

  return { isHealthy: await waitHealthy(dependencies, HEALTH_WAIT_SECONDS) };
}

async function installAgent(dependencies: AgentDeps): Promise<boolean> {
  const { port, node, out } = dependencies;

  if (!(await isLoaded(dependencies)) && (await dependencies.health())) {
    out(
      `agent: a bridge is already running on port ${port} (probably in a Terminal window). Stop it with Ctrl-C, then run "agent install" again.`,
    );
    return false;
  }

  await unloadAgent(dependencies);
  await writeAgentPlist(dependencies);
  const loaded = await loadAgent(dependencies);
  if (!loaded) return false;

  const { plist, log } = agentService(dependencies);
  out(`agent: installed ${plist}`);
  out(`       runs: ${node} ${BRIDGE_SCRIPT} start`);
  out(`       log:  ${log}`);
  out(
    loaded.isHealthy
      ? `agent: the bridge is running on port ${port} and will start at every login.`
      : `agent: installed, but the bridge didn't answer yet. Check: agent status`,
  );
  return loaded.isHealthy;
}

async function uninstallAgent(dependencies: AgentDeps): Promise<boolean> {
  const { service, plist } = agentService(dependencies);
  if (await isLoaded(dependencies)) await dependencies.launchctl(['bootout', service]);

  await rm(plist, { force: true });
  dependencies.out(`agent: removed. Start the bridge yourself from now on ("start").`);
  return true;
}

/** Reloads from the file, so a re-pulled bridge or changed settings take effect. */
async function restartAgent(dependencies: AgentDeps): Promise<boolean> {
  if (!(await fileExists(agentService(dependencies).plist))) {
    dependencies.out('agent: not installed. Run "agent install" first.');
    return false;
  }

  await unloadAgent(dependencies);
  const loaded = await loadAgent(dependencies);
  if (!loaded) return false;

  dependencies.out(
    loaded.isHealthy ? 'agent: restarted.' : 'agent: restarted, but the bridge does not answer. Check: agent status',
  );
  return loaded.isHealthy;
}

function loadedStateText(launchctlStatus: LaunchctlResult): string {
  if (!launchctlStatus.ok) return 'not loaded';

  const state = LAUNCHCTL_STATE.exec(launchctlStatus.out)?.[1] ?? '?';
  const processId = LAUNCHCTL_PROCESS_ID.exec(launchctlStatus.out)?.[1];
  const lastExit = LAUNCHCTL_LAST_EXIT_CODE.exec(launchctlStatus.out)?.[1];
  const details = [
    state,
    ...(processId ? [`pid ${processId}`] : []),
    ...(lastExit ? [`last exit ${lastExit.trim()}`] : []),
  ];
  return `loaded (${details.join(', ')})`;
}

async function reportAgentStatus(dependencies: AgentDeps): Promise<boolean> {
  const { service, plist, log } = agentService(dependencies);
  const isInstalled = await fileExists(plist);
  const launchctlStatus = await dependencies.launchctl(['print', service]);
  const isHealthy = await dependencies.health();
  dependencies.out(`agent: ${isInstalled ? 'installed' : 'not installed'}, ${loadedStateText(launchctlStatus)}`);
  dependencies.out(`bridge: ${isHealthy ? 'answering' : 'not answering'} on port ${dependencies.port}`);
  const logLines = await readLastLines(log, STATUS_LOG_LINES);

  if (logLines.length) {
    dependencies.out(`last log lines (${log}):\n${logLines.map((line) => `  ${line}`).join('\n')}`);
  }

  return isInstalled && isHealthy;
}

const AGENT_COMMANDS: ReadonlyMap<string, (dependencies: AgentDeps) => Promise<boolean>> = new Map([
  ['install', installAgent],
  ['uninstall', uninstallAgent],
  ['restart', restartAgent],
  ['status', reportAgentStatus],
]);

export async function runAgent(command: string, dependencies: AgentDeps): Promise<boolean> {
  if (dependencies.platform !== 'darwin') {
    dependencies.out('agent: LaunchAgents are a macOS feature. On this system, run "start" yourself.');
    return false;
  }

  const runCommand = AGENT_COMMANDS.get(command);

  if (!runCommand) {
    dependencies.out('usage: agent install | uninstall | restart | status');
    return false;
  }

  return runCommand(dependencies);
}
