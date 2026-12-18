import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { DesktopApi } from '../src/app/bridge-service/desktop-api.ts';
import {
  openWithSetupLink,
  SETUP_LINK_ASSOCIATION,
  setupLinkEntry,
} from '../src/app/bridge-service/linux-setup-link.ts';

/** What the panel writes and what the scripts clean up have to match, so both run here together. */

const SCRIPTS = fileURLToPath(new URL('../scripts/', import.meta.url));
const ENTRY = 'logseq-ai-setup.desktop';
const OWN_CHOICES = '[Default Applications]\ntext/html=firefox.desktop\n';
const canRunBash = { skip: process.platform === 'win32' };

async function readText(file: string): Promise<string> {
  return readFile(file, 'utf8').catch(() => '');
}

const desktopApi: DesktopApi = {
  openPath: async () => assert.fail('a script opens in a text editor'),
  writeFileBytes: (path, bytes) => writeFileSync(path, bytes),
  doAction: async ([, file]) => stat(file ?? ''),
};

type LinkRun = { links: string[]; registered: string[]; left: string[]; result: string; commands: string; log: string };

/** Registers and "opens" the link for a pretend Linux user, then runs what the entry names. */
async function runLink(action: 'setup' | 'uninstall', asked: string, lists: readonly string[] = []): Promise<LinkRun> {
  const root = await mkdtemp(join(tmpdir(), 'lsai link '));
  const home = join(root, 'home');
  const applications = join(home, '.local/share/applications');
  const plugin = join(root, 'my $plugin 100%');
  const tools = join(root, 'tools');
  const commandsFile = join(root, 'commands.txt');
  const resultFile = join(plugin, 'bridge/setup-result.txt');

  try {
    await cp(SCRIPTS, join(plugin, 'scripts'), { recursive: true });
    for (const folder of [applications, tools, join(plugin, 'bridge/bin')]) await mkdir(folder, { recursive: true });
    for (const name of lists) await writeFile(join(applications, name), OWN_CHOICES);
    await writeFile(
      join(plugin, 'bridge/bin/logseq-ai-bridge.ts'),
      `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(commandsFile)}, [...process.argv.slice(2), process.env.LD_LIBRARY_PATH ?? 'clean'].join(' '));`,
    );
    const programs = {
      uname: '[ "$1" = -m ] && echo x86_64 || echo Linux',
      timeout: 'shift; exec "$@"',
      systemctl: 'exit 1',
      curl: 'exit 1',
      wget: 'exit 1',
      'notify-send': 'exit 1',
    };
    for (const [name, script] of Object.entries(programs))
      await writeFile(join(tools, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    const path = [tools, dirname(process.execPath), '/usr/bin', '/bin'].join(':');
    await writeFile(join(home, '.bash_profile'), `export PATH='${path}'\n`);

    const links: string[] = [];
    const script = join(plugin, 'scripts', `logseq-ai-${action}.sh`);
    await writeFile(resultFile, asked);
    await openWithSetupLink(script, {
      api: desktopApi,
      home,
      openLink: (url) => void links.push(url),
      wait: async () => undefined,
    });
    const registered = (await readdir(applications)).sort();
    assert.equal(await readText(join(applications, ENTRY)), setupLinkEntry(script));

    const env = { HOME: home, SHELL: '/bin/bash', PATH: path, LD_LIBRARY_PATH: '/tmp/.mount_Logseq/lib' };
    await new Promise((resolve) => void execFile('/bin/bash', [script], { env }, resolve));
    for (const name of lists) assert.equal(await readText(join(applications, name)), OWN_CHOICES);

    return {
      links,
      registered,
      left: (await readdir(applications)).sort(),
      result: await readText(resultFile),
      commands: await readText(commandsFile),
      log: await readText(join(home, '.local/share/logseq-ai/logs/setup.log')),
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('the setup link installs the Bridge and leaves nothing of itself behind', canRunBash, async () => {
  const run = await runLink('setup', 'pending');
  assert.deepEqual(run.links, ['logseq-ai-setup://open']);
  assert.deepEqual(run.registered, [ENTRY, 'mimeapps.list']);
  assert.deepEqual(run.left, []);
  assert.equal(run.result, 'ok', run.log);
  assert.equal(run.commands, 'agent install clean', 'without the libraries of Logseq’s AppImage');
});

test('the uninstall link asks the Bridge to remove itself', canRunBash, async () => {
  const run = await runLink('uninstall', 'pending');
  assert.equal(run.result, 'ok', run.log);
  assert.equal(run.commands, 'agent uninstall clean');
});

test('a link nobody clicked in the panel runs nothing', canRunBash, async () => {
  for (const asked of ['ok', 'failed', '']) {
    const run = await runLink('uninstall', asked);
    assert.equal(run.commands, '');
    assert.equal(run.result, asked);
    assert.deepEqual(run.left, [], 'and the link is gone');
  }
});

test('lists with the user’s own programs stay as they are', canRunBash, async () => {
  const one = await runLink('setup', 'pending', ['mimeapps.list']);
  assert.deepEqual(one.registered, ['defaults.list', ENTRY, 'mimeapps.list']);
  assert.deepEqual(one.left, ['mimeapps.list']);

  const both = await runLink('setup', 'pending', ['mimeapps.list', 'defaults.list']);
  assert.deepEqual(both.left, ['defaults.list', 'mimeapps.list']);
});

test('the entry quotes the plugin folder, and without a home folder nothing is written', async () => {
  const entry = setupLinkEntry('/home/a/my $plugin "100%"/setup.sh');
  assert.match(entry, /^Exec=\/usr\/bin\/env bash "\/home\/a\/my \\\\\$plugin \\\\"100%%\\\\"\/setup\.sh"$/m);
  assert.doesNotMatch(entry, /%[a-zA-Z]/, 'the link’s own text never reaches the script');
  assert.match(SETUP_LINK_ASSOCIATION, /x-scheme-handler\/logseq-ai-setup=logseq-ai-setup\.desktop/);
  await assert.rejects(
    openWithSetupLink('/setup.sh', {
      api: { ...desktopApi, writeFileBytes: () => assert.fail('nothing to write to') },
      home: null,
      openLink: () => assert.fail('nothing to open'),
      wait: async () => undefined,
    }),
  );
});
