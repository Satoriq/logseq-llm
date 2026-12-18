import { COHERE_SPEECH_MODEL } from './cohere-speech-constants.ts';
import { PARAKEET_SPEECH_MODEL } from './speech-constants.ts';

/**
 * The voice models the mic can use. Both run on this Mac in the GPU worker,
 * and the plugin settings pick one ("Voice model"). Memory and load times
 * are what the test instance measured (2026-12-15: macOS footprint of
 * Logseq's GPU process and the plugin's renderer; the worker's load request).
 */
export type SpeechModelFamily = 'parakeet' | 'cohere';

export type NativeSpeechModelInfo = {
  id: string;
  label: string;
  family: SpeechModelFamily;
  /** Shown next to the model in the settings: languages, memory and load time. */
  note: string;
};

export const NATIVE_SPEECH_MODELS: readonly NativeSpeechModelInfo[] = [
  {
    id: PARAKEET_SPEECH_MODEL.id,
    label: PARAKEET_SPEECH_MODEL.label,
    family: 'parakeet',
    note: '25 European languages, Ukrainian, Russian and English among them; about 0.9 GB of memory while loaded; loading it into memory takes about 3 seconds',
  },
  {
    id: COHERE_SPEECH_MODEL.id,
    label: COHERE_SPEECH_MODEL.label,
    family: 'cohere',
    note: '14 languages: English, German, French, Spanish, Italian, Portuguese, Dutch, Polish, Greek, Arabic, Chinese, Japanese, Korean, Vietnamese (no Ukrainian or Russian); about 0.6 GB of memory while loaded; loading it into memory takes 5–15 seconds, the first load after installing the longest',
  },
];

export const DEFAULT_SPEECH_MODEL_ID = PARAKEET_SPEECH_MODEL.id;

export function nativeSpeechModel(id: string): NativeSpeechModelInfo | undefined {
  return NATIVE_SPEECH_MODELS.find((model) => model.id === id);
}
