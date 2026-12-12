import type { Locality } from '../privacy/index.ts';
import type {
  PluginOllamaEffort,
  PluginOllamaMessage,
  PluginOllamaToolRoundCompletion,
  PluginOllamaToolRoundRequest,
} from '../ollama/types.ts';
import type { ToolCaller, ToolDef, ToolResult, ToolTurnMode } from '../tool-runner/index.ts';

/** The narrow buffered local-model port used by a future tool-enabled turn. */
export type PluginEngineToolRoundOllamaPort = {
  completeToolRound(request: PluginOllamaToolRoundRequest): Promise<PluginOllamaToolRoundCompletion>;
};

/** The only reviewed-runner behavior a future local tool loop needs. */
export type PluginEngineToolRunnerPort = {
  toolsFor(locality: Locality, mode?: ToolTurnMode): Promise<ToolDef[]>;
  call(name: string, raw: unknown, caller: ToolCaller): Promise<ToolResult>;
};

export type PluginEngineToolLoopInput = {
  chatId: string;
  turnId: string;
  locality: Locality;
  model: string;
  messages: readonly PluginOllamaMessage[];
  contextTokens: number;
  effort?: PluginOllamaEffort;
  mode?: ToolTurnMode;
  signal: AbortSignal;
};

export type PluginEngineToolLoopResult = {
  /** Combined buffered text from every completed model round. */
  completion: PluginOllamaToolRoundCompletion;
  /** Number of model calls made in this explicit future loop. */
  rounds: number;
  /** Number of reviewed tool calls run during this explicit future loop. */
  calls: number;
};

/** Lets the dormant text-turn coordinator use the loop without constructing it. */
export type PluginEngineToolLoopPort = {
  run(input: PluginEngineToolLoopInput): Promise<PluginEngineToolLoopResult>;
};

/**
 * Construction is inert. A caller must deliberately supply a local model port
 * and a runner that already owns privacy, review, audit and activity controls.
 */
export type PluginEngineToolLoopOptions = {
  ollama: PluginEngineToolRoundOllamaPort;
  tools: PluginEngineToolRunnerPort;
  /** Selected runtimes may opt into reviewed write definitions. */
  allowWrites?: boolean;
  /** Optional host-backed preflight before this public loop can expose data to a model. */
  beforeRun?: () => Promise<void>;
  maxRounds?: number;
  maxCalls?: number;
};
