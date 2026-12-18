import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { GNode } from '../src/graph/graph-entities/index.ts';
import { GraphAssets, assetImagePaths, safeAssetPath } from '../src/graph/graph-assets/index.ts';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const node = (title: string): GNode => ({ title }) as GNode;

test('local graph assets are bounded to visible Markdown images inside assets/', async () => {
  const graphPath = await mkdtemp(join(tmpdir(), 'lsai-assets-'));
  const assetsPath = join(graphPath, 'assets');
  await mkdir(assetsPath);
  await writeFile(join(assetsPath, 'diagram.png'), PNG);
  await writeFile(join(assetsPath, 'vector.svg'), '<svg/>');

  const assets = new GraphAssets();
  await assets.setGraph('AI Sandbox', graphPath);
  const images = await assets.imagesFor('AI Sandbox', [
    node('![Diagram](../assets/diagram.png) and again ![](assets/diagram.png)'),
    node('![Remote](https://example.test/pixel.png) ![Vector](../assets/vector.svg)'),
  ]);

  assert.deepEqual(images, [{ data: PNG.toString('base64'), mimeType: 'image/png' }]);
  assert.deepEqual(await assets.imagesFor('Another graph', [node('![Diagram](../assets/diagram.png)')]), []);
  assets.clear();
  assert.deepEqual(await assets.imagesFor('AI Sandbox', [node('![Diagram](../assets/diagram.png)')]), []);
});

test('asset link parsing rejects URLs and paths outside the graph assets directory', () => {
  assert.deepEqual(
    assetImagePaths('![one](../assets/one.png) ![two](assets/two.webp) ![web](https://example.test/x.png)'),
    ['one.png', 'two.webp'],
  );
  assert.equal(safeAssetPath('../assets/../secrets.txt'), null);
  assert.equal(safeAssetPath('/etc/passwd'), null);
  assert.equal(safeAssetPath('../assets/picture.png?token=no'), null);
  assert.equal(safeAssetPath('../assets/picture\\.png'), null);
});
