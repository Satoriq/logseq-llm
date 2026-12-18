import type { Secrets } from '../../security/keychain-secrets/index.ts';
import type { ContextItem } from '../../chats/chat-store/index.ts';
import type { ToolRunner } from '../../tools/tool-runner/index.ts';
import type { ApiProtocolAdapter } from '../api-protocol-types.ts';
import type { ModelCatalog } from '../openrouter-catalog/index.ts';
import type { ModelInfo, TurnInfo } from '../provider-types.ts';

export type ApiPreset = {
  id: string;
  label: string;
  /** The Keychain entry. */
  key: string;
  /** Where to get a key. */
  keysPage: string;
  url: string;
  protocolAdapter: ApiProtocolAdapter;
  /** The first is the default. Config's apiModels can add more. */
  models: ModelInfo[];
  /** Optional live model list for a provider with a fixed, trusted catalog endpoint. */
  modelCatalog?: ModelCatalog;
  sendEffort?: boolean;
  extraBody?: Record<string, unknown>;
  namedResults?: boolean;
};

export type ApiProviderOptions = {
  catalogTimeout?: () => Promise<number | undefined>;
  preset: ApiPreset;
  secrets: Secrets;
  runner: ToolRunner;
  systemPrompt: (turnInfo: TurnInfo) => Promise<string>;
  renderContext: (items: ContextItem[], turnInfo: TurnInfo) => Promise<string>;
  /** Model ids from config's apiModels, for models newer than this list. */
  extraModels?: string[];
};
