import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelRows } from '../src/shared/popup-menu/index.ts';
import type { ProviderInfo } from '../src/contracts/plugin-contracts.ts';

const local = (models: ProviderInfo['models']): ProviderInfo => ({ id: 'native-huggingface', label: 'Browser-local Hugging Face', locality: 'local', models });

test('with no local model installed, the Model menu says how to install one', () => {
  let opened = 0;
  const rows = modelRows([local([])], null, () => undefined, () => (opened += 1));
  assert.deepEqual(rows.map((row) => row.label), ['Browser-local · Hugging Face', 'Install your first local model in Settings…']);
  const install = rows[1];
  assert.ok(install && install.kind === 'item');
  install.pick?.();
  assert.equal(opened, 1);
});

test('installed models are listed without the hint', () => {
  const rows = modelRows([local([{ id: 'onnx-community/Qwen3.5-0.8B-ONNX', label: 'Qwen3.5 0.8B', efforts: ['off'] }])], null, () => undefined, () => undefined);
  assert.deepEqual(rows.map((row) => row.label), ['Browser-local · Hugging Face', 'Qwen3.5 0.8B']);
});
