import { errorMessage } from '../../../../core/src/shared/errors.ts';
import { nativeChatModel, NATIVE_CHAT_MODEL } from '../../engine/gpu/native-huggingface-runtime.ts';
import type { NativeHuggingFaceChat } from '../../engine/native-huggingface-chat.ts';
import { createPluginEngineNativeReadOnlyRuntime } from '../../engine/native-read-only-runtime/index.ts';
import { PLUGIN_ENGINE_NATIVE_READ_ONLY_BASE_SYSTEM_PROMPT } from '../../engine/native-system-prompt.ts';
import { activeGraphName, loadPrivacySnapshot } from '../logseq-host.ts';
import { logseqWriteEditors } from '../logseq-write-editors.ts';
import { PluginEngineChatClient } from '../plugin-engine-chat-client.ts';
import type { NativeQwenControls, PluginEngineChatClientOptions } from '../plugin-engine-chat/types.ts';
import { CHAT_MODEL_STATUS } from './browser-local-constants.ts';
import type { LocalModels } from './local-models.ts';
import type { ModelStatusBoard } from './model-status.ts';

type EngineChatPorts = { chat: NativeHuggingFaceChat; localModels: LocalModels; status: ModelStatusBoard };

function modelControls({ chat, status }: EngineChatPorts): NativeQwenControls {
  const modelName = (model: string): string => nativeChatModel(model)?.label ?? CHAT_MODEL_STATUS.unnamedModel;

  const trackLoading = async (load: () => Promise<void>, failure: string): Promise<void> => {
    try {
      await load();
      status.set('chat', { state: 'ready', phase: 'ready', detail: CHAT_MODEL_STATUS.ready });
    } catch (error) {
      status.set('chat', { state: 'error', phase: 'prepare', detail: errorMessage(error, failure) });
      throw error;
    }
  };

  return {
    status: (model) => chat.status(model),
    preview: (request) => chat.preview(request),
    capture: (signal, receive) => chat.capture(signal, receive),
    streamTo: (signal, listener) => chat.streamTo(signal, listener),
    attachImages: (signal, images) => chat.attachImages(signal, images),
    readsImages: (model) => nativeChatModel(model)?.images === true,
    prepare: (model = NATIVE_CHAT_MODEL.id) => {
      const name = modelName(model);
      status.set('chat', { state: 'working', phase: 'download', detail: CHAT_MODEL_STATUS.loading(name) });
      return trackLoading(() => chat.prepare(model, status.progress('chat', name)), CHAT_MODEL_STATUS.prepareFailed);
    },
    restart: (model = NATIVE_CHAT_MODEL.id) => {
      const detail = CHAT_MODEL_STATUS.restarting(modelName(model));
      status.set('chat', { state: 'working', phase: 'prepare', detail });
      return trackLoading(() => chat.restart(model), CHAT_MODEL_STATUS.restartFailed);
    },
  };
}

function runtimeFactory(chat: NativeHuggingFaceChat): PluginEngineChatClientOptions['createRuntime'] {
  return async (events, review) => {
    const graph = await activeGraphName();
    if (!graph) throw new Error('Plugin engine beta needs Logseq to have one active graph');

    // Native DB chats own their policy from first use. This deliberately
    // never imports Bridge configuration.
    await loadPrivacySnapshot(graph);
    return createPluginEngineNativeReadOnlyRuntime({
      db: logseq.DB,
      graph,
      activeGraph: activeGraphName,
      storage: logseq.FileStorage,
      ollama: chat,
      baseSystemPrompt: PLUGIN_ENGINE_NATIVE_READ_ONLY_BASE_SYSTEM_PROMPT,
      events,
      review,
      appendWrite: { ...logseqWriteEditors, approvals: review },
    });
  };
}

/**
 * Browser-local chats. The client is inert until one is selected: its factory
 * rechecks the active graph and privacy snapshot before it can create a
 * durable chat or ask a local model.
 */
export function createEngineChatClient(ports: EngineChatPorts): PluginEngineChatClient {
  const { chat, localModels } = ports;
  return new PluginEngineChatClient({
    createRuntime: runtimeFactory(chat),
    models: async () => {
      await localModels.ready();
      return chat.models().filter((model) => localModels.isInstalled(model.id));
    },
    nativeQwen: modelControls(ports),
  });
}
