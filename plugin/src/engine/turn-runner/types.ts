import type { IdentityPort } from '../../../../core/src/contracts/runtime.ts';
import type { ExclusiveLock } from '../../../../core/src/contracts/storage-port.ts';
import type { ProviderEvent } from '../../../../core/src/contracts/provider.ts';
import type { AuditPort } from '../../../../core/src/contracts/audit.ts';
import type { EngineChat, EngineChatMessage, EngineChatRole } from '../chat-store/types.ts';
import type {
  PluginOllamaChatRequest,
  PluginOllamaCompletion,
  PluginOllamaEffort,
  PluginOllamaUsage,
} from '../ollama/types.ts';
import type { PluginEngineToolLoopPort } from '../tool-loop/types.ts';

/** The small durable-chat surface needed for one local plugin-engine turn. */
export type PluginEngineChatPort = {
  read(id: string): Promise<EngineChat | null>;
  append(id: string, role: EngineChatRole, text: string, instructions?: string): Promise<EngineChatMessage>;
};

/** The local-only buffered transport surface needed for one plugin-engine turn. */
export type PluginEngineOllamaPort = {
  complete(request: PluginOllamaChatRequest): Promise<PluginOllamaCompletion>;
};

export type PluginEngineTurnEvent = ProviderEvent<PluginOllamaUsage>;

export type PluginEngineTurnInput = {
  instructions?: string;
  chatId: string;
  /**
   * An optional UI-owned correlation id. A selected host route supplies this
   * before it starts the turn so model and tool activity share one stable
   * identifier; dormant callers can continue to use the runtime identity.
   */
  turnId?: string;
  text: string;
  model: string;
  contextTokens: number;
  effort?: PluginOllamaEffort;
  /** Every transport call stays abortable; callers must own the controller. */
  signal: AbortSignal;
};

export type PluginEngineTurnResult = {
  assistant: EngineChatMessage;
  completion: PluginOllamaCompletion;
};

/**
 * All effects are supplied as narrow ports. Construction performs no graph,
 * storage, model, network or host action; only `run` can use these ports.
 */
export type PluginEngineTurnRunnerOptions = {
  chats: PluginEngineChatPort;
  ollama: PluginEngineOllamaPort;
  lock: ExclusiveLock;
  systemPrompt: string;
  /** Optional dormant composition path for a reviewed, bounded local tool loop. */
  toolLoop?: PluginEngineToolLoopPort;
  /** A full host-backed runtime can revalidate its graph/privacy binding before any journal or model effect. */
  beforeRun?: () => Promise<void>;
  /** Optional content-free receipt sink; the full read-only runtime always supplies it. */
  audit?: AuditPort;
  identity?: IdentityPort;
  emit?: (event: PluginEngineTurnEvent) => void;
};
