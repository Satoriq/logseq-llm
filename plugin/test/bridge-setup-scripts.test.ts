import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/** The Linux scripts run here for a pretend user; the Windows ones can only be checked as text on other systems. */

const SCRIPTS = fileURLToPath(new URL('../scripts/', import.meta.url));
const TOKEN = 'fixture-token';
const NODE_FOLDER = dirname(process.execPath);
const canRunBash = { skip: process.platform === 'win32' };

type LinuxUser = {
  ticket?: string;
  hasNode?: boolean;
  logseq?: string;
  bridgeExitCode?: number;
  args?: string[];
  image?: string;
};
type ScriptRun = { exitCode: number; output: string; commands: string[]; leftovers: string[] };

function fakeBridge(commandsFile: string, exitCode: number): string {
  return `import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(commandsFile)}, [...args, process.env.ELECTRON_RUN_AS_NODE ?? 'node'].join(' ') + '\\n');
if (args[0] === 'token') console.log(${JSON.stringify(TOKEN)});
process.exit(${exitCode});
`;
}

async function writeProgram(file: string, script: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

/** `logseq` is where its AppImage is, inside the pretend home folder; `image` is one that runs without its command. */
async function runOnLinux(script: string, user: LinuxUser = {}): Promise<ScriptRun> {
  const { hasNode = false, logseq, bridgeExitCode = 0, args = [], image } = user;
  const root = await mkdtemp(join(tmpdir(), 'lsai linux '));
  const home = join(root, 'home');
  const plugin = join(root, 'my plugin');
  const tools = join(root, 'tools');
  const commandsFile = join(root, 'commands.txt');
  const serviceFiles = [
    join(home, '.config/systemd/user/logseq-ai-bridge.service'),
    join(home, '.config/autostart/logseq-ai-bridge.desktop'),
  ];

  try {
    await cp(SCRIPTS, join(plugin, 'scripts'), { recursive: true });
    await mkdir(join(plugin, 'bridge/bin'), { recursive: true });
    await writeFile(join(plugin, 'bridge/bin/logseq-ai-bridge.ts'), fakeBridge(commandsFile, bridgeExitCode));
    await writeProgram(join(tools, 'uname'), '[ "$1" = -m ] && echo x86_64 || echo Linux');
    if (user.ticket) {
      await writeFile(join(plugin, 'bridge/setup-result.txt'), user.ticket);
      await writeProgram(join(tools, 'stat'), 'date +%s');
    }
    // Nothing here may reach the real services or the internet.
    for (const name of ['systemctl', 'curl', 'wget']) await writeProgram(join(tools, name), 'exit 1');

    const appImage = `[ "$ELECTRON_RUN_AS_NODE" = 1 ] || exit 9\nexec '${process.execPath}' "$@"`;
    if (image !== undefined) await writeProgram(join(home, image), appImage);

    if (logseq !== undefined) {
      const program = join(home, logseq);
      await writeProgram(program, appImage);
      await writeProgram(
        join(home, '.local/bin/logseq'),
        `# logseq-cli-managed\nset -eu\nELECTRON_RUN_AS_NODE=1 exec '${program}' -e 'const cli=require('\\''x'\\'');' -- "$@"`,
      );
    }

    for (const file of serviceFiles) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, 'fixture');
    }

    const env = {
      HOME: home,
      TMPDIR: root,
      ...(image === undefined ? {} : { APPIMAGE: join(home, image) }),
      PATH: [tools, ...(hasNode ? [NODE_FOLDER] : []), '/usr/bin', '/bin'].join(':'),
    };
    const [exitCode, output] = await new Promise<[number, string]>((resolve) => {
      execFile('/bin/bash', [join(plugin, 'scripts', script), ...args], { env }, (error, stdout, stderr) =>
        resolve([error ? Number(error.code) : 0, `${stdout}${stderr}`]),
      );
    });
    if (user.ticket === 'start-requested') {
      for (let i = 0; i < 100; i++) {
        if (await readFile(commandsFile, 'utf8').catch(() => '')) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    const left = await Promise.all(serviceFiles.map((file) => readFile(file, 'utf8').catch(() => '')));
    return {
      exitCode,
      output,
      commands: (await readFile(commandsFile, 'utf8').catch(() => '')).trim().split('\n'),
      leftovers: left.filter((text) => text !== ''),
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('Linux: an installed Node runs the Bridge, and the token is there in case pairing fails', canRunBash, async () => {
  const run = await runOnLinux('install-linux.sh', { hasNode: true, logseq: 'Apps/Logseq.AppImage' });
  assert.equal(run.exitCode, 0, run.output);
  assert.deepEqual(run.commands, ['agent install node', 'token node']);
  assert.match(run.output, new RegExp(TOKEN));
  const quiet = await runOnLinux('install-linux.sh', { hasNode: true, args: ['--no-token'] });
  assert.deepEqual(quiet.commands, ['agent install node']);
});

test('Linux without Node: Logseq’s own program runs the Bridge', canRunBash, async () => {
  const run = await runOnLinux('install-linux.sh', { logseq: 'My Apps/Logseq.AppImage' });
  assert.equal(run.exitCode, 0, run.output);
  assert.match(run.output, /Using Logseq's built-in Node/);
  assert.deepEqual(run.commands, ['agent install 1', 'token 1']);
});

test('Linux: the button finds the running AppImage, and never downloads a Node', canRunBash, async () => {
  const args = ['--no-token', '--no-download'];
  const run = await runOnLinux('install-linux.sh', { image: 'My Apps/Logseq-2.AppImage', args });
  assert.equal(run.exitCode, 0, run.output);
  assert.deepEqual(run.commands, ['agent install 1']);

  for (const image of [undefined, 'Apps/Other.AppImage']) {
    const without = await runOnLinux('install-linux.sh', { image, args });
    assert.notEqual(without.exitCode, 0);
    assert.doesNotMatch(without.output, /Downloading/);
    assert.match(without.output, /The setup command can download it/);
  }
});

test('Linux: a failed download stops the setup and says what to install', canRunBash, async () => {
  // A temporary AppImage folder is gone after Logseq quits, so it does not count.
  const run = await runOnLinux('install-linux.sh', { logseq: '.mount_Logseq/logseq' });
  assert.notEqual(run.exitCode, 0);
  assert.deepEqual(run.commands, ['']);
  assert.match(run.output, /with your package manager/);
  assert.doesNotMatch(run.output, /did not list/, 'it stops at the first failed step');
});

test('Linux: a Bridge that cannot run by itself can still run in a terminal', canRunBash, async () => {
  const run = await runOnLinux('install-linux.sh', { hasNode: true, bridgeExitCode: 1 });
  assert.equal(run.exitCode, 1);
  assert.match(run.output, /bash '.*my plugin\/scripts\/bridge\.sh' start/);
});

test('Linux: uninstall removes the login files with and without a Node', canRunBash, async () => {
  const withNode = await runOnLinux('uninstall-linux.sh', { hasNode: true, bridgeExitCode: 1 });
  assert.deepEqual([withNode.exitCode, withNode.commands, withNode.leftovers], [0, ['agent uninstall node'], []]);
  const without = await runOnLinux('uninstall-linux.sh');
  assert.deepEqual([without.exitCode, without.commands, without.leftovers], [0, [''], []]);
});

test('Windows scripts are plain ASCII, which every PowerShell reads the same way', async () => {
  const names = (await readdir(SCRIPTS)).filter((name) => /\.(?:ps1|cmd)$/.test(name));
  assert.ok(names.length >= 6);
  for (const name of names) {
    const text = await readFile(join(SCRIPTS, name), 'latin1');
    assert.ok(
      [...text].every((character) => (character.codePointAt(0) ?? 0) < 0x80),
      name,
    );
    const lines = text.split('\n').slice(0, -1);
    if (name.endsWith('.cmd'))
      assert.ok(
        lines.every((line) => line.endsWith('\r')),
        `${name} needs Windows line ends`,
      );
  }
});

test('the Windows buttons run only this plugin’s scripts, never download and never log the token', async () => {
  for (const action of ['setup', 'uninstall']) {
    const opened = await readFile(join(SCRIPTS, `logseq-ai-${action}.cmd`), 'utf8');
    assert.match(opened, /-File "%~dp0run-in-background\.ps1" (?:install|uninstall)\r\n/);
    assert.match(opened, /%SystemRoot%\\System32\\WindowsPowerShell/);
  }

  const background = await readFile(join(SCRIPTS, 'run-in-background.ps1'), 'utf8');
  assert.match(background, /'install-windows\.ps1'\) -NoToken -NoDownload/);
});

test('Linux starts only for a fresh plugin request without changing login services', canRunBash, async () => {
  const run = await runOnLinux('logseq-ai-start.sh', { ticket: 'start-requested', hasNode: true });
  assert.deepEqual(run.commands, ['start node']);
  assert.deepEqual(run.leftovers, ['fixture', 'fixture']);
  const late = await runOnLinux('logseq-ai-start.sh', { ticket: 'start-ended', hasNode: true });
  assert.deepEqual(late.commands, ['']);
});
test('Windows automatic launcher only starts the bundled Bridge', async () => {
  const cmd = await readFile(join(SCRIPTS, 'logseq-ai-start.cmd'), 'utf8');
  const ps = await readFile(join(SCRIPTS, 'start-bridge.ps1'), 'utf8');
  assert.match(cmd, /%~dp0start-bridge\.ps1/);
  assert.match(ps, /Find-Runtime/);
  assert.match(ps, /Find-BridgeScript/);
  assert.match(ps, /Start-Process .* start'/);
  assert.doesNotMatch(cmd + ps, /agent install|Invoke-WebRequest|ExecutionPolicy/i);
});
