import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelRows } from '../src/shared/popup-menu/index.ts';
import type { ProviderInfo } from '../src/contracts/plugin-contracts.ts';

const local = (models: ProviderInfo['models']): ProviderInfo => ({
  id: 'native-huggingface',
  label: 'Browser-local Hugging Face',
  locality: 'local',
  models,
});

test('with no local model installed, the Model menu says how to install one', () => {
  let opened = 0;
  const rows = modelRows([local([])], { current: null, choose: () => undefined, installLocal: () => (opened += 1) });
  assert.deepEqual(
    rows.map((row) => row.label),
    ['Browser-local · Hugging Face', 'Install your first local model in Settings…'],
  );
  const install = rows[1];
  assert.ok(install && install.kind === 'item');
  install.pick?.();
  assert.equal(opened, 1);
});

test('installed models are listed without the hint', () => {
  const rows = modelRows(
    [local([{ id: 'onnx-community/Qwen3.5-0.8B-ONNX', label: 'Qwen3.5 0.8B', efforts: ['off'] }])],
    { current: null, choose: () => undefined, installLocal: () => undefined },
  );
  assert.deepEqual(
    rows.map((row) => row.label),
    ['Browser-local · Hugging Face', 'Qwen3.5 0.8B'],
  );
});

test('the picker hides Codex 5 and Claude 4 by ID or display name and skips empty CLI groups', () => {
  const provider = (id: string, entries: string[][]): ProviderInfo => ({
    ...local([]),
    id,
    label: id,
    models: entries.map(([model = '', label = model]) => ({ id: model, label, efforts: ['auto'] })),
  });
  const rows = modelRows(
    [
      provider('codex', [['auto'], ['gpt-5.6-sol'], ['gpt-5'], ['gpt-6-luna']]),
      provider('claude', [['haiku', 'Haiku 4.5'], ['claude-opus-4-8'], ['sonnet', 'Sonnet 5']]),
      provider('ollama', [['gpt-5']]),
    ],
    { current: null, choose: () => undefined },
  );
  assert.deepEqual(
    rows.filter((row) => row.kind === 'item').map((row) => row.label),
    ['auto', 'gpt-6-luna', 'Sonnet 5', 'gpt-5'],
  );
  assert.deepEqual(
    modelRows([provider('claude', [['claude-sonnet-4-6']])], { current: null, choose: () => undefined }),
    [],
  );
});
