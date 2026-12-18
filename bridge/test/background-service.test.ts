import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createServiceController, runService } from '../src/automation/background-service/index.ts';
import type { ServiceDeps } from '../src/automation/background-service/index.ts';
import {
  autostartEntry,
  linuxServicePaths,
  systemdUnit,
} from '../src/automation/background-service/linux-service-files.ts';
import { startupScript, windowsServicePath } from '../src/automation/background-service/windows-service-files.ts';
import { BRIDGE_SCRIPT } from '../src/automation/bridge-process.ts';
import { runtimeEnvironment, runtimeProgram } from '../src/runtime/logseq-runtime.ts';

type Computer = { hasSystemd?: boolean; canUnitRun?: boolean; stopsOnRequest?: boolean; isOn?: boolean };

/** A pretend Linux or Windows computer with its own home folder. */
async function computer(
  platform: ServiceDeps['platform'],
  { hasSystemd = true, canUnitRun = true, stopsOnRequest = true, isOn = false }: Computer = {},
) {
  const home = await mkdtemp(join(tmpdir(), 'lsai service '));
  const events: string[] = [];
  const lines: string[] = [];
  let isRunning = isOn;
  const dependencies: ServiceDeps = {
    platform,
    home,
    configFolder: join(home, 'config'),
    node: '/usr/bin/node',
    script: '/home/alice/plugin/bridge/bin/logseq-ai-bridge.ts',
    environment: { LOGSEQ_AI_AGENT: '1', PATH: '/usr/bin:/bin' },
    logFile: join(home, 'logs', 'bridge.log'),
    port: 47615,
    isService: true,
    systemctl: async (args) => {
      events.push(`systemctl ${args.join(' ')}`);
      if (!hasSystemd) return { ok: false, out: 'Failed to connect to bus' };
      if (args[0] === 'restart') isRunning = canUnitRun;
      if (args[0] === 'stop') isRunning = false;
      return { ok: true, out: '' };
    },
    launch: async () => {
      events.push('launch');
      isRunning = true;
    },
    stopRunning: async () => {
      events.push('ask to stop');
      if (stopsOnRequest) isRunning = false;
    },
    stopSelf: () => {
      events.push('stop self');
      isRunning = false;
    },
    health: async () => isRunning,
    sleep: () => new Promise((resolve) => setTimeout(resolve, 1)),
    out: (line) => void lines.push(line),
  };
  const files = {
    ...linuxServicePaths(dependencies.configFolder),
    startup: windowsServicePath(dependencies.configFolder),
  };
  const read = (file: string): Promise<string | null> => readFile(file, 'utf8').catch(() => null);
  return { dependencies, events, lines, files, read, isRunning: () => isRunning };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

test('Linux: systemd starts the Bridge where it works', async () => {
  const linux = await computer('linux');
  assert.equal(await runService('install', linux.dependencies), true);
  assert.match((await linux.read(linux.files.unit)) ?? '', /WantedBy=default\.target/);
  assert.equal(await linux.read(linux.files.autostart), null);
  assert.deepEqual(linux.events, [
    'systemctl daemon-reload',
    'systemctl enable logseq-ai-bridge.service',
    'systemctl restart logseq-ai-bridge.service',
  ]);
});

test('Linux without a user systemd: the autostart folder and a direct start, and no unit is left', async () => {
  const linux = await computer('linux', { hasSystemd: false });
  assert.equal(await runService('install', linux.dependencies), true);
  assert.equal(await linux.read(linux.files.unit), null);
  assert.match((await linux.read(linux.files.autostart)) ?? '', /Exec=env .* agent start/);
  assert.ok(linux.events.includes('launch'));
});

test('Linux: a unit that systemd cannot run is replaced by the autostart folder', async () => {
  const linux = await computer('linux', { canUnitRun: false });
  assert.equal(await runService('install', linux.dependencies), true);
  assert.equal(await linux.read(linux.files.unit), null);
  assert.ok(await linux.read(linux.files.autostart));
  assert.equal(linux.events.at(-1), 'launch');
});

test('a login folder that cannot be written still leaves a running Bridge, and says so', async () => {
  for (const platform of ['linux', 'win32'] as const) {
    const { dependencies, events, lines } = await computer(platform);
    await writeFile(dependencies.configFolder, 'a file where the folder should be');
    assert.equal(await runService('install', dependencies), true);
    assert.ok(events.includes('launch'));
    assert.match(lines.join('\n'), /does not start at login/);
  }
});

test('Windows: one file in the Startup folder, and uninstall removes it and stops the Bridge', async () => {
  const windows = await computer('win32');
  assert.equal(await runService('install', windows.dependencies), true);
  assert.ok(await windows.read(windows.files.startup));
  assert.equal(await runService('status', windows.dependencies), true);
  assert.equal(await runService('uninstall', windows.dependencies), true);
  assert.equal(await windows.read(windows.files.startup), null);
  assert.equal(windows.isRunning(), false);
  assert.equal(
    windows.events.some((event) => event.startsWith('systemctl')),
    false,
  );
});

test('installing over a running Bridge stops it first, and gives up when it does not stop', async () => {
  const running = await computer('win32', { isOn: true });
  assert.equal(await runService('install', running.dependencies), true);
  assert.deepEqual(running.events, ['ask to stop', 'launch']);

  const stuck = await computer('win32', { isOn: true, stopsOnRequest: false });
  assert.equal(await runService('install', stuck.dependencies), false);
  assert.deepEqual(stuck.events, ['ask to stop']);
  assert.match(stuck.lines.join('\n'), /does not stop/);
});

test('the login file starts the Bridge only when none answers', async () => {
  const windows = await computer('win32');
  await runService('start', windows.dependencies);
  await runService('start', windows.dependencies);
  assert.deepEqual(windows.events, ['launch']);
  assert.equal(await runService('format-disk', windows.dependencies), false);
  assert.match(windows.lines.join('\n'), /usage: agent install/);
});

test('the panel’s Reinstall, Restart and Uninstall replace or end the Bridge after the reply', async () => {
  const windows = await computer('win32', { isOn: true });
  const controller = createServiceController(windows.dependencies);
  assert.equal((await controller.status()).installed, false);
  const installed = await controller.install();
  assert.equal(installed.status.installed, true);
  assert.deepEqual(windows.events, [], 'nothing happens before the reply');
  await settle();
  assert.deepEqual(windows.events, ['launch', 'stop self']);

  await controller.uninstall?.();
  await settle();
  assert.equal(windows.events.at(-1), 'stop self');
  assert.equal((await controller.status()).installed, false);

  const linux = await computer('linux', { isOn: true });
  const linuxController = createServiceController(linux.dependencies);
  await linuxController.install();
  await settle();
  linux.events.length = 0;
  await linuxController.restart();
  await settle();
  assert.deepEqual(linux.events, ['systemctl restart --no-block logseq-ai-bridge.service', 'stop self']);
});

test('systemd unit: paths and values cannot add words, variables or specifiers', () => {
  const unit = systemdUnit({
    node: '/home/a b/100%/no"de$HOME',
    script: '/home/a b/plug\\in/bridge/bin/logseq-ai-bridge.ts',
    environment: { PATH: '/a b:/c%d$e' },
    logFile: '/home/a b/50%/bridge.log',
  });
  assert.match(
    unit,
    /^ExecStart="\/home\/a b\/100%%\/no\\"de\$\$HOME" "\/home\/a b\/plug\\\\in\/.*" start --replace$/m,
  );
  assert.match(unit, /^Environment="PATH=\/a b:\/c%%d\$e"$/m);
  assert.match(unit, /^StandardOutput=append:\/home\/a b\/50%%\/bridge\.log$/m);
});

test('a line break in a path is refused, so it cannot add a line to a service file', async () => {
  const linux = await computer('linux');
  await assert.rejects(
    runService('install', { ...linux.dependencies, script: '/x\nExecStart=/evil' }),
    /not a usable absolute path/,
  );
  await assert.rejects(
    runService('install', { ...linux.dependencies, environment: { PATH: '/bin\nExecStart=/evil' } }),
    /line break/,
  );
  assert.equal(await linux.read(linux.files.unit), null);
});

/** Undoes the two quotings of an `Exec` line, as the desktop entry specification describes them. */
function parseExec(entry: string): string[] {
  const value = (/^Exec=(.*)$/m.exec(entry)?.[1] ?? '').replaceAll('\\\\', '\\').replaceAll('%%', '%');
  return [...value.matchAll(/"((?:\\.|[^"\\])*)"|(\S+)/g)].map(([, quoted, plain]) =>
    quoted === undefined ? (plain ?? '') : quoted.replace(/\\(.)/g, '$1'),
  );
}

test('autostart entry: the same words come out that went in', () => {
  const node = '/home/a b/`x`$HOME/no"de\\100%';
  const entry = autostartEntry({ node, script: '/p/logseq-ai-bridge.ts', environment: { PATH: '/a b:/c' } });
  assert.deepEqual(parseExec(entry), ['env', 'PATH=/a b:/c', node, '/p/logseq-ai-bridge.ts', 'agent', 'start']);
});

test('Windows startup file: the home folder stays a variable and % is doubled', () => {
  const script = startupScript(
    {
      node: 'C:\\Users\\Андрій\\AppData\\Local\\Programs\\Logseq\\Logseq.exe',
      script: 'c:\\users\\андрій\\.logseq\\plugins\\100%\\bridge\\bin\\logseq-ai-bridge.ts',
      environment: { LOGSEQ_AI_AGENT: '1', ELECTRON_RUN_AS_NODE: '1' },
    },
    'C:\\Users\\Андрій',
  );
  assert.equal(script.includes('Андрій'), false);
  assert.ok(script.startsWith('@echo off\r\n'));
  assert.ok(script.includes('set "ELECTRON_RUN_AS_NODE=1"\r\n'));
  assert.ok(
    script.includes(
      '"%USERPROFILE%\\AppData\\Local\\Programs\\Logseq\\Logseq.exe" "%USERPROFILE%\\.logseq\\plugins\\100%%\\bridge\\bin\\logseq-ai-bridge.ts" agent start\r\n',
    ),
  );
  assert.throws(() => startupScript({ node: 'C:\\a"b.exe', script: 'C:\\x.ts', environment: {} }, 'C:\\Users\\x'));
});

test('an AppImage is started by its own file, not by the folder it unpacks into', () => {
  const environment = { APPIMAGE: '/home/alice/Logseq.AppImage' };
  const { electron: _electron, ...plainNode } = process.versions;
  assert.equal(runtimeProgram({ ...process.versions, electron: '42.0.0' }, environment), environment.APPIMAGE);
  assert.equal(runtimeProgram(plainNode as NodeJS.ProcessVersions, environment), process.execPath);
});

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

/** Every Node started with this says it is Linux, so the real programs and files below also run on a Mac. */
const PRETEND_LINUX = `--import=data:text/javascript,${encodeURIComponent("Object.defineProperty(process,'platform',{value:'linux'})")}`;
/** Logseq's Node uses parts of the real system that the pretence cannot change. */
const canPretend = process.platform === 'linux' || (process.platform === 'darwin' && !process.versions.electron);

test('real processes: install, replace and uninstall on a pretend Linux', { skip: !canPretend }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'lsai real service '));
  const dataDir = join(home, 'data');
  const tools = join(home, 'tools');
  const port = await freePort();
  const isHealthy = async (): Promise<boolean> =>
    fetch(`http://127.0.0.1:${port}/v1/health`).then(
      (response) => response.ok,
      () => false,
    );
  for (const folder of [dataDir, tools]) await mkdir(folder, { recursive: true });
  // The real one would reach the services of whoever runs this test.
  await writeFile(join(tools, 'systemctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  await writeFile(join(dataDir, 'config.json'), JSON.stringify({ port }));
  const env = {
    HOME: home,
    PATH: `${tools}:${dirname(process.execPath)}:/usr/bin:/bin`,
    LOGSEQ_AI_DATA_DIR: dataDir,
    XDG_CONFIG_HOME: join(home, 'config'),
    NODE_OPTIONS: PRETEND_LINUX,
    ...runtimeEnvironment(),
  };
  // Without this, the commands below would reach the login service of whoever runs the tests on a Mac.
  const { stdout: platform } = await promisify(execFile)(process.execPath, ['-p', 'process.platform'], { env });
  assert.equal(platform.trim(), 'linux');
  const agent = (command: string) => promisify(execFile)(process.execPath, [BRIDGE_SCRIPT, 'agent', command], { env });

  try {
    assert.match((await agent('install')).stdout, /autostart folder/);
    assert.equal(await isHealthy(), true);
    await agent('install');
    assert.equal(await isHealthy(), true);
    const entry = await readFile(linuxServicePaths(env.XDG_CONFIG_HOME).autostart, 'utf8');
    await agent('uninstall');
    assert.equal(await isHealthy(), false);

    const [program = '', ...args] = parseExec(entry);
    // As at login: a bare environment, so the file itself has to bring the rest.
    const login = spawn(program, args, {
      env: { PATH: '/usr/bin:/bin', HOME: home, NODE_OPTIONS: PRETEND_LINUX },
      stdio: 'ignore',
    });
    await once(login, 'exit');
    for (let attempt = 0; attempt < 40 && !(await isHealthy()); attempt += 1)
      await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(await isHealthy(), true, 'the login file starts it too');
  } finally {
    await agent('uninstall').catch(() => undefined);
    await rm(home, { recursive: true, force: true });
  }
});
