import { hasMethods } from '../../../../core/src/shared/guards.ts';
import { MAX_GRAPH_NAME_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { LINE_BREAK_CHARACTER } from '../../../../core/src/shared/text-patterns.ts';
import type { PluginEngineNativeReadOnlyRuntimeOptions } from './types.ts';
import type { NativeWriteEditors } from './write-tools.ts';

export type CheckedRuntimeOptions = PluginEngineNativeReadOnlyRuntimeOptions & { graph: string };

function isGraphName(graph: unknown): boolean {
  return (
    typeof graph === 'string' &&
    graph.trim() !== '' &&
    graph.length <= MAX_GRAPH_NAME_CHARS &&
    !LINE_BREAK_CHARACTER.test(graph)
  );
}

function lacksMethods(editor: unknown, methods: readonly string[]): boolean {
  return editor !== undefined && !hasMethods(editor, methods);
}

function assertWriteEditors(editors: NativeWriteEditors): void {
  if (!hasMethods(editors.editor, ['insertBatchBlock']) || !editors.approvals) {
    throw new Error('plugin-engine native append write requires editor and approval ports');
  }

  if (lacksMethods(editors.pageEditor, ['createPage', 'deletePage', 'renamePage'])) {
    throw new Error('plugin-engine native page writes require SDK page editor operations');
  }

  if (lacksMethods(editors.blockEditor, ['removeBlock', 'moveBlock'])) {
    throw new Error('plugin-engine native block structure writes require SDK block editor operations');
  }

  if (
    lacksMethods(editors.metadataEditor, [
      'upsertBlockProperty',
      'removeBlockProperty',
      'addBlockTag',
      'removeBlockTag',
      'createTag',
    ])
  ) {
    throw new Error(
      'plugin-engine native tag and property writes require SDK property, tag and tag-creation operations',
    );
  }
}

export function assertRuntimeOptions(
  options: PluginEngineNativeReadOnlyRuntimeOptions,
): asserts options is CheckedRuntimeOptions {
  if (!hasMethods(options?.db, ['datascriptQuery'])) {
    throw new Error('plugin-engine native read-only runtime requires a Logseq DB port');
  }

  if (!hasMethods(options.storage, ['getItem', 'setItem'])) {
    throw new Error('plugin-engine native read-only runtime requires FileStorage');
  }

  if (!hasMethods(options, ['activeGraph'])) {
    throw new Error('plugin-engine native read-only runtime requires an active-graph guard');
  }

  if (typeof options.baseSystemPrompt !== 'string' || options.baseSystemPrompt.trim() === '') {
    throw new Error('plugin-engine native read-only runtime requires a non-empty built-in system prompt');
  }

  if (!isGraphName(options.graph)) {
    throw new Error('plugin-engine native read-only runtime requires the active Logseq graph name');
  }

  if (options.appendWrite !== undefined) assertWriteEditors(options.appendWrite);
}
