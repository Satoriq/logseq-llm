import type { SettingSchemaDesc } from '@logseq/libs/dist/LSPlugin';
import { DEFAULT_SPEECH_MODEL_ID, NATIVE_SPEECH_MODELS } from '../../engine/speech/speech-models.ts';

/**
 * The mic's two settings on Logseq's settings page: which voice model it
 * uses, and how long that model stays in memory after a dictation. Memory
 * and load times were measured in the test instance (2026-12-15).
 */

/** Fresh keys: an older panel stored a chat model under `voiceModel`, and Logseq keeps old values. */
export const VOICE_SETTING_KEY = {
  heading: 'headingVoiceInput',
  model: 'voiceInputModel',
  release: 'voiceInputRelease',
} as const;

const VOICE_SETTINGS_TEXT = {
  heading: 'Voice input',
  headingAbout:
    'The mic in the chat composer turns speech into text on this Mac; nothing is sent until you press Send. Install a voice model above, under Voice input on this Mac, then pick it here.',
  model: 'Voice model',
  modelAbout:
    'Which installed model the mic uses. Parakeet Ultra: 25 European languages, Ukrainian, Russian and English among them; 0.5 GB download, about 0.9 GB of memory while loaded. Cohere Transcribe 2 Nano: 14 languages (English, German, French, Spanish, Italian, Portuguese, Dutch, Polish, Greek, Arabic, Chinese, Japanese, Korean and Vietnamese; no Ukrainian or Russian), finds the language by itself; 0.37 GB download, about 0.6 GB of memory while loaded.',
  release: "Free the voice model's memory",
  releaseAbout:
    'How long the voice model stays in memory after you dictate. Freeing it gives that memory back (about 0.9 GB for Parakeet Ultra, 0.6 GB for Nano), but the next dictation has to load it again: about 3 seconds for Parakeet Ultra, 5–15 for Nano (longer right after other models used the GPU). Loading starts when you press the mic, so most of it happens while you speak; a short dictation waits for the rest. Keep it loaded holds the memory until a local chat model or note search needs the GPU, or Logseq closes.',
} as const;

export const VOICE_RELEASE_SETTINGS: readonly { choice: string; delayMs: number | null }[] = [
  { choice: 'Right after each dictation', delayMs: 0 },
  { choice: 'After 1 minute', delayMs: 60_000 },
  { choice: 'After 5 minutes', delayMs: 300_000 },
  { choice: 'After 15 minutes', delayMs: 900_000 },
  { choice: 'Keep it loaded', delayMs: null },
];
const DEFAULT_VOICE_RELEASE_CHOICE = 'After 1 minute';
const DEFAULT_VOICE_RELEASE_DELAY_MS = 60_000;

/** The setting shows model names; the worker wants the model's id. An unknown name means the default model. */
export function speechModelIdForSetting(choice: string | undefined): string {
  return NATIVE_SPEECH_MODELS.find((model) => model.label === choice)?.id ?? DEFAULT_SPEECH_MODEL_ID;
}

/** Milliseconds to keep the voice model after a dictation; null keeps it loaded. */
export function speechReleaseDelayForSetting(choice: string | undefined): number | null {
  const setting = VOICE_RELEASE_SETTINGS.find((option) => option.choice === choice);
  return setting ? setting.delayMs : DEFAULT_VOICE_RELEASE_DELAY_MS;
}

export function voiceSettingsSchema(): SettingSchemaDesc[] {
  const modelChoices = NATIVE_SPEECH_MODELS.map((model) => model.label);
  return [
    {
      key: VOICE_SETTING_KEY.heading,
      type: 'heading',
      default: null,
      title: VOICE_SETTINGS_TEXT.heading,
      description: VOICE_SETTINGS_TEXT.headingAbout,
    },
    {
      key: VOICE_SETTING_KEY.model,
      type: 'enum',
      enumChoices: modelChoices,
      enumPicker: 'select',
      default: modelChoices[0] ?? '',
      title: VOICE_SETTINGS_TEXT.model,
      description: VOICE_SETTINGS_TEXT.modelAbout,
    },
    {
      key: VOICE_SETTING_KEY.release,
      type: 'enum',
      enumChoices: VOICE_RELEASE_SETTINGS.map((option) => option.choice),
      enumPicker: 'select',
      default: DEFAULT_VOICE_RELEASE_CHOICE,
      title: VOICE_SETTINGS_TEXT.release,
      description: VOICE_SETTINGS_TEXT.releaseAbout,
    },
  ];
}
