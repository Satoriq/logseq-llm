import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPTS = fileURLToPath(new URL('../scripts/', import.meta.url));
const SETUP_APP = 'scripts/logseq-ai-setup.app/Contents/MacOS/setup-bridge';
const UNINSTALL_APP = 'scripts/logseq-ai-uninstall.app/Contents/MacOS/uninstall-bridge';
const LOGSEQ_RUNTIME = 'Contents/Frameworks/Logseq Helper.app/Contents/MacOS/Logseq Helper';
const LOGIN_SERVICE = 'Library/LaunchAgents/local.logseq-ai.bridge.plist';
const TOKEN = 'fixture-token-that-must-not-be-logged';

type SetupRun = {
  exitCode: number;
  log: string;
  logMode: number;
  commands: string[];
  alert: string;
  result: string;
  hasLoginService: boolean;
};
type AppRunOptions = { app?: string; bridgeExitCode?: number; hasLogseq?: boolean };

/** A pretend Bridge: it writes down how it was called and fails on request. */
function fakeBridge(commandsFile: string, exitCode: number): string {
  return `import { appendFileSync } from 'node:fs';
const [name, action] = process.argv.slice(2);
appendFileSync(${JSON.stringify(commandsFile)}, [name, action, process.env.ELECTRON_RUN_AS_NODE ?? 'node', process.env.PATH].join(' ') + '\\n');
console.log(name === 'token' ? ${JSON.stringify(TOKEN)} : 'the fake bridge says no');
process.exit(${exitCode});
`;
}

async function readText(file: string): Promise<string> {
  return readFile(file, 'utf8').catch(() => '');
}

/** Logseq's runtime: it acts as Node only with the variable, and otherwise would open a window. */
async function writeFakeLogseq(app: string): Promise<void> {
  const runtime = join(app, LOGSEQ_RUNTIME);
  await mkdir(dirname(runtime), { recursive: true });
  const script = `#!/bin/sh\n[ "$ELECTRON_RUN_AS_NODE" = 1 ] || exit 9\nexec '${process.execPath}' "$@"\n`;
  await writeFile(runtime, script, { mode: 0o755 });
}

/** Runs an app's script for a pretend user and plugin folder with spaces, from a bare PATH as macOS does. */
async function runApp({ app = SETUP_APP, bridgeExitCode = 0, hasLogseq = false }: AppRunOptions): Promise<SetupRun> {
  const root = await mkdtemp(join(tmpdir(), 'lsai setup app '));
  const home = join(root, 'home');
  const plugin = join(root, 'my plugin');
  const tools = join(root, 'tools');
  const guard = join(root, 'guard');
  const commandsFile = join(root, 'commands.txt');
  const alertFile = join(root, 'alert.txt');
  const logseqApp = join(root, 'My Logseq.app');
  const loginService = join(home, LOGIN_SERVICE);

  try {
    await cp(SCRIPTS, join(plugin, 'scripts'), { recursive: true });
    for (const directory of [tools, guard, dirname(loginService), join(plugin, 'bridge/bin')])
      await mkdir(directory, { recursive: true });
    await writeFile(join(plugin, 'bridge/bin/logseq-ai-bridge.ts'), fakeBridge(commandsFile, bridgeExitCode));
    await writeFile(join(tools, 'osascript'), `#!/bin/sh\nprintf '%s\\n' "$@" >'${alertFile}'\n`, { mode: 0o755 });
    if (hasLogseq) await writeFakeLogseq(logseqApp);

    await writeFile(loginService, 'fixture');
    // First in every PATH: the real one would stop the Bridge of whoever runs this test.
    await writeFile(join(guard, 'launchctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const loginPath = [guard, tools, dirname(process.execPath), '/usr/bin', '/bin'].join(':');
    await writeFile(join(home, '.bash_profile'), `echo "welcome banner"\nexport PATH='${loginPath}'\n`);
    const env = {
      HOME: home,
      SHELL: '/bin/bash',
      PATH: `${guard}:/usr/bin:/bin:/usr/sbin:/sbin`,
      LOGSEQ_APP: logseqApp,
    };
    const exitCode = await new Promise<number>((resolve) => {
      execFile(join(plugin, app), [], { env }, (error) => resolve(error ? Number(error.code) : 0));
    });
    const logFile = join(home, 'Library/Application Support/logseq-ai/logs/setup.log');
    return {
      exitCode,
      log: await readText(logFile),
      logMode: (await stat(logFile)).mode & 0o777,
      commands: (await readText(commandsFile)).trim().split('\n'),
      alert: await readText(alertFile),
      result: await readText(join(plugin, 'bridge/setup-result.txt')),
      hasLoginService: (await readText(loginService)) !== '',
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const isMacOS = process.platform === 'darwin';

test('the setup app installs with the login shell PATH and never asks for the token', { skip: !isMacOS }, async () => {
  const run = await runApp({});
  assert.equal(run.exitCode, 0, run.log);
  assert.equal(run.commands.length, 1);
  assert.match(run.commands[0] ?? '', /^agent install node .*tools:/);
  assert.match(run.log, /Using Node/);
  assert.equal(run.log.includes(TOKEN), false);
  assert.equal(run.logMode, 0o600);
  assert.equal(run.alert, '');
  assert.equal(run.result, 'ok');
});

test('Logseq’s own Node comes before any other, with the variable it needs', { skip: !isMacOS }, async () => {
  const run = await runApp({ hasLogseq: true });
  assert.equal(run.exitCode, 0, run.log);
  assert.match(run.log, /Using Logseq's built-in Node/);
  assert.match(run.commands[0] ?? '', /^agent install 1 /);
});

test('the uninstall app removes the login service without Node or the Bridge', { skip: !isMacOS }, async () => {
  const run = await runApp({ app: UNINSTALL_APP, bridgeExitCode: 3 });
  assert.equal(run.exitCode, 0, run.log);
  assert.equal(run.result, 'ok');
  assert.equal(run.hasLoginService, false);
  assert.deepEqual(run.commands, ['']);
});

test('setup on macOS never downloads a program', async () => {
  const library = await readFile(new URL('../scripts/lib.sh', import.meta.url), 'utf8');
  const ensureMacosNode = /^ensure_macos_node\(\) \{$[\s\S]*?^\}$/m.exec(library)?.[0] ?? '';
  assert.match(ensureMacosNode, /find_macos_logseq/);
  assert.doesNotMatch(ensureMacosNode, /install_official_node/);
  assert.match(library, /== 'Darwin' \]\]; then ensure_macos_node; else/);
});

test('a failed setup shows why and where the log is', { skip: !isMacOS }, async () => {
  const run = await runApp({ bridgeExitCode: 3 });
  assert.equal(run.exitCode, 1);
  assert.match(run.alert, /the fake bridge says no/);
  assert.match(run.alert, /setup\.log/);
  assert.equal(run.result, 'failed');
});

test('both apps are executable, start no window and have their own identity', async () => {
  for (const [name, executable] of [
    ['setup', 'setup-bridge'],
    ['uninstall', 'uninstall-bridge'],
  ]) {
    const app = new URL(`../scripts/logseq-ai-${name}.app/Contents/`, import.meta.url);
    assert.equal((await stat(new URL(`MacOS/${executable}`, app))).mode & 0o111, 0o111);
    const properties = await readFile(new URL('Info.plist', app), 'utf8');
    assert.match(properties, new RegExp(`<key>CFBundleExecutable</key>\\s*<string>${executable}</string>`));
    assert.match(properties, new RegExp(`<string>local\\.logseq-ai\\.${name}</string>`));
    assert.match(properties, /<key>LSUIElement<\/key>\s*<true\/>/);
  }
});
