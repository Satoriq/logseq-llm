import { cp, rm, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scripts = dirname(fileURLToPath(import.meta.url));
const plugin = resolve(scripts, '..');
const source = resolve(plugin, '..', 'bridge');
const target = resolve(plugin, 'bridge');
const coreSource = resolve(plugin, '..', 'core');
const coreTarget = resolve(plugin, 'core');
const ignored = new Set(['node_modules', 'test', '.claude', '.git', '.DS_Store']);

try {
  await stat(resolve(source, 'bin', 'logseq-ai-bridge.ts'));
  await stat(resolve(coreSource, 'src', 'contracts', 'graph-port.ts'));
} catch {
  throw new Error(`Bridge source was not found at ${source}`);
}
await rm(target, { recursive: true, force: true });
await cp(source, target, {
  recursive: true,
  filter: (path) => !ignored.has(path.split(/[\\/]/).at(-1) ?? ''),
});
await rm(coreTarget, { recursive: true, force: true });
await cp(coreSource, coreTarget, {
  recursive: true,
  filter: (path) => !ignored.has(path.split(/[\\/]/).at(-1) ?? ''),
});
console.log(`Staged the self-contained Bridge runtime and shared core in ${plugin}`);
