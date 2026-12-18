import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { claudePrograms, chooseClaude, claudeStatus } from '../src/providers/claude-cli-provider/claude-source.ts';

test(
  'Claude checks only the chosen login and returns no account details',
  { skip: process.platform === 'win32' },
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'claude-check-'));
    const desktop = join(cwd, 'desktop');
    const cli = join(cwd, 'cli');
    await writeFile(
      desktop,
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo '2.1.347 (Claude Code)'; else echo '{"loggedIn":true,"subscriptionType":"pro","email":"private"}'; fi`,
      { mode: 0o700 },
    );
    await writeFile(
      cli,
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo '2.1.317 (Claude Code)'; else echo '{"loggedIn":false}'; exit 1; fi`,
      { mode: 0o700 },
    );
    assert.deepEqual(await claudeStatus({ desktop, cli }, 'desktop', cwd), {
      desktop: { path: desktop, version: '2.1.347' },
      cli: { path: cli, version: '2.1.317' },
      source: 'desktop',
      signedIn: true,
      plan: 'pro',
    });
    assert.equal((await claudeStatus({ desktop, cli }, 'cli', cwd)).signedIn, false);
    assert.equal((await claudeStatus({ desktop: null, cli }, 'desktop', cwd)).signedIn, null);
  },
);

async function executable(path: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, 'test fixture', { mode: 0o755 });
  return path;
}

test('Linux uses XDG or the default folder and skips incomplete updates', async () => {
  const home = await mkdtemp(join(tmpdir(), 'claude-linux-'));
  const cli = join(home, '.local/bin/claude');
  const root = join(home, '.config/Claude/claude-code');
  await executable(join(root, '2.1.9/claude'));
  const newest = await executable(join(root, '2.1.100/claude'));
  await mkdir(join(root, '2.1.101'));
  await executable(join(root, 'not-a-version/claude'));
  const place = { home, platform: 'linux', env: { XDG_CONFIG_HOME: 'relative' } } as const;
  const programs = await claudePrograms(cli, place);
  assert.equal(programs.desktop, newest);
  assert.equal(chooseClaude(programs, null, home), 'desktop');
  assert.equal(chooseClaude(programs, 'cli', home), 'cli');
  assert.equal(chooseClaude({ ...programs, cli: '/custom/claude' }, null, home), 'cli');
  const xdg = join(home, 'custom settings');
  const redirected = await executable(join(xdg, 'Claude/claude-code/2.1.55/claude'));
  assert.equal((await claudePrograms(cli, { ...place, env: { XDG_CONFIG_HOME: xdg } })).desktop, redirected);
});

test('Windows checks roaming and MSIX directories and discovers updates', async () => {
  const home = await mkdtemp(join(tmpdir(), 'claude-win-'));
  const cli = join(home, '.local/bin/claude.exe');
  const place = { home, platform: 'win32', env: {} } as const;
  const missing = await claudePrograms(cli, place);
  assert.equal(missing.desktop, null);
  assert.equal(chooseClaude(missing, null, home), 'cli');
  assert.equal(chooseClaude(missing, 'desktop', home), 'desktop');
  const roaming = await executable(join(home, 'AppData/Roaming/Claude/claude-code/2.1.9/claude.exe'));
  assert.equal((await claudePrograms(cli, place)).desktop, roaming);
  const local = join(home, 'Local Data');
  const packaged = await executable(
    join(local, 'Packages/Claude_pzs8sxrjxfjjc/LocalCache/Roaming/Claude/claude-code/2.1.11/claude.exe'),
  );
  const redirected = { ...place, env: { LOCALAPPDATA: local, APPDATA: join(home, 'Roaming Data') } };
  assert.equal((await claudePrograms(cli, redirected)).desktop, packaged);
  const latest = await executable(join(redirected.env.APPDATA, 'Claude/claude-code/2.1.12/claude.exe'));
  const programs = await claudePrograms(cli, redirected);
  assert.equal(programs.desktop, latest);
  assert.equal(chooseClaude(programs, null, home), 'desktop');
});

test('macOS prefers the fixed launcher and can find a versioned copy', async () => {
  const home = await mkdtemp(join(tmpdir(), 'claude-mac-'));
  const place = { home, platform: 'darwin', env: {} } as const;
  const root = join(home, 'Library/Application Support/Claude');
  const version = await executable(join(root, 'claude-code/2.1.347/868551ef31b5/claude.app/Contents/MacOS/claude'));
  assert.equal((await claudePrograms('cli', place)).desktop, version);
  const fixed = await executable(join(root, 'claude-code-fixed/a/claude.app/Contents/MacOS/claude'));
  assert.equal((await claudePrograms('cli', place)).desktop, fixed);
});
