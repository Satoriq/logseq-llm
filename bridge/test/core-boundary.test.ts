import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ednString } from '../../core/src/graph/edn-serialization.ts';

const coreSource = fileURLToPath(new URL('../../core/src', import.meta.url));

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : entry.name.endsWith('.ts') ? [path] : [];
  });
}

test('shared core stays free of Node and storage-specific imports', () => {
  for (const path of sourceFiles(coreSource)) {
    const text = readFileSync(path, 'utf8');
    assert.doesNotMatch(text, /from\s+['"]node:|require\(\s*['"]node:|(?:^|[^\w.])process\./m, path);
    assert.doesNotMatch(text, /(?:^|[^\w.])Buffer(?:[.\s]|$)/m, path);
  }
});

test('shared EDN strings keep the bridge serialization contract', () => {
  assert.equal(ednString('quote " and newline\n'), JSON.stringify('quote " and newline\n'));
});
