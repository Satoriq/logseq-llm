import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Effort, ModelInfo, ProviderInfo } from '../src/contracts/plugin-contracts.ts';
import { MODEL_CONTROLS_TEXT } from '../src/chat/model-controls/model-controls-constants.ts';
import {
  engineLabel,
  hasFastMode,
  initialChoice,
  offeredEffort,
  permissionPill,
  reviewMode,
  webSearchButton,
} from '../src/chat/model-controls/model-controls-view.ts';

const TEXT = MODEL_CONTROLS_TEXT;
const none = { writes: false, edits: false, deletes: false };
const additions = { ...none, writes: true };
const all = { writes: true, edits: true, deletes: true };

const model = (id: string, efforts: Effort[]): ModelInfo => ({ id, label: id, efforts });
const provider = (id: string, label: string, extra: Partial<ProviderInfo> = {}): ProviderInfo => ({
  id,
  label,
  locality: 'cloud',
  models: [],
  ...extra,
});
const claude = provider('claude', 'Claude', {
  webSearch: true,
  models: [model('opus', ['auto', 'high']), model('haiku', ['auto'])],
});
const ollama = provider('ollama', 'Ollama', { locality: 'local' });

test('a tab starts on its wanted model, or the first one offered when that is gone', () => {
  const providers = [claude, ollama];
  assert.deepEqual(initialChoice(providers, { provider: 'claude', model: 'haiku' }).choice, {
    provider: 'claude',
    model: 'haiku',
  });
  assert.deepEqual(initialChoice(providers, { provider: 'gone', model: 'gone' }).choice, {
    provider: 'claude',
    model: 'opus',
  });
});

test('a provider without models is still known, and nothing is chosen', () => {
  assert.deepEqual(initialChoice([claude, ollama], { provider: 'ollama', model: 'x' }), {
    providerId: 'ollama',
    choice: null,
  });
  assert.deepEqual(initialChoice([], { provider: 'claude', model: 'opus' }), { providerId: '', choice: null });
});

test('an effort the model does not offer falls back to its first one', () => {
  const [opus, haiku] = claude.models;
  assert.equal(offeredEffort(opus, 'high'), 'high');
  assert.equal(offeredEffort(haiku, 'high'), 'auto');
  assert.equal(offeredEffort(undefined, undefined), 'auto');
});

test('any automation beyond new blocks never reads as a review mode', () => {
  assert.deepEqual(reviewMode(none), { label: TEXT.permission.review, value: 'review' });
  assert.deepEqual(reviewMode(additions), { label: TEXT.permission.additions, value: 'additions' });
  assert.deepEqual(reviewMode(all), { label: TEXT.permission.all, value: 'custom' });
  for (const auto of [
    { ...none, edits: true },
    { ...none, deletes: true },
    { ...additions, edits: true },
    { ...additions, deletes: true },
  ]) {
    assert.deepEqual(reviewMode(auto), { label: TEXT.permission.custom, value: 'custom' });
  }
});

test('the approval pill follows the chat first, and names automation that is global', () => {
  assert.equal(permissionPill(none, all).label, TEXT.permission.review);
  assert.equal(permissionPill(all, none).label, TEXT.permission.all);
  assert.equal(permissionPill(undefined, all).label, TEXT.permission.inherited(TEXT.permission.all));
  assert.equal(permissionPill(undefined, none).label, TEXT.permission.review);
});

test('web search is on only when the model can search and the chat wants it', () => {
  assert.equal(webSearchButton(claude, true).isOn, true);
  assert.equal(webSearchButton(claude, false).isOn, false);
  const unavailable = webSearchButton(ollama, true);
  assert.equal(unavailable.isOn, false);
  assert.equal(unavailable.isAvailable, false);
  assert.equal(unavailable.title, TEXT.web.unavailable('Ollama'));
});

test('the engine is named by what runs the model, and only Opus on Claude has fast mode', () => {
  assert.equal(engineLabel(true, 'claude'), TEXT.engine.browserLocal);
  assert.equal(engineLabel(false, 'ollama'), TEXT.engine.ollama);
  assert.equal(engineLabel(false, 'Codex'), TEXT.engine.cli);
  assert.equal(engineLabel(false, 'openai'), TEXT.engine.bridge);
  assert.equal(hasFastMode({ provider: 'claude', model: 'opus' }), true);
  assert.equal(hasFastMode({ provider: 'claude', model: 'haiku' }), false);
  assert.equal(hasFastMode(null), false);
});
