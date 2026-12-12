import { PluginEngineReadOnlyTools, pluginEngineReadOnlyToolDefinitions } from '../read-only/index.ts';
import { isEngineChatId } from '../chat-store/index.ts';
import { PluginEngineToolLoop } from '../tool-loop/index.ts';
import { ToolRunner } from '../tool-runner/index.ts';
import { PLUGIN_ENGINE_TURN_LOCK_PREFIX, PluginEngineTurnRunner } from '../turn-runner/index.ts';
import { editorTools } from '../../../../core/src/tools/editor-tools.ts';
import { readTools as sharedReadTools } from '../../../../core/src/tools/graph-read-tools.ts';
import type { PluginEngineReadOnlyRuntime, PluginEngineReadOnlyRuntimeOptions } from './types.ts';

export type { PluginEngineReadOnlyRuntime, PluginEngineReadOnlyRuntimeOptions } from './types.ts';

function assertOptions(options: PluginEngineReadOnlyRuntimeOptions): void {
  if (!options || typeof options !== 'object') throw new Error('plugin-engine read-only runtime requires explicit options');
  if (!options.reader || !options.policy || typeof options.ensureGraph !== 'function') {
    throw new Error('plugin-engine read-only runtime requires a graph reader, policy, and graph guard');
  }
  if (!options.chats || typeof options.chats.read !== 'function' || typeof options.chats.append !== 'function' || typeof options.chats.remove !== 'function' || !options.lock || typeof options.lock.runExclusive !== 'function') {
    throw new Error('plugin-engine read-only runtime requires chat and exclusive-lock ports');
  }
  if (!options.ollama || typeof options.ollama.complete !== 'function' || typeof options.ollama.completeToolRound !== 'function') {
    throw new Error('plugin-engine read-only runtime requires buffered text and tool-round Ollama ports');
  }
  if (!options.review || typeof options.review.reviewText !== 'function') {
    throw new Error('plugin-engine read-only runtime requires a content-review boundary');
  }
  if (!options.audit || typeof options.audit.record !== 'function' || typeof options.audit.forget !== 'function' || typeof options.events !== 'function') {
    throw new Error('plugin-engine read-only runtime requires audit and activity ports');
  }
  if (options.writeTools !== undefined && (!Array.isArray(options.writeTools) || options.writeTools.some((tool) => tool.kind !== 'write'))) {
    throw new Error('plugin-engine runtime write tools must be explicit write definitions');
  }
  if ((options.writeTools?.length ?? 0) > 0 && !options.approvals) {
    throw new Error('plugin-engine runtime write tools require approval cards');
  }
}

/**
 * Wires the DB-native graph adapter into the reviewed ToolRunner, then into
 * the local tool loop and turn coordinator. The two local definitions stay in
 * front of the shared set because they issue opaque per-turn handles used by
 * native reviewed writes. Every other browser-safe read and editor action is
 * the same implementation the Bridge uses.
 */
export function createPluginEngineReadOnlyRuntime(options: PluginEngineReadOnlyRuntimeOptions): PluginEngineReadOnlyRuntime {
  assertOptions(options);
  const nativeReadTools = new PluginEngineReadOnlyTools({
    reader: options.reader,
    policy: options.policy,
    ensureGraph: options.ensureGraph,
  });
  const nativeReadDefinitions = pluginEngineReadOnlyToolDefinitions(nativeReadTools, options.appendRef);
  const nativeNames = new Set(nativeReadDefinitions.map((tool) => tool.name));
  const sharedGraphDependencies = {
    reader: options.reader,
    policy: options.policy,
    ensureGraph: options.ensureGraph,
  };
  // `get_page` and `search_pages` above deliberately replace their shared
  // counterparts: a native write must receive an opaque handle, never a raw
  // UUID. The rest is copied shared Bridge logic, not a second implementation.
  const sharedReadDefinitions = sharedReadTools(sharedGraphDependencies).filter((tool) => !nativeNames.has(tool.name));
  const toolDefinitions = [
    ...nativeReadDefinitions,
    ...sharedReadDefinitions,
    ...editorTools(sharedGraphDependencies),
    ...(options.writeTools ?? []),
  ];
  const toolRunner = new ToolRunner({
    tools: toolDefinitions,
    review: options.review,
    audit: options.audit,
    events: options.events,
    ...(options.approvals === undefined ? {} : { approvals: options.approvals }),
    ...(options.identity === undefined ? {} : { identity: options.identity }),
    ...(options.reportUnexpected === undefined ? {} : { reportUnexpected: options.reportUnexpected }),
  });
  const toolLoop = new PluginEngineToolLoop({
    ollama: options.ollama,
    tools: toolRunner,
    ...(options.writeTools?.length ? { allowWrites: true } : {}),
    ...(options.beforeTurn === undefined ? {} : { beforeRun: options.beforeTurn }),
  });
  const turnRunner = new PluginEngineTurnRunner({
    chats: options.chats,
    ollama: options.ollama,
    lock: options.lock,
    systemPrompt: options.systemPrompt,
    toolLoop,
    audit: options.audit,
    ...(options.beforeTurn === undefined ? {} : { beforeRun: options.beforeTurn }),
    ...(options.identity === undefined ? {} : { identity: options.identity }),
    ...(options.emit === undefined ? {} : { emit: options.emit }),
  });
  const removeChat = async (chatId: string): Promise<void> => {
    if (!isEngineChatId(chatId)) throw new Error('invalid engine chat id');
    await options.lock.runExclusive(PLUGIN_ENGINE_TURN_LOCK_PREFIX + chatId, async () => {
      // Erase the audit evidence first. If that fails, leave the journal for a
      // retry; deleting the journal first could strand identifiers permanently.
      if (!(await options.chats.read(chatId))) return;
      await options.audit.forget(chatId);
      await options.chats.remove(chatId);
    });
  };
  return { readTools: nativeReadTools, toolDefinitions, toolRunner, toolLoop, turnRunner, removeChat };
}
