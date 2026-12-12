import type { AuditPort } from '../../../../core/src/contracts/audit.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import type { IdentityPort } from '../../../../core/src/contracts/runtime.ts';
import type { ExclusiveLock } from '../../../../core/src/contracts/storage-port.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { Policy } from '../privacy/index.ts';
import type { PluginEngineReadOnlyTools } from '../read-only/index.ts';
import type { PluginEngineAppendRefFactory } from '../read-only/index.ts';
import type { ToolApprovalPort, ToolEventSink, ToolRunner } from '../tool-runner/index.ts';
import type { ToolDef } from '../tool-runner/index.ts';
import type { ContentReview } from '../content-review/index.ts';
import type { PluginEngineToolLoop, PluginEngineToolRoundOllamaPort } from '../tool-loop/index.ts';
import type {
  PluginEngineChatPort,
  PluginEngineOllamaPort,
  PluginEngineTurnEvent,
  PluginEngineTurnRunner,
} from '../turn-runner/index.ts';

/** The full beta runtime must be able to erase its own journal, not just read/append it. */
export type PluginEngineRemovableChatPort = PluginEngineChatPort & {
  remove(id: string): Promise<void>;
};

/** A full beta runtime must erase content-free receipts before it erases a chat. */
export type PluginEngineForgetAuditPort = AuditPort & {
  forget(chatId: string): Promise<void>;
};

/**
 * Every graph, privacy, review, audit, storage, event and model capability is
 * explicit. This source-only composer does not read settings or create a host
 * adapter, so an app route must opt in deliberately later.
 */
export type PluginEngineReadOnlyRuntimeOptions = {
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  ensureGraph: () => Promise<void>;
  /** Optional host-backed preflight, run before a future local model sees the user turn. */
  beforeTurn?: () => Promise<void>;
  chats: PluginEngineRemovableChatPort;
  lock: ExclusiveLock;
  ollama: PluginEngineOllamaPort & PluginEngineToolRoundOllamaPort;
  systemPrompt: string;
  /** Required even for local use: reviewed note data never bypasses this boundary. */
  review: ContentReview;
  audit: PluginEngineForgetAuditPort;
  events: (chatId: string) => ToolEventSink;
  /** Omitted by the read-only composer; selected callers may inject reviewed writes. */
  writeTools?: readonly ToolDef[];
  approvals?: ToolApprovalPort;
  appendRef?: PluginEngineAppendRefFactory;
  identity?: IdentityPort;
  emit?: (event: PluginEngineTurnEvent) => void;
  reportUnexpected?: (error: unknown, toolName: string) => void;
};

/**
 * Concrete but still dormant read-only composition. Only a future selected
 * caller can invoke `turnRunner.run`; construction itself has no side effects.
 */
export type PluginEngineReadOnlyRuntime = {
  readTools: PluginEngineReadOnlyTools;
  toolDefinitions: readonly ToolDef[];
  toolRunner: ToolRunner;
  toolLoop: PluginEngineToolLoop;
  turnRunner: PluginEngineTurnRunner;
  /** Serialized, explicit cleanup for a future selected chat route. */
  removeChat(chatId: string): Promise<void>;
};
