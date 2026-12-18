import type { Effort, PrivacyLevel } from '../../contracts/plugin-contracts';

/** The effort a new chat starts at. A model that doesn't offer it starts at Auto. */
export const DEFAULT_EFFORT_CHOICES: { label: string; effort: Effort }[] = [
  { label: 'Auto', effort: 'auto' },
  { label: 'Off', effort: 'off' },
  { label: 'Low', effort: 'low' },
  { label: 'Medium', effort: 'medium' },
  { label: 'High', effort: 'high' },
  { label: 'Extra high', effort: 'xhigh' },
  { label: 'Max', effort: 'max' },
];

/** "Memory sent with each message": words of the AI Memory page; Off sends none. 1,000 is the Bridge's default. */
export const MEMORY_WORD_SETTINGS: { label: string; words: number }[] = [
  { label: 'Off', words: 0 },
  { label: '250 words', words: 250 },
  { label: '500 words', words: 500 },
  { label: '1,000 words', words: 1_000 },
  { label: '2,000 words', words: 2_000 },
];
export const DEFAULT_MEMORY_WORDS_LABEL = '1,000 words';

/** "Save memories": the first is the default. */
export const MEMORY_SAVING_SETTINGS = { auto: 'Automatically', ask: 'Always ask' } as const;

export const PRIVACY_LEVELS: { id: PrivacyLevel; label: string; hint: string }[] = [
  { id: 'local', label: 'Local models only', hint: "Cloud models can't read what matches." },
  {
    id: 'cloud',
    label: 'Cloud models',
    hint: 'Empty, cloud models read everything the other lists allow. With rules here, they read only what matches, and the rest stays local.',
  },
  { id: 'none', label: 'No model', hint: 'No model can read what matches, local or cloud.' },
];

export const AI_WEB_SEARCH_TEXT = {
  title: '@ai web search',
  description: 'Claude and Codex may search the web when they answer @ai. Browser-local models never search the web.',
} as const;

export const OFF = 'Off';

/** The @ai settings were named for the Bridge's worker; these are their names on the settings page now. */
export const AI_MODEL_KEY = 'aiModel';
export const AI_WEB_KEY = 'aiWebSearch';
