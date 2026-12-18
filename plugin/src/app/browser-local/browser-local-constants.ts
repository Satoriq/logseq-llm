import { MS_PER_SECOND } from '../../../../core/src/shared/units.ts';

export const MODEL_PROGRESS_INTERVAL_MS = MS_PER_SECOND;

export const CHAT_MODEL_STATUS = {
  notLoaded: 'Not loaded. Browser cache keeps model files after their first download.',
  ready: 'Ready for native chat in this Logseq session.',
  loading: (model: string) => `Loading ${model} for this chat…`,
  restarting: (model: string) => `Restarting ${model}…`,
  unnamedModel: 'browser-local model',
  prepareFailed: 'Browser-local model preparation failed.',
  restartFailed: 'Browser-local model restart failed.',
} as const;

export const NOTE_INDEX_STATUS = {
  notBuilt: 'Not built for this graph yet.',
  graphChanged: 'Not built for the newly active graph yet.',
  upToDate: 'Index is up to date with your latest edits.',
  pending: (count: number) =>
    `${count} changed block${count === 1 ? '' : 's'} will be re-indexed after a quiet moment.`,
  preparing: (size: string) =>
    `Preparing Qwen3-Embedding-0.6B (a first use downloads ${size}, checked against pinned SHA-256s)…`,
  starting: 'Embedding model ready. Starting this graph’s private RAG index…',
  removingModel: 'Removing cached Qwen3-Embedding-0.6B files…',
  buildFailed: 'Native RAG indexing failed.',
  reinstallFailed: 'Native RAG reinstall failed.',
} as const;

export const NOTE_INDEX_MESSAGE = {
  ready: 'Logseq AI native RAG index is ready with Qwen3-Embedding-0.6B.',
  failed: (reason: string) => `Logseq AI native RAG: ${reason}`,
} as const;

export const EMBEDDING_MODEL_NAME = 'Qwen3-Embedding-0.6B';

export const LOCAL_MODEL_TEXT = {
  downloadFailed: 'The download failed.',
  retryHint: 'Tick again to retry.',
  removeFailed: 'Could not delete the model files.',
  cancelled: 'Download cancelled.',
} as const;
