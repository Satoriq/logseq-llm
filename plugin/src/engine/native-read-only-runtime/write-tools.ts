import { pluginEngineReviewedAppendWriteTool } from '../reviewed-append-write/index.ts';
import type { PluginEngineAppendHandleStore } from '../reviewed-append-write/index.ts';
import { pluginEngineReviewedBlockStructureWriteTools } from '../reviewed-block-structure-write/index.ts';
import { pluginEngineReviewedMetadataWriteTool } from '../reviewed-metadata-write/index.ts';
import { pluginEngineReviewedPageWriteTools } from '../reviewed-page-write/index.ts';
import { pluginEngineReviewedUpdateWriteTool } from '../reviewed-update-write/index.ts';
import type { ReviewedWritePorts } from '../reviewed-write/index.ts';
import { PluginEngineSdkInsertWriter } from '../sdk-insert-writer/index.ts';
import type { ToolContext, ToolDef } from '../tool-runner/index.ts';
import type { PluginEngineNativeReadOnlyRuntimeOptions } from './types.ts';

export type NativeWriteEditors = NonNullable<PluginEngineNativeReadOnlyRuntimeOptions['appendWrite']>;

/** The reviewed write tools for the SDK editors the host supplied. */
export function nativeWriteTools(
  editors: NativeWriteEditors,
  ports: ReviewedWritePorts,
  handles: PluginEngineAppendHandleStore,
): ToolDef[] {
  const { editor, updateEditor, pageEditor, blockEditor, metadataEditor } = editors;
  const resolveBlockRef = (reference: string, context: ToolContext): string =>
    handles.resolve(context.chatId, context.turnId, reference);
  return [
    pluginEngineReviewedAppendWriteTool({
      ...ports,
      writer: new PluginEngineSdkInsertWriter({ editor, ensureGraph: ports.ensureGraph }),
      resolveParentRef: resolveBlockRef,
    }),
    ...(updateEditor ? [pluginEngineReviewedUpdateWriteTool({ ...ports, editor: updateEditor, resolveBlockRef })] : []),
    ...(pageEditor ? pluginEngineReviewedPageWriteTools({ ...ports, editor: pageEditor }) : []),
    ...(blockEditor
      ? pluginEngineReviewedBlockStructureWriteTools({ ...ports, editor: blockEditor, resolveBlockRef })
      : []),
    ...(metadataEditor
      ? [pluginEngineReviewedMetadataWriteTool({ ...ports, editor: metadataEditor, resolveBlockRef })]
      : []),
  ];
}
