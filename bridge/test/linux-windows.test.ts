import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { clientConfigPath } from '../src/mcp/client-connections/index.ts';
import { locateCodex } from '../src/providers/codex-locator/index.ts';
import { createLimitedProcessEnvironment } from '../src/runtime/process-environment.ts';
import { defaultProgram, findProgram } from '../src/runtime/program-lookup.ts';
import { withCheckedInput } from '../src/security/keychain-secrets/index.ts';
import { withPlainFallback } from '../src/security/keychain-secrets/plain-files.ts';
import { createSecretServiceStore } from '../src/security/keychain-secrets/secret-service.ts';
import type { SecretProgramRun } from '../src/security/keychain-secrets/secret-program.ts';
import { createWindowsSecretStore } from '../src/security/keychain-secrets/windows-protected-files.ts';
import { parseWindowsLauncher, resolveCliProgram } from '../src/tools/logseq-cli/windows-launcher.ts';

/** The parts of the Bridge that differ on Linux and Windows, with pretend systems. */

const KEY = 'sk-fixture-1234567890';

test('claude and logseq are found on PATH when they are not in their usual place', () => {
  const linux = { platform: 'linux', home: '/home/alice', pathVariable: 'relative:/usr/bin:/opt/claude' } as const;
  const usual = defaultProgram('claude', linux);
  assert.equal(usual, '/home/alice/.local/bin/claude');
  assert.equal(findProgram('claude', usual, { ...linux, exists: () => true }), usual);
  const onlyIn = (file: string) => ({ ...linux, exists: (path: string) => path === file });
  assert.equal(findProgram('claude', usual, onlyIn('/opt/claude/claude')), '/opt/claude/claude');
  assert.equal(findProgram('claude', '/my/claude', onlyIn('/usr/bin/claude')), '/my/claude', 'your own path');
  assert.equal(findProgram('claude', usual, { ...linux, exists: () => false }), usual);

  const windows = { platform: 'win32', home: 'C:\\Users\\Alice', pathVariable: 'C:\\Tools;D:\\x' } as const;
  const logseq = defaultProgram('logseq', windows, undefined);
  assert.equal(logseq, 'C:\\Users\\Alice\\AppData\\Local\\Microsoft\\WindowsApps\\logseq.cmd');
  assert.equal(defaultProgram('claude', windows), 'C:\\Users\\Alice\\.local\\bin\\claude.exe');
});

/** As Logseq 2.0.4 writes it on Windows. */
const LAUNCHER =
  '@echo off\r\nREM logseq-cli-managed\r\nsetlocal DisableDelayedExpansion\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n' +
  '"C:\\Users\\A 100%%\\Logseq.exe" -e "const cli=require(\'x\');require(cli);" -- %*\r\n';

test('Logseq’s Windows command is started without a shell, so an argument can never become a command', async () => {
  assert.deepEqual(parseWindowsLauncher(LAUNCHER), {
    file: 'C:\\Users\\A 100%\\Logseq.exe',
    fixedArguments: ['-e', "const cli=require('x');require(cli);", '--'],
    environment: { ELECTRON_RUN_AS_NODE: '1' },
  });
  assert.equal(parseWindowsLauncher(LAUNCHER.replace('logseq-cli-managed', 'mine')), null);
  assert.equal(parseWindowsLauncher('@echo off\r\nREM logseq-cli-managed\r\ndel C:\\'), null);
  assert.equal(await resolveCliProgram(join(tmpdir(), 'missing', 'logseq.cmd')), null);
  assert.deepEqual(await resolveCliProgram('/home/a/.local/bin/logseq'), {
    file: '/home/a/.local/bin/logseq',
    fixedArguments: [],
    environment: {},
  });
});

test('child programs get what their system needs to start, and no secrets', () => {
  const added = { SystemRoot: 'C:\\Windows', XDG_CONFIG_HOME: '/x', OPENAI_API_KEY: KEY };
  const before = { ...process.env };
  Object.assign(process.env, added);

  try {
    const windows = createLimitedProcessEnvironment(['PATH'], {}, 'win32');
    assert.equal(windows.SystemRoot, 'C:\\Windows');
    assert.equal(windows.XDG_CONFIG_HOME, undefined);
    assert.equal(createLimitedProcessEnvironment(['PATH'], {}, 'linux').XDG_CONFIG_HOME, '/x');
    assert.deepEqual(Object.keys(createLimitedProcessEnvironment(['PATH'], {}, 'darwin')), ['PATH']);
    assert.equal(JSON.stringify(windows).includes(KEY), false);
  } finally {
    for (const name of Object.keys(added)) {
      if (before[name] === undefined) Reflect.deleteProperty(process.env, name);
    }
  }
});

test('Linux keys go through secret-tool’s input, never its arguments', async () => {
  const runs: SecretProgramRun[] = [];
  const saved = new Map<string, string>();
  const store = withCheckedInput(
    createSecretServiceStore('logseq-ai', async (run) => {
      runs.push(run);
      const [command = ''] = run.args;
      const account = run.args.at(-1) ?? '';
      if (command === 'store') saved.set(account, run.input);
      if (command === 'clear') saved.delete(account);
      return { ok: true, out: command === 'lookup' ? (saved.get(account) ?? '') : '' };
    }),
  );
  assert.equal(await store.has('openai-api-key'), false);
  assert.equal(await store.set?.('openai-api-key', KEY), true);
  assert.equal(await store.get('openai-api-key'), KEY);
  assert.equal(await store.remove?.('openai-api-key'), true);
  assert.equal(await store.get('openai-api-key'), null);
  assert.equal(
    runs.some(({ args }) => args.join(' ').includes(KEY)),
    false,
  );
  const runCount = runs.length;
  assert.equal(await store.set?.('../evil', KEY), false);
  assert.equal(await store.set?.('openai-api-key', 'two\nlines of text'), false);
  assert.equal(runs.length, runCount);

  const missing = createSecretServiceStore('logseq-ai', async () => ({ ok: false, out: '' }));
  assert.equal(await missing.set?.('openai-api-key', KEY), false);
  assert.equal(await missing.has('openai-api-key'), false);
});

test('Windows keys are saved encrypted, and only when Windows can give them back', async () => {
  const folder = join(await mkdtemp(join(tmpdir(), 'lsai-keys-')), 'api-keys');
  const reverse = (text: string): string => [...text].reverse().join('');
  let canRead = true;
  const store = withCheckedInput(
    createWindowsSecretStore(
      () => folder,
      async ({ args, input }) => {
        assert.equal(args.join(' ').includes(KEY), false);
        const isReading = args.join(' ').includes('GetNetworkCredential');
        return { ok: !isReading || canRead, out: `${reverse(input)}\r\n` };
      },
    ),
  );
  assert.equal(await store.set?.('openai-api-key', KEY), true);
  assert.equal(await store.get('openai-api-key'), KEY);
  assert.equal((await readFile(join(folder, 'openai-api-key.dpapi'), 'utf8')).includes(KEY), false);
  assert.equal(await store.remove?.('openai-api-key'), true);
  assert.equal(await store.has('openai-api-key'), false);

  canRead = false;
  assert.equal(await store.set?.('openai-api-key', KEY), false);
  assert.equal(await store.has('openai-api-key'), false, 'nothing useless is left behind');

  const unprotected = createWindowsSecretStore(
    () => folder,
    async ({ input }) => ({ ok: true, out: input }),
  );
  assert.equal(await unprotected.set?.('openai-api-key', KEY), false, 'a key is never written as it is');
});

test('without a working password store a key goes to a plain file, and moves out of it again', async () => {
  const folder = join(await mkdtemp(join(tmpdir(), 'lsai-plain-')), 'api-keys');
  const saved = new Map<string, string>([['openai-api-key', 'sk-old-key-in-the-keyring']]);
  let canSave = false;
  const store = withCheckedInput(
    withPlainFallback(
      {
        has: async (name) => saved.has(name),
        get: async (name) => saved.get(name) ?? null,
        set: async (name, value) => canSave && Boolean(saved.set(name, value)),
        remove: async (name) => saved.delete(name),
      },
      () => folder,
    ),
  );
  assert.equal(await store.set?.('openai-api-key', KEY), true);
  assert.equal(await store.get('openai-api-key'), KEY, 'the newest key counts, not the older one in the keyring');
  assert.equal(await store.isUnencrypted?.('openai-api-key'), true);
  const { mode } = await stat(join(folder, 'openai-api-key.key'));
  if (process.platform !== 'win32') assert.equal(mode & 0o777, 0o600);

  canSave = true;
  assert.equal(await store.set?.('openai-api-key', KEY), true);
  assert.equal(await store.isUnencrypted?.('openai-api-key'), false);
  assert.deepEqual(await readdir(folder), []);

  canSave = false;
  await store.set?.('openai-api-key', `${KEY}-new`);
  assert.equal(await store.remove?.('openai-api-key'), true);
  assert.equal(await store.has('openai-api-key'), false, 'removed from both places');
  assert.equal(await store.remove?.('openai-api-key'), true, 'nothing to remove is fine');
  assert.equal(await store.set?.('../evil', KEY), false);
});

async function writeCodex(file: string): Promise<string> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, '', { mode: 0o755 });
  return file;
}

test('Codex: the extension’s copy for this system, and on Windows the program behind npm’s batch file', async () => {
  const home = await mkdtemp(join(tmpdir(), 'lsai-codex-'));

  try {
    const extensions = join(home, '.vscode', 'extensions');
    await writeCodex(join(extensions, 'openai.chatgpt-9.0.0-darwin-x64/bin/macos-x86_64/codex'));
    const linux = await writeCodex(join(extensions, 'openai.chatgpt-1.0.0-linux-x64/bin/linux-x86_64/codex'));
    const windows = await writeCodex(join(extensions, 'openai.chatgpt-1.0.0-win32-x64/bin/windows-x86_64/codex.exe'));
    const options = { home, pathVariable: '', arch: 'x64', systemBinDirectories: [] };
    assert.equal((await locateCodex({ ...options, platform: 'linux' })).extension?.path, linux);
    assert.equal((await locateCodex({ ...options, platform: 'win32' })).extension?.path, windows);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('Claude Desktop’s settings file is looked for where each system keeps it', () => {
  assert.match(clientConfigPath('claude-desktop', '/h', 'darwin'), /Library/);
  assert.match(clientConfigPath('claude-desktop', '/h', 'win32'), /AppData.Roaming.Claude/);
  assert.equal(clientConfigPath('claude-desktop', '/h', 'linux'), '/h/.config/Claude/claude_desktop_config.json');
});

test('Windows skips the Claude Desktop GUI alias on PATH', () => {
  const place = {
    platform: 'win32',
    home: 'C:\\Users\\Alice',
    pathVariable: 'C:\\Microsoft\\WindowsApps;C:\\Tools',
  } as const;
  const usual = defaultProgram('claude', place);
  assert.equal(findProgram('claude', usual, { ...place, exists: (path) => path !== usual }), 'C:\\Tools\\claude.exe');
});
