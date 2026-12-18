import type { NativeModelPhase } from './types.ts';

export const NATIVE_MODEL_CLASS = {
  section: 'desc-item lsai-native-models',
  card: 'lsai-native-model-card',
  checklist: 'lsai-native-model-card lsai-local-models',
  title: 'lsai-privacy-label',
  hint: 'lsai-native-model-hint',
  about: 'lsai-native-model-about',
  steps: 'lsai-native-model-steps',
  step: 'lsai-native-model-step',
  stepActive: 'is-active',
  stepComplete: 'is-complete',
  status: 'lsai-native-model-status',
  actions: 'lsai-native-model-actions',
  primaryButton: 'lsai-write-btn lsai-write-yes',
  button: 'lsai-write-btn',
  deleteButton: 'lsai-write-btn lsai-write-no',
  model: 'lsai-local-model',
  modelBox: 'lsai-local-model-box',
  modelName: 'lsai-local-model-name',
  modelMeta: 'lsai-local-model-meta',
  modelStatus: 'lsai-local-model-status',
  modelActions: 'lsai-local-model-actions',
} as const;

export function localModelBoxId(modelId: string): string {
  return `lsai-local-model-${modelId.replace(/[^a-z0-9]+/giu, '-')}`;
}

export type NoteSearchStep = Exclude<NativeModelPhase, 'ready'>;

/** The note-search steps shown as "1. Load  2. Prepare  3. Build index". */
export const NOTE_SEARCH_STEPS: readonly NoteSearchStep[] = ['download', 'prepare', 'index'];

const NOTE_SEARCH_STEP_NAME: Record<NoteSearchStep, string> = {
  download: 'Load',
  prepare: 'Prepare',
  index: 'Build index',
};

export const BYTES_PER_GB = 1e9;
export const BYTES_PER_MB = 1e6;
export const PERCENT = 100;

export const NATIVE_MODEL_TEXT = {
  checklistTitle: 'Chat models on this Mac',
  checklistHint:
    'Tick the models you want in the chat Model menu. Each downloads once from Hugging Face, is checked against its pinned fingerprint, and then works offline. Untick one to delete its files.',
  speechTitle: 'Voice input on this Mac',
  speechHint:
    'Tick a model to use the mic in the chat composer, and pick which one it uses under Voice input below. Speech is transcribed on this Mac, and the text waits in the draft until you press Send. A model loads into memory when you press the mic, so most of the wait passes while you speak; the first load after installing takes longest, so the first transcript may take a few extra seconds. Parakeet Ultra: by Moondream, from NVIDIA Parakeet TDT 0.6B v3; ONNX conversion by maaaaat and ryusei.io; CC BY 4.0. Cohere Transcribe 2 Nano: by Cohere; ONNX conversion by onnx-community; Apache 2.0.',
  noteSearchTitle: 'Note search · Qwen3-Embedding-0.6B',
  noteSearchAbout:
    'Search by meaning (RAG). A small embedding model runs on this Mac and turns each block into a vector: a list of numbers where similar meanings sit close together, so "burnout" also finds "exhausted at work". The vectors form a vector database that Logseq keeps in its plugin storage on this Mac (~/.logseq/storages/logseq-ai-panel), one per graph. It is not in your notes and holds no note text: each hit is re-read from the graph and checked against your privacy rules before a model sees it. Every chat model, Claude and Codex included, searches it with search_knowledge.',
  step: (position: number, phase: NoteSearchStep) => `${position}. ${NOTE_SEARCH_STEP_NAME[phase]}`,
  working: {
    download: 'Loading embedding…',
    prepare: 'Preparing embedding…',
    index: 'Building the index…',
    ready: 'Building the index…',
  },
  rebuild: 'Rebuild the index',
  retry: 'Retry',
  build: 'Download & build the index',
  reinstall: 'Reinstall & rebuild',
  reinstallTitle:
    'Remove this plugin’s cached embedding files, download them again, then rebuild this graph’s search index.',
  gigabytes: (amount: number) => `${amount.toFixed(1)} GB`,
  megabytes: (amount: number) => `${amount} MB`,
  meta: (size: string, note: string) => `${size} · ${note}`,
  cancel: 'Cancel',
  keep: 'Keep',
  deleteFiles: (size: string) => `Delete ${size}`,
  downloading: (percent: number, size: string) => `Downloading… ${percent}% of ${size}`,
  deleting: 'Deleting…',
  confirmDelete: 'Delete its files? You can download it again later.',
  installed: 'Installed',
  partial: (size: string) => `Partly downloaded (${size}). Tick to finish.`,
} as const;
