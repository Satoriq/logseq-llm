import type { IdentityPort } from '../../../../core/src/contracts/runtime.ts';
import type { ContentReviewOptions } from '../content-review/index.ts';
import type { PluginEngineAuditStore } from '../audit-store/index.ts';
import type { EngineChatStore } from '../chat-store/index.ts';
import type { PluginEngineUserInstructionsStore } from '../instructions-store/index.ts';
import type { PluginEngineRuleOverrideStore } from '../rules-store/index.ts';
import type { PluginEngineOllamaPort, PluginEngineTurnEvent } from '../turn-runner/index.ts';
import type { PluginEngineToolRoundOllamaPort } from '../tool-loop/index.ts';
import type { PluginEngineReadOnlyRuntime } from '../read-only-runtime/index.ts';
import type { PluginPrivacySnapshotStore } from '../privacy-store/index.ts';
import type { SdkDatabase, SdkGraphPort, SdkGraphReadiness } from '../sdk-graph/index.ts';
import type { FileStorageLike, WebLocksNavigatorLike } from '../storage/index.ts';
import type { ToolEventSink } from '../tool-runner/index.ts';
import type { ToolApprovalPort } from '../tool-runner/index.ts';
import type { SdkInsertBatchEditor } from '../sdk-insert-writer/index.ts';
import type { SdkUpdateBlockEditor } from '../reviewed-update-write/index.ts';
import type { SdkPageEditor } from '../reviewed-page-write/index.ts';
import type { SdkBlockStructureEditor } from '../reviewed-block-structure-write/index.ts';
import type { SdkMetadataEditor } from '../reviewed-metadata-write/index.ts';

/**
 * Host UI hooks for the engine-owned content reviewer. The factory owns both
 * the banned-word source and the content-free audit sink, so a caller cannot
 * accidentally substitute a different policy or drop consent receipts.
 */
export type PluginEngineNativeContentReviewOptions = Omit<ContentReviewOptions, 'words' | 'audit'>;

/**
 * The host-owned capabilities needed to make the dormant read-only composer
 * concrete. Privacy stays an explicit precondition: this factory never copies
 * Bridge settings or invents a default policy.
 */
export type PluginEngineNativeReadOnlyRuntimeOptions = {
  db: SdkDatabase;
  /** The graph identity received from Logseq when this runtime is requested. */
  graph: string | null;
  /** Rechecked before construction and every future turn/tool operation. */
  activeGraph: () => Promise<string | null>;
  storage: FileStorageLike;
  locks?: WebLocksNavigatorLike;
  ollama: PluginEngineOllamaPort & PluginEngineToolRoundOllamaPort;
  baseSystemPrompt: string;
  memoryPrompt?: string;
  /** Optional UI hooks; matching text is denied by default when no card UI exists. */
  review?: PluginEngineNativeContentReviewOptions;
  /** Opt-in reviewed plain-block write route; omitted keeps the native runtime read-only. */
  appendWrite?: {
    editor: SdkInsertBatchEditor;
    approvals: ToolApprovalPort;
    updateEditor?: SdkUpdateBlockEditor;
    /** Optional reviewed SDK page lifecycle actions. */
    pageEditor?: SdkPageEditor;
    /** Optional reviewed SDK block deletion and move actions. */
    blockEditor?: SdkBlockStructureEditor;
    /** Optional reviewed tag and property changes on many blocks and pages (one card). */
    metadataEditor?: SdkMetadataEditor;
  };
  events: (chatId: string) => ToolEventSink;
  identity?: IdentityPort;
  emit?: (event: PluginEngineTurnEvent) => void;
  reportUnexpected?: (error: unknown, toolName: string) => void;
};

/** A concrete but still unselected native runtime and the state it owns. */
export type PluginEngineNativeReadOnlyRuntime = PluginEngineReadOnlyRuntime & {
  graph: SdkGraphPort;
  readiness: SdkGraphReadiness;
  chats: EngineChatStore;
  audit: PluginEngineAuditStore;
  privacy: PluginPrivacySnapshotStore;
  instructions: PluginEngineUserInstructionsStore;
  rules: PluginEngineRuleOverrideStore;
};
