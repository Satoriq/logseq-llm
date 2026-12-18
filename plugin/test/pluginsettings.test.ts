import { pluginSettingsSchema } from '../src/app/plugin-shell-settings/index.ts';
import { LIMIT_KEYS } from '../../core/src/contracts/work-limits.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addPill,
  globalSchema,
  PRIVACY_KEY,
  privateIsOff,
  labelFor,
  OFF,
  pickFor,
  settingsChanges,
  shortLabel,
  effortForSetting,
  memoryAutoForSetting,
  memoryWordsForSetting,
  speechModelIdForSetting,
  speechReleaseDelayForSetting,
  VOICE_RELEASE_SETTINGS,
  VOICE_SETTING_KEY,
} from '../src/settings/plugin-settings-schema/index.ts';
import { COHERE_SPEECH_MODEL } from '../src/engine/speech/cohere-speech-constants.ts';
import { PARAKEET_SPEECH_MODEL } from '../src/engine/speech/speech-constants.ts';
import type { ProviderInfo } from '../src/contracts/plugin-contracts.ts';

const providers: ProviderInfo[] = [
  {
    id: 'claude',
    label: 'Claude (Pro, claude CLI)',
    locality: 'cloud',
    models: [
      { id: 'opus', label: 'Opus 5.5', efforts: ['auto'] },
      { id: 'sonnet', label: 'Sonnet 5.5', efforts: ['auto'] },
    ],
  },
  {
    id: 'native-huggingface',
    label: 'Browser-local Hugging Face',
    locality: 'local',
    models: [{ id: 'onnx-community/Qwen3.5-0.8B-ONNX', label: 'Qwen3.5 0.8B', efforts: ['off'] }],
  },
  {
    id: 'ollama',
    label: 'Ollama',
    locality: 'local',
    models: [{ id: 'gemma4:12b', label: 'gemma4:12b', efforts: ['auto'] }],
  },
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
  const workerChoices = schema.find((s) => s.key === 'aiModel')?.enumChoices ?? [];
  assert.deepEqual(
    workerChoices,
    [
      'Browser-local Hugging Face · Qwen3.5 0.8B',
      'Claude · Opus 5.5',
      'Claude · Sonnet 5.5',
      'Ollama · gemma4:12b',
      OFF,
    ],
    '@ai may use a Bridge model, or be off',
  );
  assert.equal(
    schema.find((s) => s.key === 'aiModel')?.default,
    'Browser-local Hugging Face · Qwen3.5 0.8B',
    'a local model by default',
  );
  const withoutLocal = globalSchema(providers.filter((provider) => provider.id !== 'native-huggingface')).find(
    (s) => s.key === 'aiModel',
  );
  assert.equal(withoutLocal?.default, OFF, 'with no local model installed, @ai starts off, never on a cloud model');
});

test('activity detail is a global appearance choice', () => {
  const schema = globalSchema([]);
  const setting = schema.find((s) => s.key === 'activityDetail');
  assert.equal(setting?.type, 'enum');
  assert.deepEqual(setting?.enumChoices, ['summary', 'detailed']);
});

test('native Qwen model actions have a persistent mounting heading even before a provider is ready', () => {
  const schema = globalSchema([]);
  assert.equal(
    schema.find((setting) => setting.key === 'nativeChatPrepared'),
    undefined,
  );
  assert.equal(
    schema.find((setting) => setting.key === 'nativeRagEnabled'),
    undefined,
  );
  assert.match(
    String(schema.find((setting) => setting.key === 'headingNativeQwen')?.description),
    /never use the Bridge/i,
  );
});

test('appearance exposes typography and independent light and dark colours', () => {
  const schema = globalSchema([]);
  for (const key of [
    'appearanceFont',
    'appearanceSize',
    'appearanceLightBackground',
    'appearanceLightText',
    'appearanceDarkBackground',
    'appearanceDarkText',
  ]) {
    assert.equal(schema.find((setting) => setting.key === key)?.type, 'string', key);
  }
});

test('a pill goes on the list once', () => {
  assert.deepEqual(addPill(['#a'], ' Diary '), ['#a', 'Diary']);
  assert.deepEqual(addPill(['#a'], '#A'), ['#a']);
  assert.deepEqual(addPill(['#a'], '   '), ['#a']);
});

test('removing #private is pointed out, on either list that keeps it', () => {
  assert.equal(privateIsOff({ local: ['#private'], cloud: [], none: [] }), false);
  assert.equal(privateIsOff({ local: [], cloud: [], none: ['#Private'] }), false);
  assert.equal(privateIsOff({ local: [], cloud: ['#private'], none: [] }), true, 'the Cloud list keeps nothing back');
});

test('the note about local models sits on the heading above the lists, with or without the bridge', () => {
  const schema = globalSchema([]);
  const i = schema.findIndex((s) => s.key === PRIVACY_KEY);
  assert.equal(schema[i]?.type, 'heading');
  assert.match(
    String(schema[i]?.description),
    /Local models can mark a page #private, ai-access:: local-only or ai-access:: none/,
  );
  assert.equal(schema[i + 1]?.type, 'heading', 'the lists go right after it');
});

test('without the bridge there are no model lists, and the rest still shows', () => {
  const keys = globalSchema([]).map((s) => s.key);
  for (const k of ['defaultModel', 'aiModel']) assert.ok(!keys.includes(k), k);
  assert.ok(keys.includes('keyPrevTab'));
});

test('settings that nothing reads are gone from the page', () => {
  const keys = globalSchema(providers).map((s) => s.key);
  for (const k of [
    'consultModel',
    'autoWrites',
    'autoEdits',
    'autoDeletes',
    'apiTimeoutMinutes',
    'sandboxEnabled',
    'sandboxRequired',
    'sandboxOutside',
    'sandboxAutoAllow',
    'developerCommands',
  ]) {
    assert.ok(!keys.includes(k), k);
  }
});

test('@ai web search is offered only with Bridge models, and is off until you turn it on', () => {
  const web = globalSchema(providers).find((item) => item.key === 'aiWebSearch');
  assert.equal(web?.type, 'boolean');
  assert.equal(web?.default, false);
  assert.match(String(web?.description), /never search the web/);
  assert.equal(
    globalSchema(providers.filter((provider) => provider.id === 'native-huggingface')).some(
      (item) => item.key === 'aiWebSearch',
    ),
    false,
  );
});

const shown = { defaultModel: 'Claude · Opus 5.5', aiModel: 'Claude · Opus 5.5' };

test('only what you changed is passed on', () => {
  assert.deepEqual(settingsChanges(shown, shown, providers), {}, 'showing a value is no choice');
  assert.deepEqual(settingsChanges({ ...shown, defaultModel: 'Claude · Sonnet 5.5' }, shown, providers), {
    defaultModel: { provider: 'claude', model: 'sonnet' },
  });
});

test('a partial settings event changes nothing else', () => {
  // Logseq can report one changed field at a time. Missing fields mean "unchanged".
  assert.deepEqual(settingsChanges({ appearanceSize: '15' }, shown, providers), {});
});

test('@ai reads its model where it runs, so changing it is no settings change', () => {
  assert.deepEqual(settingsChanges({ ...shown, aiModel: OFF }, shown, providers), {});
  // Bridge models can change notes through Inbox cards (TESTING 4ei); browser-local ones only answer.
  const aiHeading = String(globalSchema(providers).find((item) => item.key === 'headingWorker')?.description);
  assert.match(aiHeading, /can also change notes/);
  assert.match(aiHeading, /card in the Inbox/);
  assert.match(aiHeading, /Browser-local models only answer/);
  assert.equal(globalSchema(providers).find((item) => item.key === 'aiModel')?.title, 'Default @ai model');
  assert.equal(globalSchema(providers).find((item) => item.key === 'aiWebSearch')?.title, '@ai web search');
});

test('default effort: a settings choice after Default model, Auto first, read back as an effort', () => {
  const schema = globalSchema(providers);
  const keys = schema.map((item) => item.key);
  assert.equal(keys.indexOf('defaultEffort'), keys.indexOf('defaultModel') + 1);
  const effort = schema.find((item) => item.key === 'defaultEffort');
  assert.deepEqual(effort?.enumChoices, ['Auto', 'Off', 'Low', 'Medium', 'High', 'Extra high', 'Max']);
  assert.equal(effort?.default, 'Auto');
  assert.equal(effortForSetting('High'), 'high');
  assert.equal(effortForSetting('Extra high'), 'xhigh');
  assert.equal(effortForSetting(undefined), 'auto');
  assert.equal(effortForSetting('nonsense'), 'auto');
});

test('memory sent with each message: a Bridge setting, 1,000 words unless changed, Off sends none', () => {
  const memory = globalSchema(providers).find((item) => item.key === 'memoryWords');
  assert.deepEqual(memory?.enumChoices, ['Off', '250 words', '500 words', '1,000 words', '2,000 words']);
  assert.equal(memory?.default, '1,000 words');
  assert.equal(memoryWordsForSetting('Off'), 0);
  assert.equal(memoryWordsForSetting('2,000 words'), 2000);
  assert.equal(memoryWordsForSetting(undefined), 1000);
  // Only Bridge models use memory, so without them the choice isn't shown.
  assert.equal(
    globalSchema(providers.filter((provider) => provider.id === 'native-huggingface')).some(
      (item) => item.key === 'memoryWords',
    ),
    false,
  );
});

test('memories are saved automatically unless you choose to be asked', () => {
  const saving = globalSchema(providers).find((item) => item.key === 'memorySaving');
  assert.deepEqual(saving?.enumChoices, ['Automatically', 'Always ask']);
  assert.equal(saving?.default, 'Automatically');
  assert.equal(memoryAutoForSetting('Automatically'), true);
  assert.equal(memoryAutoForSetting(undefined), true);
  assert.equal(memoryAutoForSetting('Always ask'), false);
});

test('the voice settings list both models, describe their languages and memory, and default safely', () => {
  const schema = globalSchema([]);
  const model = schema.find((item) => item.key === VOICE_SETTING_KEY.model);
  assert.deepEqual(model?.enumChoices, [PARAKEET_SPEECH_MODEL.label, COHERE_SPEECH_MODEL.label]);
  assert.equal(model?.default, PARAKEET_SPEECH_MODEL.label);
  assert.match(String(model?.description), /Ukrainian/u);
  assert.match(String(model?.description), /0\.9 GB.*0\.6 GB/u);
  const release = schema.find((item) => item.key === VOICE_SETTING_KEY.release);
  assert.deepEqual(
    release?.enumChoices,
    VOICE_RELEASE_SETTINGS.map((option) => option.choice),
  );
  assert.equal(release?.default, 'After 1 minute');
  assert.match(String(release?.description), /load it again/u);
  assert.equal(speechModelIdForSetting(COHERE_SPEECH_MODEL.label), COHERE_SPEECH_MODEL.id);
  assert.equal(speechModelIdForSetting(undefined), PARAKEET_SPEECH_MODEL.id);
  assert.equal(speechModelIdForSetting('Whisper'), PARAKEET_SPEECH_MODEL.id, 'an unknown name falls back');
  assert.equal(speechReleaseDelayForSetting('Right after each dictation'), 0);
  assert.equal(speechReleaseDelayForSetting('After 15 minutes'), 900_000);
  assert.equal(speechReleaseDelayForSetting('Keep it loaded'), null);
  assert.equal(speechReleaseDelayForSetting(undefined), 60_000);
});

test('limits and timeouts finish settings with and without a bridge', () => {
  for (const available of [providers, []]) {
    const fields = globalSchema(available);
    const start = fields.findIndex((field) => field.key === 'headingWorkLimits');
    assert.ok(start > 0);
    assert.equal(fields.at(-1)?.key, 'resourceWarningGB');
    assert.equal(fields.find((field) => field.key === 'stopAtApiTimeout')?.default, false);
    assert.equal(fields.find((field) => field.key === 'queueSize')?.default, 0);
  }
});

test('turn inspector is an opt-in setting', () => {
  const setting = globalSchema([]).find((item) => item.key === 'showTurnInspector');
  assert.equal(setting?.type, 'boolean');
  assert.equal(setting?.default, false);
});

test('settings group controls by task and expose every work limit exactly once', () => {
  for (const available of [providers, []]) {
    const settings = pluginSettingsSchema(available);
    const sections = new Map<string, string>();
    let heading = '';
    for (const item of settings) {
      assert.ok(!sections.has(item.key), item.key);
      if (item.type === 'heading') heading = item.key;
      sections.set(item.key, heading);
    }
    for (const key of LIMIT_KEYS) assert.ok(sections.has(key), key);
    assert.equal(sections.get('bridgeToken'), 'headingBridge');
    assert.equal(sections.get('panelSide'), 'headingAppearance');
    assert.equal(sections.get('appearanceFont'), 'headingAppearance');
    assert.equal(sections.get('showTurnInspector'), 'headingActivity');
    assert.equal(sections.get('queueSize'), 'headingWorkLimits');
    assert.equal(sections.get('attachedPercent'), 'headingContextLimits');
    assert.equal(sections.get('stopAtApiTimeout'), 'headingApiLimits');
    assert.equal(sections.get('retryAttempts'), 'headingConnectionLimits');
    assert.equal(sections.get('resourceWarningGB'), 'headingResources');
    assert.equal(sections.has('headingWorker'), available.length > 0);
  }
});

test('all three chat approval switches are available offline and start off', () => {
  for (const available of [providers, []]) {
    const fields = globalSchema(available);
    const start = fields.findIndex(({ key }) => key === 'headingChatApprovals');
    assert.ok(start >= 0);
    assert.deepEqual(
      fields.slice(start + 1, start + 4).map((field) => [field.key, field.type, field.default]),
      [
        ['chatAutoWrites', 'boolean', false],
        ['chatAutoEdits', 'boolean', false],
        ['chatAutoDeletes', 'boolean', false],
      ],
    );
  }
});

test('automatic #ai tagging is on by default even before providers load', () => {
  for (const available of [providers, []]) {
    const field = globalSchema(available).find((item) => item.key === 'aiTagEnabled');
    assert.equal(field?.type, 'boolean');
    assert.equal(field?.default, true);
  }
});
