import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, symlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { additionalPrograms, isExtraSource } from '../src/providers/installed-programs.ts';
import { chooseCodex, locateCodex } from '../src/providers/codex-locator/index.ts';
async function put(path: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, 'fixture', { mode: 0o755 });
  return path;
}
for (const platform of ['darwin', 'win32', 'linux'] as const) {
  test(platform + ' finds editor, app and standalone sources independently', async () => {
    const home = await mkdtemp(join(tmpdir(), 'lsai apps '));
    const windows = platform === 'win32';
    const exe = windows ? 'codex.exe' : 'codex';
    const place = { home, platform, arch: 'x64', env: {}, systemBinDirectories: [] };
    const root = join(home, '.cursor/extensions');
    const extension = (v: number) =>
      join(
        root,
        'anthropic.claude-code-2.1.' + v + '-' + platform + '-x64/resources/native-binary',
        windows ? 'claude.exe' : 'claude',
      );
    await put(extension(9));
    const first = await additionalPrograms('claude', place, []);
    const id = Object.keys(first).find(isExtraSource);
    assert.ok(id);
    await put(extension(10));
    assert.equal((await additionalPrograms('claude', place, []))[id]?.path, extension(10));
    const app = await put(
      join(
        home,
        windows
          ? 'AppData/Local/Programs/ChatGPT/resources'
          : platform === 'linux'
            ? '.local/opt/chatgpt/resources'
            : 'Applications/ChatGPT.app/Contents/Resources',
        'codex-cli/bin',
        exe,
      ),
    );
    const cli = await put(join(home, '.local/bin', exe));
    const folder = windows ? 'windows' : platform === 'linux' ? 'linux' : 'macos';
    const editor = await put(join(root, 'openai.chatgpt-1.2.3-' + platform + '-x64/bin/' + folder + '-x86_64', exe));
    const locations = await locateCodex({ ...place, pathVariable: '' });
    const result = chooseCodex(locations, null, []);
    assert.equal(result.cli?.path, cli);
    assert.equal(result.extension?.path, editor);
    const extra = Object.keys(result).filter(isExtraSource);
    assert.equal(extra.length, 1);
    assert.equal(chooseCodex(locations, extra[0]!, []).path, app);
    assert.equal(chooseCodex(locations, 'extra-00000000000000000000', []).path, null);
  });
}
test('Windows discovers versioned app cache and native npm binaries', async () => {
  const home = await mkdtemp(join(tmpdir(), 'lsai windows '));
  const cache = await put(join(home, 'AppData/Local/OpenAI/Codex/bin/27d6a192e9c98618/codex.exe'));
  const npm = await put(
    join(
      home,
      'AppData/Roaming/npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/codex/codex.exe',
    ),
  );
  const results = await additionalPrograms('codex', { home, platform: 'win32', arch: 'x64', env: {} }, []);
  assert.deepEqual(
    Object.values(results).map((item) => item?.path),
    [cache, npm],
  );
});
test('multiple links to one installation appear once', { skip: process.platform === 'win32' }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'lsai symlink '));
  const target = await put(join(home, '.local/bin/claude'));
  await mkdir(join(home, 'bin'));
  await symlink(target, join(home, 'bin/claude'));
  assert.deepEqual(
    await additionalPrograms('claude', { home, platform: 'linux', arch: 'x64', env: {}, systemBinDirectories: [] }, [
      target,
    ]),
    {},
  );
});
