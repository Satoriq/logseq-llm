import { NATIVE_CHAT_MODEL } from '../engine/gpu/native-huggingface-runtime.ts';
import { NativeAiAutomation } from '../engine/native-ai-automation.ts';
import type { NativeHuggingFaceChat } from '../engine/native-huggingface-chat.ts';
import { PluginEngineReadOnlyTools } from '../engine/read-only/index.ts';
import type { ModelChoice, ProviderInfo } from '../contracts/plugin-contracts.ts';
import { memoryAutoForSetting, memoryWordsForSetting, OFF, pickFor } from '../settings/plugin-settings-schema/index.ts';
import { log } from '../shared/logger.ts';
import { BridgeAiRelay } from './bridge-ai-relay.ts';
import { providerLocality } from './bridge-note-search.ts';
import type { BridgeNoteSearch } from './bridge-note-search.ts';
import type { LocalModels } from './browser-local/local-models.ts';
import type { GraphNoteIndex, NoteIndex } from './browser-local/note-index.ts';
import {
  activeGraphName,
  currentBridgeClient,
  currentSettings,
  editingState,
  loadPrivacySnapshot,
} from './logseq-host.ts';
import { PLUGIN_ENGINE_CHAT_PROVIDER } from './plugin-engine-chat-client-constants.ts';

type ChangedBlock = { uuid?: unknown; title?: unknown; content?: unknown };

type AiMentionsOptions = {
  chat: NativeHuggingFaceChat;
  localModels: LocalModels;
  noteIndex: NoteIndex;
  bridgeSearch: BridgeNoteSearch;
  syncPrivacy: () => Promise<void>;
  /** The providers the settings page last listed. */
  providers: () => readonly ProviderInfo[];
};

/** @ai's model and web search, under their 0.30.124 names, or their earlier worker* names. */
function aiModelSetting(): string | undefined {
  const { aiModel, workerModel } = currentSettings();
  return aiModel ?? workerModel;
}

function aiWebSetting(): boolean {
  const { aiWebSearch, workerWeb } = currentSettings();
  return (aiWebSearch ?? workerWeb) === true;
}

/** Answers notes that mention @ai, with the browser-local or the Bridge model the settings name. */
export class AiMentions {
  readonly #options: AiMentionsOptions;
  readonly #relay: BridgeAiRelay;
  #native: { graph: string; automation: NativeAiAutomation } | null = null;

  constructor(options: AiMentionsOptions) {
    this.#options = options;
    this.#relay = new BridgeAiRelay({
      send: (notes) => this.#sendToBridge(notes),
      editingBlock: async () => {
        const editing = await editingState();
        return typeof editing === 'string' ? editing : null;
      },
      onError: (error) => log.warn('could not send @ai notes to the Bridge', error),
    });
  }

  blocksChanged(blocks: readonly ChangedBlock[], uuids: readonly string[]): void {
    if (this.#nativeModel() !== null) {
      void this.#nativeForActiveGraph()
        .then((automation) => automation.enqueue(uuids))
        .catch((error) => log.warn('native @ai setup failed', error));
    } else if (this.#bridgeModel()) {
      this.#relay.noteChanged(blocks.map((block) => ({ uuid: block.uuid, text: block.title ?? block.content })));
    }
  }

  /** The Bridge holds its @ai model and web search itself; they must match the settings. */
  async syncBridgeSettings(): Promise<void> {
    const bridge = currentBridgeClient();
    if (!bridge) return;

    await bridge
      .saveAiTagEnabled(currentSettings().aiTagEnabled !== false)
      .catch((error) => log.warn('could not set automatic AI tagging', error));
    await bridge
      .saveWorker(this.#bridgeModel())
      .catch((error) => log.warn('could not set the Bridge @ai model', error));
    await bridge.saveWorkerWeb(aiWebSetting()).catch((error) => log.warn('could not set @ai web search', error));
    // The Bridge builds every prompt, so it keeps the memory budget too.
    await bridge
      .saveMemoryWords(memoryWordsForSetting(currentSettings().memoryWords))
      .catch((error) => log.warn('could not set the memory budget', error));
    await bridge
      .saveMemoryAuto(memoryAutoForSetting(currentSettings().memorySaving))
      .catch((error) => log.warn('could not set how memories are saved', error));
  }

  /** Stops the browser-local answers made for an earlier graph or privacy policy. */
  stopNative(): void {
    this.#native?.automation.stop();
    this.#native = null;
  }

  /** The browser-local model the setting names. A stale Bridge choice disables it rather than falling back. */
  #nativeModel(): string | null {
    const selected = aiModelSetting();
    if (selected === OFF) return null;

    const { chat, localModels } = this.#options;
    if (!selected) return localModels.isInstalled(NATIVE_CHAT_MODEL.id) ? NATIVE_CHAT_MODEL.id : null;

    const named = chat
      .models()
      .filter((model) => localModels.isInstalled(model.id))
      .find((model) => selected === model.label || selected.endsWith(` · ${model.label}`));
    return named?.id ?? null;
  }

  /** @ai's Bridge model (Claude, Codex…), when the setting names one the Bridge offers. */
  #bridgeModel(): ModelChoice | null {
    const selected = aiModelSetting();
    if (!selected || selected === OFF) return null;

    return pickFor(
      this.#options.providers().filter((provider) => provider.id !== PLUGIN_ENGINE_CHAT_PROVIDER),
      selected,
    );
  }

  async #sendToBridge(notes: readonly { uuid: string; text: string }[]): Promise<void> {
    const bridge = currentBridgeClient();
    const target = this.#bridgeModel();
    if (!bridge || !target) return;

    // The Bridge reads these notes for a Bridge model: it needs the current lists first.
    await this.#options.syncPrivacy();
    const found = await this.#options.bridgeSearch.findForNotes(notes, providerLocality(target.provider));
    await bridge.graphEvents(
      notes.map((note) => note.uuid),
      found,
    );
  }

  async #nativeForActiveGraph(): Promise<NativeAiAutomation> {
    const index = await this.#options.noteIndex.forActiveGraph();

    if (this.#native?.graph !== index.graph) {
      this.#native = { graph: index.graph, automation: this.#createAutomation(index) };
    }

    return this.#native.automation;
  }

  #createAutomation({ graph, nativeGraph, policy }: GraphNoteIndex): NativeAiAutomation {
    const ensureGraph = async (): Promise<void> => {
      if ((await activeGraphName()) !== graph) throw new Error('The active graph changed while @ai was running.');
    };

    // The same privacy-filtered, reference-redacted rendering as the native get_page tool.
    const pageReader = new PluginEngineReadOnlyTools({ reader: nativeGraph, policy, ensureGraph });
    return new NativeAiAutomation({
      pageOutline: (pageId) => pageReader.pageOutline(pageId, { locality: 'local' }),
      graph: nativeGraph,
      policy,
      ensureGraph,
      chat: this.#options.chat,
      model: () => this.#nativeModel(),
      bannedWords: async () => (await loadPrivacySnapshot(graph)).bannedWords,
      // The automation hands over inert plain text (no tags, links, refs,
      // properties, macros, images or HTML), so Logseq stores words only.
      appendReply: async (sourceUuid, text) => {
        await logseq.Editor.insertBlock(sourceUuid, `AI: ${text}`, { sibling: false });
      },
      // Logseq saves a block while it is typed; answer only once the user has left it.
      editingBlock: editingState,
      onError: (error) => log.warn('native @ai failed', error),
    });
  }
}
