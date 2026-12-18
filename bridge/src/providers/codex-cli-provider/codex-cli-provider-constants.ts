import type { ModelInfo } from '../provider-types.ts';

/** A reliable fallback when an older CLI has no bundled model catalog. */
export const CODEX_DEFAULT_MODEL: ModelInfo = { id: 'default', label: 'Codex (Automatic)', efforts: ['auto'] };

/** The panel's step line while Codex runs its own web search. */
export const WEB_SEARCH_STEP_LABEL = 'searching the web';

export const IMAGE_STEP_LABEL = 'Generate image';
