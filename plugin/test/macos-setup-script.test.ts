import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('setup on macOS never downloads a program', async () => {
  const library = await readFile(new URL('../scripts/lib.sh', import.meta.url), 'utf8');
  const ensureMacosNode = /^ensure_macos_node\(\) \{$[\s\S]*?^\}$/m.exec(library)?.[0] ?? '';
  assert.match(ensureMacosNode, /find_macos_logseq/);
  assert.doesNotMatch(ensureMacosNode, /install_official_node/);
  assert.match(library, /== 'Darwin' \]\]; then ensure_macos_node; else/);
});
