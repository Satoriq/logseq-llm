export type NativeModelState = 'idle' | 'working' | 'ready' | 'error';
export type NativeModelPhase = 'download' | 'prepare' | 'index' | 'ready';
export type NativeModelTaskStatus = { state: NativeModelState; phase: NativeModelPhase; detail: string };
export type NativeModelStatus = { chat: NativeModelTaskStatus; rag: NativeModelTaskStatus };

/** One chat model in the install list. */
export type LocalModelInfo = { id: string; label: string; note: string; bytes: number };
/** Where a model is: not on this Mac, fully downloaded, or on its way in or out. */
export type LocalModelState =
  | { state: 'missing' | 'installed' | 'removing' }
  | { state: 'partial'; bytes: number }
  | { state: 'installing'; bytes: number }
  | { state: 'error'; detail: string };

export type NativeModelSettingsOptions = {
  subscribe: (listener: (status: NativeModelStatus) => void) => () => void;
  buildRag: () => Promise<void>;
  reinstallRag: () => Promise<void>;
  models: readonly LocalModelInfo[];
  /** The speech-to-text model behind the composer's mic, in its own list. */
  speechModels?: readonly LocalModelInfo[];
  subscribeModels: (listener: (states: ReadonlyMap<string, LocalModelState>) => void) => () => void;
  install: (id: string) => void;
  cancel: (id: string) => void;
  remove: (id: string) => void;
};
