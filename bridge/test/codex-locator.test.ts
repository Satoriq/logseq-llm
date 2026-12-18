import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  chooseCodex,
  codexInstallCommands,
  compareVersionsDescending,
  isInsideChatGptExtension,
  locateCodex,
} from '../src/providers/codex-locator/index.ts';
import { Settings } from '../src/configuration/bridge-settings/index.ts';

async function program(path: string, mode = 0o755): Promise<string> {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, '#!/bin/sh\necho codex-test\n');
  await chmod(path, mode);
  return path;
}

const extensionCodex = (home: string, editor: string, version: string, arch = 'arm64'): string =>
  join(
    home,
    editor,
    'extensions',
    `openai.chatgpt-${version}-darwin-${arch}`,
    'bin',
    arch === 'arm64' ? 'macos-aarch64' : 'macos-x86_64',
    'codex',
  );

test('the newest ChatGPT extension wins, across VS Code and Insiders, for this Mac only', async () => {
  const home = await mkdtemp(join(tmpdir(), 'lsai-codex-home-'));
  await program(extensionCodex(home, '.vscode-insiders', '26.1117.41037'));
  const newest = await program(extensionCodex(home, '.vscode-insiders', '26.51120.50957'));
  await program(extensionCodex(home, '.vscode', '26.9.1'));
  // An Intel build with a higher version is not for this Mac.
  await program(extensionCodex(home, '.vscode', '99.0.0', 'x64'));
  const found = await locateCodex({
    home,
    pathVariable: '',
    arch: 'arm64',
    platform: 'darwin',
    systemBinDirectories: [],
  });
  assert.deepEqual(found.extension, { path: newest, version: '26.51120.50957' });
  assert.equal(found.cli, null);
});

test('an extension copy that others can write to, or that is not executable, is skipped', async () => {
  const home = await mkdtemp(join(tmpdir(), 'lsai-codex-home-'));
  await program(extensionCodex(home, '.vscode', '3.0.0'), 0o777);
  await program(extensionCodex(home, '.vscode', '2.0.0'), 0o644);
  const usable = await program(extensionCodex(home, '.vscode', '1.0.0'));
  const found = await locateCodex({
    home,
    pathVariable: '',
    arch: 'arm64',
    platform: 'darwin',
    systemBinDirectories: [],
  });
  assert.equal(found.extension?.path, usable);
});

test('the standalone CLI comes from PATH or the usual bin folders, never from an extension folder', async () => {
  const home = await mkdtemp(join(tmpdir(), 'lsai-codex-home-'));
  const extensionBin = join(extensionCodex(home, '.vscode-insiders', '26.51120.50957'), '..');
  await program(join(extensionBin, 'codex'));
  const brewBin = join(home, 'brew-bin');
  const cli = await program(join(brewBin, 'codex'));
  // The login agent's PATH lists the extension's bin folder first; that copy is not "the CLI".
  const found = await locateCodex({
    home,
    pathVariable: `${extensionBin}:relative/bin:`,
    arch: 'arm64',
    platform: 'darwin',
    systemBinDirectories: [brewBin],
  });
  assert.equal(found.cli?.path, cli);
  assert.equal(found.cli?.configured, undefined);
  assert.equal(found.extension?.path, join(extensionBin, 'codex'));
});

test('a codexBin path in config.json counts as the CLI unless it points into the extension', async () => {
  const home = await mkdtemp(join(tmpdir(), 'lsai-codex-home-'));
  const configured = await program(join(home, 'tools', 'codex'));
  const extension = await program(extensionCodex(home, '.vscode', '1.0.0'));
  const fromConfig = await locateCodex({
    home,
    pathVariable: '',
    arch: 'arm64',
    platform: 'darwin',
    configuredBin: configured,
    systemBinDirectories: [],
  });
  assert.deepEqual(fromConfig.cli, { path: configured, configured: true });
  // Until you pick, a deliberate config.json path wins over the extension.
  assert.equal(chooseCodex(fromConfig, null, []).path, configured);
  // A stale path into an old extension folder is ignored; the newest extension is used instead.
  const stale = await locateCodex({
    home,
    pathVariable: '',
    arch: 'arm64',
    platform: 'darwin',
    configuredBin: join(home, '.vscode/extensions/openai.chatgpt-0.1.0-darwin-arm64/bin/macos-aarch64/codex'),
    systemBinDirectories: [],
  });
  assert.equal(stale.cli, null);
  assert.equal(chooseCodex(stale, null, []).path, extension);
});

test('choosing: your pick wins; otherwise the extension, then the CLI', () => {
  const extension = { path: '/ext/codex', version: '1.0.0' };
  const cli = { path: '/opt/homebrew/bin/codex' };
  const install = ['brew install --cask codex'];
  assert.deepEqual(chooseCodex({ extension, cli }, null, install), {
    source: 'extension',
    picked: false,
    path: '/ext/codex',
    extension,
    cli,
    install,
  });
  assert.equal(chooseCodex({ extension: null, cli }, null, install).source, 'cli');
  assert.equal(chooseCodex({ extension, cli }, 'cli', install).path, '/opt/homebrew/bin/codex');
  // You picked the CLI but it isn't installed: Codex is unavailable, with the install commands.
  const missing = chooseCodex({ extension, cli: null }, 'cli', install);
  assert.equal(missing.path, null);
  assert.equal(missing.picked, true);
  assert.deepEqual(missing.install, install);
  assert.equal(chooseCodex({ extension: null, cli: null }, null, install).path, null);
});

test('install commands put Homebrew first only when it is installed', async () => {
  const withBrew = await mkdtemp(join(tmpdir(), 'lsai-brew-'));
  await program(join(withBrew, 'brew'));
  assert.deepEqual(await codexInstallCommands([withBrew], 'darwin'), [
    'brew install --cask codex',
    'npm install -g @openai/codex',
  ]);
  const without = await mkdtemp(join(tmpdir(), 'lsai-nobrew-'));
  assert.deepEqual(await codexInstallCommands([without], 'darwin'), [
    'npm install -g @openai/codex',
    'brew install --cask codex',
  ]);
});

test('versions compare as numbers and extension paths are recognized', () => {
  assert.ok(compareVersionsDescending('26.51120.50957', '26.1117.41037') < 0);
  assert.ok(compareVersionsDescending('1.2', '1.10') > 0);
  assert.equal(
    isInsideChatGptExtension(
      '/Users/x/.vscode-insiders/extensions/openai.chatgpt-26.1-darwin-arm64/bin/macos-aarch64/codex',
    ),
    true,
  );
  assert.equal(isInsideChatGptExtension('/opt/homebrew/bin/codex'), false);
});

test('the Codex choice is saved in settings and checked', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'lsai-codex-settings-'));
  const settings = new Settings({
    file: join(directory, 'settings.json'),
    graph: 'AI Sandbox',
    fallback: () => ({ writes: false, edits: false, deletes: false }),
  });
  assert.equal(await settings.codexSource(), null);
  assert.equal(await settings.setCodexSource('cli'), 'cli');
  assert.equal(await settings.codexSource(), 'cli');
  await assert.rejects(settings.setCodexSource('/usr/bin/evil'), /"codexSource" must be "extension" or "cli"/);
  assert.equal(await settings.codexSource(), 'cli');
});
