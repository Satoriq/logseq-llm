import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { promisify } from 'node:util';
import {
  createMicrophoneLauncher,
  launcherEnvironment,
  MICROPHONE_LAUNCHER_SCRIPT,
  parseLauncherResult,
} from '../src/automation/microphone-launcher/index.ts';
import type { MicrophoneLauncherControl } from '../src/automation/microphone-launcher/index.ts';
import type { MicrophoneLauncherDeps, ScriptRun } from '../src/automation/microphone-launcher/types.ts';
import { HttpError } from '../src/http/http-error.ts';
import { microphoneLauncherReply } from '../src/http/microphone-launcher-route.ts';

const run = promisify(execFile);
const PLIST_BUDDY = '/usr/libexec/PlistBuddy';
const APP = '/Users/me/Applications/Logseq + Mic.app';
const RESULT = `result dock=replaced app=${APP}`;
const EXECUTABLE = 0o755;
const STATUS = { ok: 200, badRequest: 400, notFound: 404, conflict: 409 } as const;

type ScriptCall = { args: string[]; environment: Record<string, string> };

function fakeLauncherDependencies(overrides: Partial<MicrophoneLauncherDeps> = {}): {
  dependencies: MicrophoneLauncherDeps;
  calls: ScriptCall[];
} {
  const calls: ScriptCall[] = [];
  const dependencies: MicrophoneLauncherDeps = {
    platform: 'darwin',
    home: '/Users/me',
    script: '/bridge/scripts/make-logseq-launcher-macos.sh',
    exists: () => Promise.resolve(true),
    runBash: (args, environment): Promise<ScriptRun> => {
      calls.push({ args, environment });
      return Promise.resolve({ ok: true, stdout: `Built: …\n${RESULT}\n`, stderr: '' });
    },
    ...overrides,
  };
  return { dependencies, calls };
}

/** A JSON request body as the HTTP server hands it over. */
function jsonRequest(body: unknown): IncomingMessage {
  const request = Readable.from([Buffer.from(JSON.stringify(body))]);
  return Object.assign(request, {
    headers: Object.fromEntries([['content-type', 'application/json']]),
  }) as unknown as IncomingMessage;
}

function reply(method: string, body: unknown, launcher: MicrophoneLauncherControl | undefined) {
  return microphoneLauncherReply({ method, request: jsonRequest(body), launcher, audit: undefined });
}

function httpStatus(expected: number, message?: RegExp): (error: unknown) => boolean {
  return (error) =>
    error instanceof HttpError && error.status === expected && (!message || message.test(error.message));
}

void test('the launcher result is read from the last line only', () => {
  assert.deepEqual(parseLauncherResult(`Built\n\n${RESULT}\n`), { dock: 'replaced', app: APP });
  assert.equal(parseLauncherResult(`${RESULT}\nsomething else`), null);
  assert.equal(parseLauncherResult('result dock=deleted app=/x'), null);
});

void test('the Bridge runs only its own script, with fixed arguments and a minimal environment', async () => {
  const { dependencies, calls } = fakeLauncherDependencies();
  assert.deepEqual(await createMicrophoneLauncher(dependencies).install(), { dock: 'replaced', app: APP });
  assert.deepEqual(calls, [
    {
      args: ['/bridge/scripts/make-logseq-launcher-macos.sh', '--no-reveal'],
      environment: launcherEnvironment('/Users/me'),
    },
  ]);
  assert.deepEqual(Object.keys(launcherEnvironment('/Users/me')), ['HOME', 'PATH']);
});

void test('two clicks in a row share one build', async () => {
  let release = (): void => undefined;
  const { dependencies, calls } = fakeLauncherDependencies({
    runBash: async (args, environment) => {
      calls.push({ args, environment });
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { ok: true, stdout: RESULT, stderr: '' };
    },
  });
  const launcher = createMicrophoneLauncher(dependencies);
  const first = launcher.install();
  const second = launcher.install();
  await new Promise((resolve) => setImmediate(resolve));
  release();
  assert.deepEqual(await first, await second);
  assert.equal(calls.length, 1);
});

void test('a failed or unsupported build says why', async () => {
  const failing = fakeLauncherDependencies({
    runBash: () => Promise.resolve({ ok: false, stdout: '', stderr: 'osacompile: error\nLogseq was not found' }),
  });
  await assert.rejects(createMicrophoneLauncher(failing.dependencies).install(), /Logseq was not found/);

  const linux = fakeLauncherDependencies({ platform: 'linux' });
  assert.deepEqual(await createMicrophoneLauncher(linux.dependencies).status(), { supported: false, installed: false });
  await assert.rejects(createMicrophoneLauncher(linux.dependencies).install(), /macOS only/);
  assert.equal(linux.calls.length, 0);

  const missing = fakeLauncherDependencies({ exists: () => Promise.resolve(false) });
  await assert.rejects(createMicrophoneLauncher(missing.dependencies).install(), /without the Logseq \+ Mic script/);
});

void test('the route shows the status, and builds only with the Dock acknowledged', async () => {
  const { dependencies, calls } = fakeLauncherDependencies();
  const launcher = createMicrophoneLauncher(dependencies);
  assert.deepEqual(await reply('GET', {}, launcher), {
    status: STATUS.ok,
    body: { launcher: { supported: true, installed: true } },
  });
  for (const body of [{}, { confirm: 'yes' }, { confirm: false, script: '/tmp/other.sh' }]) {
    await assert.rejects(reply('POST', body, launcher), httpStatus(STATUS.badRequest));
  }
  assert.equal(calls.length, 0);

  assert.deepEqual(await reply('POST', { confirm: true }, launcher), {
    status: STATUS.ok,
    body: { launcher: { dock: 'replaced', app: APP } },
  });
  assert.equal(calls.length, 1);
});

void test('the route says when this Bridge has no launcher or the build failed', async () => {
  await assert.rejects(reply('GET', {}, undefined), httpStatus(STATUS.notFound));
  const failing = fakeLauncherDependencies({
    runBash: () => Promise.resolve({ ok: false, stdout: '', stderr: 'Logseq was not found' }),
  });
  const launcher = createMicrophoneLauncher(failing.dependencies);
  await assert.rejects(reply('POST', { confirm: true }, launcher), httpStatus(STATUS.conflict, /not found/u));
});

/** A Logseq.app the script accepts: an executable and the bundle identifier the Dock tile carries. */
async function fakeLogseqApp(folder: string): Promise<string> {
  const app = join(folder, 'Logseq.app');
  const executable = join(app, 'Contents', 'MacOS', 'Logseq');
  await mkdir(join(app, 'Contents', 'MacOS'), { recursive: true });
  await writeFile(executable, '#!/bin/sh\n');
  await chmod(executable, EXECUTABLE);
  await run(PLIST_BUDDY, [
    '-c',
    'Add :CFBundleIdentifier string com.logseq.logseq',
    join(app, 'Contents', 'Info.plist'),
  ]);
  return app;
}

function dockTile(index: number, id: string, label: string, url: string): string[] {
  const tile = `:persistent-apps:${index}:tile-data`;
  return [
    `Add :persistent-apps:${index} dict`,
    `Add ${tile} dict`,
    `Add ${tile}:bundle-identifier string ${id}`,
    `Add ${tile}:file-label string ${label}`,
    `Add ${tile}:file-data dict`,
    `Add ${tile}:file-data:_CFURLString string ${url}`,
    `Add ${tile}:book data bookmark`,
  ].flatMap((command) => ['-c', command]);
}

/** A Dock with Finder first and Logseq second, its tile carrying a bookmark as the real Dock writes. */
async function fakeDock(file: string): Promise<void> {
  // One call per tile: PlistBuddy aborts when one call adds two data values.
  const finder = dockTile(0, 'com.apple.finder', 'Finder', 'file:///System/Library/CoreServices/Finder.app/');
  await run(PLIST_BUDDY, ['-c', 'Add :persistent-apps array', ...finder, file]);
  await run(PLIST_BUDDY, [...dockTile(1, 'com.logseq.logseq', 'Logseq', 'file:///Applications/Logseq.app/'), file]);
}

async function tileValue(file: string, index: number, key: string): Promise<string> {
  return (await run(PLIST_BUDDY, ['-c', `Print :persistent-apps:${index}:tile-data:${key}`, file])).stdout.trim();
}

void test(
  'the script builds a signed Logseq + Mic and puts it where Logseq was in the Dock',
  { skip: process.platform !== 'darwin' && 'macOS only' },
  async () => {
    const folder = await mkdtemp(join(tmpdir(), 'logseq-mic-'));
    try {
      const home = join(folder, 'home');
      await mkdir(home);
      const logseq = await fakeLogseqApp(folder);
      const dock = join(folder, 'dock.plist');
      await fakeDock(dock);
      const options = { env: launcherEnvironment(home) };
      const script = [MICROPHONE_LAUNCHER_SCRIPT, '--no-reveal', '--dock-plist', dock, logseq];

      const first = await run('/bin/bash', script, options);
      const app = join(home, 'Applications', 'Logseq + Mic.app');
      assert.deepEqual(parseLauncherResult(first.stdout), { dock: 'replaced', app });
      assert.ok((await stat(join(app, 'Contents', 'Resources', 'open-logseq.sh'))).isFile());
      await run('/usr/bin/codesign', ['--verify', '--strict', app]);
      const info = join(app, 'Contents', 'Info.plist');
      const bundleId = (await run(PLIST_BUDDY, ['-c', 'Print :CFBundleIdentifier', info])).stdout.trim();
      assert.equal(bundleId, 'local.logseq-ai.logseq-mic');

      assert.equal(await tileValue(dock, 0, 'bundle-identifier'), 'com.apple.finder');
      assert.equal(await tileValue(dock, 1, 'bundle-identifier'), 'local.logseq-ai.logseq-mic');
      assert.equal(await tileValue(dock, 1, 'file-label'), 'Logseq + Mic');
      const url = `file://${app.replaceAll(' ', '%20').replace('+', '%2B')}/`;
      assert.equal(await tileValue(dock, 1, 'file-data:_CFURLString'), url);
      await assert.rejects(tileValue(dock, 1, 'book'), 'the old bookmark would still open Logseq');

      const again = await run('/bin/bash', script, options);
      assert.equal(parseLauncherResult(again.stdout)?.dock, 'already');
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
);
