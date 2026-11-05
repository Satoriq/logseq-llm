import assert from 'node:assert/strict';
import { test } from 'node:test';
import { globalSchema, labelFor, OFF, pickFor, settingsChanges, shortLabel } from '../src/pluginsettings.ts';
import type { ProviderInfo } from '../src/types.ts';

const providers: ProviderInfo[] = [
  { id: 'claude', label: 'Claude (Pro, claude CLI)', locality: 'cloud', models: [{ id: 'opus', label: 'Opus 5.5', efforts: ['auto'] }, { id: 'sonnet', label: 'Sonnet 5.5', efforts: ['auto'] }] },
  { id: 'ollama', label: 'Ollama', locality: 'local', models: [{ id: 'gemma4:12b', label: 'gemma4:12b', efforts: ['auto'] }] },
  { id: 'echo', label: 'Echo (test)', locality: 'local', models: [{ id: 'echo', label: 'Echo', efforts: ['auto'] }] },
];

test('a label goes back to the model it came from', () => {
  assert.equal(shortLabel(providers[0] as ProviderInfo), 'Claude');
  assert.equal(labelFor(providers, { provider: 'claude', model: 'opus' }), 'Claude · Opus 5.5');
  assert.deepEqual(pickFor(providers, 'Ollama · gemma4:12b'), { provider: 'ollama', model: 'gemma4:12b' });
  assert.equal(pickFor(providers, 'Gone · Model'), null);
});

test('the lists start with Opus and leave the test provider out', () => {
  const schema = globalSchema(providers);
  const choices = schema.find((s) => s.key === 'defaultModel')?.enumChoices ?? [];
  assert.equal(choices[0], 'Claude · Opus 5.5');
  assert.ok(!choices.some((c) => c.includes('Echo')));
  assert.equal(schema.find((s) => s.key === 'workerModel')?.enumChoices?.at(-1), OFF, '@ai can be off');
  assert.ok(!schema.find((s) => s.key === 'voiceModel')?.enumChoices?.includes(OFF), 'voice needs a model');
});

test('without the bridge there are no model lists, and the rest still shows', () => {
  const keys = globalSchema([]).map((s) => s.key);
  for (const k of ['defaultModel', 'workerModel', 'voiceModel', 'consultModel']) assert.ok(!keys.includes(k), k);
  for (const k of ['autoWrites', 'workerAutoDeletes', 'workerWeb', 'keyPrevTab']) assert.ok(keys.includes(k), k);
});

const shown = { autoWrites: false, autoEdits: false, autoDeletes: false, workerAutoWrites: false, workerAutoEdits: false, workerAutoDeletes: false, workerWeb: false, defaultModel: 'Claude · Opus 5.5', workerModel: 'Claude · Opus 5.5', voiceModel: 'Claude · Opus 5.5' };

test('only what you changed is passed on', () => {
  assert.deepEqual(settingsChanges(shown, shown, providers), {}, 'showing a value is no choice');
  assert.deepEqual(settingsChanges({ ...shown, voiceModel: 'Ollama · gemma4:12b' }, shown, providers), { voice: { provider: 'ollama', model: 'gemma4:12b' } });
  assert.deepEqual(settingsChanges({ ...shown, defaultModel: 'Claude · Sonnet 5.5' }, shown, providers), { defaultModel: { provider: 'claude', model: 'sonnet' } });
});

test('@ai can be turned off', () => {
  assert.deepEqual(settingsChanges({ ...shown, workerModel: OFF }, shown, providers), { worker: null });
});

test('a model that went away changes nothing', () => {
  assert.deepEqual(settingsChanges({ ...shown, voiceModel: 'Gone · Model', workerModel: 'Gone · Model' }, shown, providers), {});
});

test('chats and @ai have their own boxes', () => {
  assert.deepEqual(settingsChanges({ ...shown, autoWrites: true }, shown, providers), { auto: { writes: true, edits: false, deletes: false } });
  assert.deepEqual(settingsChanges({ ...shown, workerAutoDeletes: true }, shown, providers), { workerAuto: { writes: false, edits: false, deletes: true } });
});

test('web search for @ai goes on and off', () => {
  assert.deepEqual(settingsChanges({ ...shown, workerWeb: true }, shown, providers), { workerWeb: true });
});

test('consult lists cloud models that can be asked, and Off', () => {
  const asked: ProviderInfo[] = [{ ...(providers[0] as ProviderInfo), consult: true }, providers[1] as ProviderInfo];
  const choices = globalSchema(asked).find((s) => s.key === 'consultModel')?.enumChoices ?? [];
  assert.deepEqual(choices, ['Claude · Opus 5.5', 'Claude · Sonnet 5.5', OFF]);
});
