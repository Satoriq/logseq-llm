import { PluginEngineReadOnlyTools, pluginEngineReadOnlyToolDefinitions } from '../read-only/index.ts';
import { isEngineChatId } from '../chat-store/index.ts';
import { PluginEngineToolLoop } from '../tool-loop/index.ts';
import { ToolRunner } from '../tool-runner/index.ts';
import { PLUGIN_ENGINE_TURN_LOCK_PREFIX, PluginEngineTurnRunner } from '../turn-runner/index.ts';
import { editorTools } from '../../../../core/src/tools/editor-tools.ts';
import { readTools as sharedReadTools } from '../../../../core/src/tools/graph-read-tools.ts';
import type { PluginEngineReadOnlyRuntime, PluginEngineReadOnlyRuntimeOptions } from './types.ts';
import type { ToolDef } from '../../../../core/src/contracts/tool.ts';
import { hasMethods } from '../../../../core/src/shared/guards.ts';
import { omitUndefined } from '../../../../core/src/shared/objects.ts';

export type { PluginEngineReadOnlyRuntime, PluginEngineReadOnlyRuntimeOptions } from './types.ts';

function assertWriteTools({ writeTools = [], approvals }: PluginEngineReadOnlyRuntimeOptions): void {
  if (!Array.isArray(writeTools) || writeTools.some((tool: ToolDef) => tool.kind !== 'write')) {
    throw new Error('plugin-engine runtime write tools must be explicit write definitions');
  }

  if (writeTools.length > 0 && !approvals) {
    throw new Error('plugin-engine runtime write tools require approval cards');
  }
}

function assertOptions(options: PluginEngineReadOnlyRuntimeOptions): void {
  if (!options || typeof options !== 'object') {
    throw new Error('plugin-engine read-only runtime requires explicit options');
  }

  if (!options.reader || !options.policy || !hasMethods(options, ['ensureGraph'])) {
    throw new Error('plugin-engine read-only runtime requires a graph reader, policy, and graph guard');
  }

  assertTurnPorts(options);
  assertWriteTools(options);
}

function assertTurnPorts(options: PluginEngineReadOnlyRuntimeOptions): void {
  if (!hasMethods(options.chats, ['read', 'append', 'remove']) || !hasMethods(options.lock, ['runExclusive'])) {
    throw new Error('plugin-engine read-only runtime requires chat and exclusive-lock ports');
  }

  if (!hasMethods(options.ollama, ['complete', 'completeToolRound'])) {
    throw new Error('plugin-engine read-only runtime requires buffered text and tool-round Ollama ports');
  }

  if (!hasMethods(options.review, ['reviewText'])) {
    throw new Error('plugin-engine read-only runtime requires a content-review boundary');
  }

  if (!hasMethods(options.audit, ['record', 'forget']) || !hasMethods(options, ['events'])) {
    throw new Error('plugin-engine read-only runtime requires audit and activity ports');
  }
}

function runtimeTools(
  options: PluginEngineReadOnlyRuntimeOptions,
): Pick<PluginEngineReadOnlyRuntime, 'readTools' | 'toolDefinitions'> {
  const { reader, policy, ensureGraph } = options;
  const graphPorts = { reader, policy, ensureGraph };
  const readTools = new PluginEngineReadOnlyTools(graphPorts);
  const nativeReadDefinitions = pluginEngineReadOnlyToolDefinitions(readTools, options.appendRef);
  const nativeNames = new Set(nativeReadDefinitions.map((tool) => tool.name));
  // `get_page` and `search_pages` above deliberately replace their shared
  // counterparts: a native write must receive an opaque handle, never a raw
  // UUID. The rest is copied shared Bridge logic, not a second implementation.
  const sharedReadDefinitions = sharedReadTools(graphPorts).filter((tool) => !nativeNames.has(tool.name));
  return {
    readTools,
    toolDefinitions: [
      ...nativeReadDefinitions,
      ...sharedReadDefinitions,
      ...editorTools(graphPorts),
      ...(options.writeTools ?? []),
    ],
  };
}

function chatRemover({ lock, chats, audit }: PluginEngineReadOnlyRuntimeOptions): (chatId: string) => Promise<void> {
  return async (chatId) => {
    if (!isEngineChatId(chatId)) throw new Error('invalid engine chat id');

    await lock.runExclusive(PLUGIN_ENGINE_TURN_LOCK_PREFIX + chatId, async () => {
      // Erase the audit evidence first. If that fails, leave the journal for a
      // retry; deleting the journal first could strand identifiers permanently.
      if (!(await chats.read(chatId))) return;

      await audit.forget(chatId);
      await chats.remove(chatId);
    });
  };
}

/**
 * Wires the DB-native graph adapter into the reviewed ToolRunner, then into
 * the local tool loop and turn coordinator. The two local definitions stay in
 * front of the shared set because they issue opaque per-turn handles used by
 * native reviewed writes. Every other browser-safe read and editor action is
 * the same implementation the Bridge uses.
 */
export function createPluginEngineReadOnlyRuntime(
  options: PluginEngineReadOnlyRuntimeOptions,
): PluginEngineReadOnlyRuntime {
  assertOptions(options);
  const { chats, ollama, lock, audit, review, events } = options;
  const { readTools, toolDefinitions } = runtimeTools(options);
  const optionalPorts = omitUndefined({ identity: options.identity });
  const preflight = omitUndefined({ beforeRun: options.beforeTurn });
  const toolRunner = new ToolRunner({
    tools: toolDefinitions,
    review,
    audit,
    events,
    ...optionalPorts,
    ...omitUndefined({ approvals: options.approvals, reportUnexpected: options.reportUnexpected }),
  });
  const toolLoop = new PluginEngineToolLoop({
    ollama,
    tools: toolRunner,
    allowWrites: (options.writeTools ?? []).length > 0,
    ...preflight,
  });
  const turnRunner = new PluginEngineTurnRunner({
    chats,
    ollama,
    lock,
    systemPrompt: options.systemPrompt,
    toolLoop,
    audit,
    ...preflight,
    ...optionalPorts,
    ...omitUndefined({ emit: options.emit }),
  });
  return { readTools, toolDefinitions, toolRunner, toolLoop, turnRunner, removeChat: chatRemover(options) };
}
