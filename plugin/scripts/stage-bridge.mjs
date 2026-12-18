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

// The Bridge is distributed without node_modules. Keep PDFium and its local WASM together.
const pdfium = resolve(plugin, 'node_modules/@hyzyla/pdfium');
for (const file of ['dist/index.esm.js', 'dist/pdfium.wasm', 'LICENSE.md', 'THIRD_PARTY_NOTICES.md']) {
  await cp(resolve(pdfium, file), resolve(target, 'src/pdf/vendor', file.split('/').at(-1)));
}
console.log(`Staged the self-contained Bridge runtime and shared core in ${plugin}`);
