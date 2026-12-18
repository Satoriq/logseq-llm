import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PluginPrivacySnapshot } from '../src/engine/privacy-store/index.ts';
import { apiKeyListFailure } from '../src/settings/api-key-settings/index.ts';
import { API_KEY_TEXT } from '../src/settings/api-key-settings/api-key-settings-constants.ts';
import {
  NATIVE_MODEL_CLASS,
  NATIVE_MODEL_TEXT,
} from '../src/settings/native-model-settings/native-model-settings-constants.ts';
import {
  formatBytes,
  localModelView,
  noteSearchButtonLabel,
  noteSearchStepClassName,
} from '../src/settings/native-model-settings/native-model-status.ts';
import type { LocalModelState, NativeModelTaskStatus } from '../src/settings/native-model-settings/types.ts';
import {
  addBannedWord,
  addRule,
  removeBannedWord,
  removeRule,
  replaceStaticRules,
  ruleLines,
} from '../src/settings/native-privacy-settings/privacy-policy-edits.ts';

const GB = 1_000_000_000;
const modelName = 'Qwen';
const model = { id: 'onnx/qwen', label: modelName, note: 'fast', bytes: 2 * GB };

function task(state: NativeModelTaskStatus['state'], phase: NativeModelTaskStatus['phase']): NativeModelTaskStatus {
  return { state, phase, detail: '' };
}

function viewLine(current: LocalModelState, isConfirming = false): string {
  const view = localModelView(model, current, isConfirming);
  return [view.isChecked, view.isDisabled, view.actions, view.status].join(' | ');
}

function policy(): PluginPrivacySnapshot {
  return {
    version: 3,
    graph: 'Demo',
    updatedAt: 1,
    staticRules: { deny: ['#secret'], allow: [] },
    pills: { local: ['#private'], cloud: ['work'], none: [] },
    bannedWords: ['password'],
  };
}

test('a Bridge without the API-key routes is told apart from one that does not answer', () => {
  assert.equal(apiKeyListFailure(new Error('404 Not found')), API_KEY_TEXT.outdatedBridge);
  assert.equal(apiKeyListFailure(new Error('Route not found')), API_KEY_TEXT.outdatedBridge);
  assert.equal(apiKeyListFailure(new TypeError('Failed to fetch')), API_KEY_TEXT.offlineBridge);
  assert.equal(apiKeyListFailure('404'), API_KEY_TEXT.offlineBridge);
});

test('download sizes read in whole megabytes below a gigabyte and one decimal above', () => {
  assert.equal(formatBytes(2 * GB), '2.0 GB');
  assert.equal(formatBytes(1_449_000_000), '1.4 GB');
  assert.equal(formatBytes(734_000_000), '734 MB');
  assert.equal(formatBytes(10), '1 MB');
});

test('the note-search button names the running step or the next action', () => {
  assert.equal(noteSearchButtonLabel(task('working', 'download')), NATIVE_MODEL_TEXT.working.download);
  assert.equal(noteSearchButtonLabel(task('working', 'index')), NATIVE_MODEL_TEXT.working.index);
  assert.equal(noteSearchButtonLabel(task('ready', 'ready')), NATIVE_MODEL_TEXT.rebuild);
  assert.equal(noteSearchButtonLabel(task('error', 'index')), NATIVE_MODEL_TEXT.retry);
  assert.equal(noteSearchButtonLabel(task('idle', 'download')), NATIVE_MODEL_TEXT.build);
});

test('note-search steps before the running one are complete, and all are once the index is ready', () => {
  const { step, stepActive, stepComplete } = NATIVE_MODEL_CLASS;
  const steps = (current: NativeModelTaskStatus): string[] =>
    (['download', 'prepare', 'index'] as const).map((phase) => noteSearchStepClassName(current, phase));
  assert.deepEqual(steps(task('working', 'prepare')), [`${step} ${stepComplete}`, `${step} ${stepActive}`, step]);
  assert.deepEqual(steps(task('ready', 'ready')), Array(3).fill(`${step} ${stepComplete}`));
  assert.deepEqual(steps(task('error', 'index')), [`${step} ${stepComplete}`, `${step} ${stepComplete}`, step]);
  assert.deepEqual(steps(task('idle', 'download')), [step, step, step]);
});

test('a model row shows progress, locks while busy, and asks before deleting', () => {
  assert.equal(viewLine({ state: 'missing' }), 'false | false | none | ');
  assert.equal(
    viewLine({ state: 'installing', bytes: GB / 2 }),
    `true | true | cancel | ${NATIVE_MODEL_TEXT.downloading(25, '2.0 GB')}`,
  );
  assert.equal(viewLine({ state: 'installed' }), `true | false | none | ${NATIVE_MODEL_TEXT.installed}`);
  assert.equal(
    viewLine({ state: 'installed' }, true),
    `true | true | confirmDelete | ${NATIVE_MODEL_TEXT.confirmDelete}`,
  );
  assert.equal(viewLine({ state: 'removing' }), `false | true | none | ${NATIVE_MODEL_TEXT.deleting}`);
  assert.equal(
    viewLine({ state: 'partial', bytes: GB }),
    `false | false | none | ${NATIVE_MODEL_TEXT.partial('1.0 GB')}`,
  );
  assert.equal(
    viewLine({ state: 'error', detail: 'Fingerprint mismatch' }),
    'false | false | none | Fingerprint mismatch',
  );
});

test('privacy edits change only their own list and keep the rest of the latest policy', async () => {
  const added = await addRule('cloud', '  #new ')(policy());
  assert.deepEqual(added.pills, { local: ['#private'], cloud: ['work', '#new'], none: [] });
  assert.deepEqual(added.staticRules, policy().staticRules);
  assert.deepEqual(Object.keys(added).sort(), ['bannedWords', 'pills', 'staticRules']);

  assert.deepEqual((await addRule('local', '#PRIVATE')(policy())).pills.local, ['#private']);
  assert.deepEqual((await removeRule('cloud', 'work')(policy())).pills.cloud, []);
  assert.deepEqual((await addBannedWord('Secret')(policy())).bannedWords, ['password', 'Secret']);
  assert.deepEqual((await addBannedWord('PASSWORD')(policy())).bannedWords, ['password']);
  assert.deepEqual((await removeBannedWord('password')(policy())).bannedWords, []);
  assert.deepEqual((await replaceStaticRules(['a'], ['b'])(policy())).staticRules, { deny: ['a'], allow: ['b'] });
});

test('static rules are one trimmed rule per non-blank line', () => {
  assert.deepEqual(ruleLines('a\n\n  b  \r\nc\r\n'), ['a', 'b', 'c']);
  assert.deepEqual(ruleLines('   '), []);
});
