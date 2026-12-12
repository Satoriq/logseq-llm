import { createPluginEngineAuditStore } from '../audit-store/index.ts';
import { createPluginEngineChatStore } from '../chat-store/index.ts';
import { ContentReview } from '../content-review/index.ts';
import { createPluginEngineUserInstructionsStore } from '../instructions-store/index.ts';
import { bannedWordsFromPluginPrivacySnapshot, openPluginPrivacySnapshotForGraph, policyFromPluginPrivacySnapshot } from '../privacy-store/index.ts';
import type { PluginPrivacySnapshot } from '../privacy-store/index.ts';
import { createPluginEngineReadOnlyRuntime } from '../read-only-runtime/index.ts';
import { PluginEngineAppendHandleStore, pluginEngineReviewedAppendWriteTool } from '../reviewed-append-write/index.ts';
import { pluginEngineReviewedUpdateWriteTool } from '../reviewed-update-write/index.ts';
import { pluginEngineReviewedPageWriteTools } from '../reviewed-page-write/index.ts';
import { pluginEngineReviewedBlockStructureWriteTools } from '../reviewed-block-structure-write/index.ts';
import { pluginEngineReviewedMetadataWriteTool } from '../reviewed-metadata-write/index.ts';
import { createPluginEngineRuleOverrideStore } from '../rules-store/index.ts';
import { SdkGraphPort } from '../sdk-graph/index.ts';
import { PluginEngineSdkInsertWriter } from '../sdk-insert-writer/index.ts';
import type { SdkGraphReadiness } from '../sdk-graph/index.ts';
import { createWebExclusiveLock } from '../storage/index.ts';
import type { PluginEngineNativeReadOnlyRuntime, PluginEngineNativeReadOnlyRuntimeOptions } from './types.ts';

export type { PluginEngineNativeReadOnlyRuntime, PluginEngineNativeReadOnlyRuntimeOptions } from './types.ts';

function unsupportedGraphError(readiness: SdkGraphReadiness): Error {
  return new Error(
    readiness.schema === 'legacy'
      ? 'plugin-engine native read-only runtime needs the Logseq DB graph schema; legacy graphs remain disabled'
      : 'plugin-engine native read-only runtime needs a supported Logseq DB graph schema',
  );
}

function assertOptions(options: PluginEngineNativeReadOnlyRuntimeOptions): asserts options is PluginEngineNativeReadOnlyRuntimeOptions & { graph: string } {
  if (!options || typeof options !== 'object' || !options.db || typeof options.db.datascriptQuery !== 'function') {
    throw new Error('plugin-engine native read-only runtime requires a Logseq DB port');
  }
  if (!options.storage || typeof options.storage.getItem !== 'function' || typeof options.storage.setItem !== 'function') {
    throw new Error('plugin-engine native read-only runtime requires FileStorage');
  }
  if (typeof options.activeGraph !== 'function') {
    throw new Error('plugin-engine native read-only runtime requires an active-graph guard');
  }
  if (typeof options.baseSystemPrompt !== 'string' || options.baseSystemPrompt.trim() === '') {
    throw new Error('plugin-engine native read-only runtime requires a non-empty built-in system prompt');
  }
  if (typeof options.graph !== 'string' || options.graph.trim() === '' || options.graph.length > 300 || /[\n\r]/.test(options.graph)) {
    throw new Error('plugin-engine native read-only runtime requires the active Logseq graph name');
  }
  if (options.appendWrite !== undefined && (!options.appendWrite.editor || typeof options.appendWrite.editor.insertBatchBlock !== 'function' || !options.appendWrite.approvals)) {
    throw new Error('plugin-engine native append write requires editor and approval ports');
  }
  if (options.appendWrite?.pageEditor !== undefined && (typeof options.appendWrite.pageEditor.createPage !== 'function' || typeof options.appendWrite.pageEditor.deletePage !== 'function' || typeof options.appendWrite.pageEditor.renamePage !== 'function')) {
    throw new Error('plugin-engine native page writes require SDK page editor operations');
  }
  if (options.appendWrite?.blockEditor !== undefined && (typeof options.appendWrite.blockEditor.removeBlock !== 'function' || typeof options.appendWrite.blockEditor.moveBlock !== 'function')) {
    throw new Error('plugin-engine native block structure writes require SDK block editor operations');
  }
  const metadataEditor = options.appendWrite?.metadataEditor;
  if (metadataEditor !== undefined && ['upsertBlockProperty', 'removeBlockProperty', 'addBlockTag', 'removeBlockTag', 'createTag'].some((method) => typeof (metadataEditor as Record<string, unknown>)[method] !== 'function')) {
    throw new Error('plugin-engine native tag and property writes require SDK property, tag and tag-creation operations');
  }
}

function privacySnapshotFingerprint(snapshot: PluginPrivacySnapshot): string {
  return JSON.stringify([
    snapshot.version,
    snapshot.graph,
    snapshot.staticRules.deny,
    snapshot.staticRules.allow,
    snapshot.pills.local,
    snapshot.pills.cloud,
    snapshot.pills.none,
    snapshot.bannedWords,
  ]);
}

async function assertActiveGraph(options: PluginEngineNativeReadOnlyRuntimeOptions & { graph: string }): Promise<void> {
  const activeGraph = await options.activeGraph();
  if (activeGraph !== options.graph) {
    throw new Error('plugin-engine native read-only runtime must be recreated after Logseq changes graphs');
  }
}

/**
 * Builds production plugin-owned adapters only after an explicit durable policy
 * snapshot exists and the native graph declares the supported DB schema. It
 * performs no model call by itself. `plugin-entry.ts` constructs it only for
 * the explicit readiness preflight and the separately selected local beta route.
 */
export async function createPluginEngineNativeReadOnlyRuntime(
  options: PluginEngineNativeReadOnlyRuntimeOptions,
): Promise<PluginEngineNativeReadOnlyRuntime> {
  assertOptions(options);
  const { privacy, snapshot } = await openPluginPrivacySnapshotForGraph(options.storage, options.graph, options.locks);
  if (!snapshot) throw new Error('plugin-engine native read-only runtime requires an explicit saved privacy snapshot');
  const policy = policyFromPluginPrivacySnapshot(snapshot);
  const expectedPrivacyFingerprint = privacySnapshotFingerprint(snapshot);

  const currentSnapshot = async (): Promise<PluginPrivacySnapshot> => {
    const current = await privacy.readForGraph(options.graph);
    if (!current) throw new Error('plugin-engine native read-only runtime requires an explicit saved privacy snapshot');
    if (privacySnapshotFingerprint(current) !== expectedPrivacyFingerprint) {
      throw new Error('plugin-engine native read-only runtime must be recreated after its privacy policy changes');
    }
    return current;
  };

  const graph = new SdkGraphPort({ db: options.db, graph: options.graph });
  const ensureGraph = async (): Promise<SdkGraphReadiness> => {
    await currentSnapshot();
    await assertActiveGraph(options);
    const readiness = await graph.readiness();
    if (!readiness.supported) throw unsupportedGraphError(readiness);
    return readiness;
  };
  const readiness = await ensureGraph();

  const chats = await createPluginEngineChatStore(options.storage, { graph: options.graph, locks: options.locks });
  const audit = await createPluginEngineAuditStore(options.storage, { graph: options.graph, locks: options.locks });
  const instructions = createPluginEngineUserInstructionsStore(options.storage, options.locks);
  const rules = createPluginEngineRuleOverrideStore(options.storage, options.locks);
  const lock = createWebExclusiveLock(options.locks);
  const review = new ContentReview({
    ...options.review,
    // Check the same imported snapshot again immediately before a rendered
    // note result crosses the model boundary. A drift error is returned as a
    // tool failure, never as stale note text.
    words: async () => {
      await assertActiveGraph(options);
      return bannedWordsFromPluginPrivacySnapshot(await currentSnapshot());
    },
    audit: (entry) => audit.record(entry),
  });
  const systemPrompt = await instructions.systemPrompt(await rules.basePrompt(options.baseSystemPrompt), options.memoryPrompt ?? '');
  const appendHandles = options.appendWrite === undefined ? undefined : new PluginEngineAppendHandleStore();
  const appendTool =
    options.appendWrite === undefined
      ? undefined
      : pluginEngineReviewedAppendWriteTool({
          reader: graph,
          policy,
          ensureGraph: async () => {
            await ensureGraph();
          },
          writer: new PluginEngineSdkInsertWriter({
            editor: options.appendWrite.editor,
            ensureGraph: async () => {
              await ensureGraph();
            },
          }),
          audit,
          resolveParentRef: (reference, context) => appendHandles?.resolve(context.chatId, context.turnId, reference) ?? (() => {
            throw new Error('native append handles are unavailable');
          })(),
        });
  const updateTool =
    options.appendWrite?.updateEditor === undefined
      ? undefined
      : pluginEngineReviewedUpdateWriteTool({
          reader: graph,
          policy,
          ensureGraph: async () => {
            await ensureGraph();
          },
          editor: options.appendWrite.updateEditor,
          audit,
          resolveBlockRef: (reference, context) => appendHandles?.resolve(context.chatId, context.turnId, reference) ?? (() => {
            throw new Error('native append handles are unavailable');
          })(),
        });
  const pageTools =
    options.appendWrite?.pageEditor === undefined
      ? []
      : pluginEngineReviewedPageWriteTools({
          reader: graph,
          policy,
          ensureGraph: async () => {
            await ensureGraph();
          },
          editor: options.appendWrite.pageEditor,
          audit,
        });
  const blockStructureTools =
    options.appendWrite?.blockEditor === undefined || appendHandles === undefined
      ? []
      : pluginEngineReviewedBlockStructureWriteTools({
          reader: graph,
          policy,
          ensureGraph: async () => {
            await ensureGraph();
          },
          editor: options.appendWrite.blockEditor,
          audit,
          resolveBlockRef: (reference, context) => appendHandles.resolve(context.chatId, context.turnId, reference),
        });
  const metadataTool =
    options.appendWrite?.metadataEditor === undefined || appendHandles === undefined
      ? undefined
      : pluginEngineReviewedMetadataWriteTool({
          reader: graph,
          policy,
          ensureGraph: async () => {
            await ensureGraph();
          },
          editor: options.appendWrite.metadataEditor,
          audit,
          resolveBlockRef: (reference, context) => appendHandles.resolve(context.chatId, context.turnId, reference),
        });
  const runtime = createPluginEngineReadOnlyRuntime({
    reader: graph,
    policy,
    ensureGraph: async () => {
      await ensureGraph();
    },
    beforeTurn: async () => {
      await ensureGraph();
    },
    chats,
    lock,
    ollama: options.ollama,
    systemPrompt,
    review,
    audit,
    events: options.events,
    ...(appendHandles === undefined ? {} : { appendRef: (chatId, turnId, node) => appendHandles.bind(chatId, turnId, node) }),
    ...((appendTool === undefined && updateTool === undefined && pageTools.length === 0 && blockStructureTools.length === 0 && metadataTool === undefined) ? {} : { writeTools: [...[appendTool, updateTool].filter((tool): tool is NonNullable<typeof tool> => tool !== undefined), ...pageTools, ...blockStructureTools, ...(metadataTool ? [metadataTool] : [])], approvals: options.appendWrite?.approvals }),
    ...(options.identity === undefined ? {} : { identity: options.identity }),
    ...(options.emit === undefined ? {} : { emit: options.emit }),
    ...(options.reportUnexpected === undefined ? {} : { reportUnexpected: options.reportUnexpected }),
  });
  return { ...runtime, graph, readiness, chats, audit, privacy, instructions, rules };
}
