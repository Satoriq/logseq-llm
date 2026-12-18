import { errorMessage } from '../../../../core/src/shared/errors.ts';
import { startModelInstaller } from '../../engine/gpu/model-install-client.ts';
import type { ModelInstaller } from '../../engine/gpu/model-install-client.ts';
import { isInstalled, modelInstallState, modelManifest, removeModel } from '../../engine/gpu/model-install.ts';
import type { ModelInstallState } from '../../engine/gpu/model-install.ts';
import {
  nativeChatModel,
  NATIVE_CHAT_MODELS,
  NATIVE_TRANSFORMERS_CACHE_KEY,
} from '../../engine/gpu/native-huggingface-runtime.ts';
import { NATIVE_MODEL_VERIFICATION_CACHE } from '../../engine/gpu/native-model-fetch.ts';
import { NATIVE_SPEECH_MODELS } from '../../engine/speech/speech-models.ts';
import type { LocalModelState } from '../../settings/native-model-settings/index.ts';
import { log } from '../../shared/logger.ts';
import { LOCAL_MODEL_TEXT } from './browser-local-constants.ts';

/** Chat models and the voice models share the install list, the cache and its states. */
const INSTALLABLE_MODEL_IDS = [...NATIVE_CHAT_MODELS, ...NATIVE_SPEECH_MODELS].map((model) => model.id);

type StatesListener = (states: ReadonlyMap<string, LocalModelState>) => void;

type LocalModelsOptions = {
  /** Frees a loaded model before its files are deleted. */
  unload: (id: string) => Promise<void>;
  /** The chat models on this Mac are different now. */
  onInstalledChange: () => void;
};

function localModelState(state: ModelInstallState): LocalModelState {
  if (isInstalled(state)) return { state: 'installed' };

  return state.files > 0 ? { state: 'partial', bytes: state.bytes } : { state: 'missing' };
}

/**
 * Which models are on this Mac. Only installed models are offered in the Model
 * menu, accepted by a chat or used by @ai; nothing downloads because a model
 * was picked.
 */
export class LocalModels {
  readonly #options: LocalModelsOptions;
  readonly #states = new Map<string, LocalModelState>();
  readonly #listeners = new Set<StatesListener>();
  readonly #downloads = new Map<string, AbortController>();
  #installer: ModelInstaller | null = null;
  #loaded: Promise<void> | null = null;

  constructor(options: LocalModelsOptions) {
    this.#options = options;
  }

  isInstalled(id: string): boolean {
    return this.#states.get(id)?.state === 'installed';
  }

  installedChatModels(): Set<string> {
    return new Set([...this.#states.keys()].filter((id) => this.isInstalled(id) && nativeChatModel(id) !== undefined));
  }

  /** Resolves once the model cache was read for the first time. */
  ready(): Promise<void> {
    return (this.#loaded ??= this.refresh());
  }

  subscribe(listener: StatesListener): () => void {
    this.#listeners.add(listener);
    listener(this.#states);
    void this.refresh();
    return () => this.#listeners.delete(listener);
  }

  async refresh(): Promise<void> {
    const before = this.#installedKey();

    try {
      await this.#readStates(await globalThis.caches.open(NATIVE_TRANSFORMERS_CACHE_KEY));
    } catch (error) {
      log.warn('could not read the local model cache', error);
    }

    this.#announce();
    if (this.#installedKey() !== before) this.#options.onInstalledChange();
  }

  install(id: string): void {
    if (!this.#downloads.has(id) && modelManifest(id)) void this.#download(id);
  }

  cancelInstall(id: string): void {
    this.#downloads.get(id)?.abort(new Error(LOCAL_MODEL_TEXT.cancelled));
  }

  remove(id: string): void {
    if (!this.#downloads.has(id) && modelManifest(id)) void this.#deleteFiles(id);
  }

  #installedKey(): string {
    return [...this.installedChatModels()].sort().join(',');
  }

  async #readStates(cache: Cache): Promise<void> {
    for (const id of INSTALLABLE_MODEL_IDS) {
      const current = this.#states.get(id)?.state;
      const manifest = modelManifest(id);
      if (!manifest || current === 'installing' || current === 'removing') continue;

      this.#states.set(id, localModelState(await modelInstallState(manifest, cache)));
    }
  }

  async #download(id: string): Promise<void> {
    const controller = new AbortController();
    this.#downloads.set(id, controller);
    this.#set(id, { state: 'installing', bytes: 0 });

    try {
      await (this.#installer ??= startModelInstaller()).install(
        id,
        ({ bytes }) => this.#set(id, { state: 'installing', bytes }),
        controller.signal,
      );
      this.#states.delete(id);
    } catch (error) {
      const message = errorMessage(error, LOCAL_MODEL_TEXT.downloadFailed);
      this.#states.set(
        id,
        controller.signal.aborted
          ? { state: 'missing' }
          : { state: 'error', detail: `${message} ${LOCAL_MODEL_TEXT.retryHint}` },
      );
    } finally {
      this.#downloads.delete(id);
    }

    await this.refresh();
  }

  async #deleteFiles(id: string): Promise<void> {
    this.#set(id, { state: 'removing' });

    try {
      await this.#options.unload(id);
      const manifest = modelManifest(id);
      const cache = await globalThis.caches.open(NATIVE_TRANSFORMERS_CACHE_KEY);
      const verified = await globalThis.caches.open(NATIVE_MODEL_VERIFICATION_CACHE).catch(() => null);
      if (manifest) await removeModel(manifest, cache, verified);

      this.#states.delete(id);
    } catch (error) {
      this.#states.set(id, { state: 'error', detail: errorMessage(error, LOCAL_MODEL_TEXT.removeFailed) });
    }

    await this.refresh();
  }

  #set(id: string, state: LocalModelState): void {
    this.#states.set(id, state);
    this.#announce();
  }

  #announce(): void {
    for (const listener of this.#listeners) listener(this.#states);
  }
}
