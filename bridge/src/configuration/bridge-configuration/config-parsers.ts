import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { isRecord, isStringArray } from '../../../../core/src/shared/guards.ts';
import { parseRule } from '../../policy/privacy-rules/index.ts';
import type { AutoApplyMode, BridgeConfig, PolicyConfig, ReadPropertiesMode } from './types.ts';

/** One validator per `config.json` key. Each returns the checked value or throws what to fix. */

const AI_TAG_NAME = /^[A-Za-z0-9][A-Za-z0-9_\-/]{0,59}$/;
const MEMORY_PAGE_TITLE = /^[^\n\r[\]#]{1,120}$/;
const LOCAL_OLLAMA_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;
const MODEL_ID = /^[\w.:/-]{1,100}$/;

export const MIN_PORT = 1_024;
export const MAX_PORT = 65_535;
const MIN_OLLAMA_CONTEXT_TOKENS = 8_192;
const MAX_OLLAMA_CONTEXT_TOKENS = 262_144;

const READ_PROPERTY_MODES: readonly ReadPropertiesMode[] = ['names', 'values', 'off'];
const AUTO_MODES: readonly AutoApplyMode[] = ['none', 'additions', 'own', 'all'];
const FORBIDDEN_ORIGINS: readonly string[] = ['null', '*'];
const POLICY_KEYS = { deny: true, allow: true } satisfies Record<keyof PolicyConfig, true>;

/** The API providers (providers/api-provider.ts). Here so a typo in apiModels stops the bridge. */
export const API_PROVIDER_IDS = ['anthropic', 'openai', 'gemini', 'xai', 'deepseek', 'mistral', 'openrouter'];

type ConfigParsers = {
  [Key in keyof BridgeConfig]: (value: unknown, base: BridgeConfig) => BridgeConfig[Key];
};

function configError(message: string, cause?: unknown): Error {
  return new Error(`config.json: ${message}`, cause === undefined ? undefined : { cause });
}

function isWholeNumberBetween(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= minimum && value <= maximum;
}

function parsePort(value: unknown): number {
  if (!isWholeNumberBetween(value, MIN_PORT, MAX_PORT)) {
    throw configError('"port" must be an integer between 1024 and 65535');
  }

  return value;
}

function parseAllowedOrigins(value: unknown): string[] {
  if (!isStringArray(value)) throw configError('"allowedOrigins" must be an array of strings');

  const forbidden = value.find((origin) => FORBIDDEN_ORIGINS.includes(origin) || origin.trim() === '');
  if (forbidden !== undefined) throw configError(`origin "${forbidden}" is not allowed`);

  return [...value];
}

function expandHome(path: string): string {
  if (path === '~') return homedir();
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2));

  return path;
}

function parseBin(key: string, value: unknown, allowedName?: string): string {
  if (typeof value !== 'string') throw configError(`"${key}" must be a string`);

  const path = expandHome(value);

  if (!isAbsolute(path) && path !== allowedName) {
    throw configError(`"${key}" must be an absolute path${allowedName ? ` or exactly "${allowedName}"` : ''}`);
  }

  return path;
}

function parseGraph(value: unknown): string | null {
  if (value === null || (typeof value === 'string' && value.trim() !== '')) return value;

  throw configError('"graph" must be a non-empty string or null');
}

function parseWriteGraphs(value: unknown): string[] {
  if (!isStringArray(value)) throw configError('"writeGraphs" must be an array of strings');

  return [...value];
}

function parseAiTag(value: unknown): string {
  if (typeof value !== 'string' || !AI_TAG_NAME.test(value)) {
    throw configError('"aiTag" must be a tag name like "ai" (letters, digits, - _ /)');
  }

  return value;
}

function parseMemoryPage(value: unknown): string | null {
  if (value === null) return null;

  if (typeof value !== 'string' || !MEMORY_PAGE_TITLE.test(value) || value.trim() !== value) {
    throw configError('"memoryPage" must be a page title like "AI Memory", or null to turn memory off');
  }

  return value;
}

function parseReadProperties(value: unknown): ReadPropertiesMode {
  if (!READ_PROPERTY_MODES.includes(value as ReadPropertiesMode)) {
    throw configError('"readProperties" must be "names", "values" or "off"');
  }

  return value as ReadPropertiesMode;
}

function parseAutoApply(value: unknown): Record<string, AutoApplyMode> {
  if (!isRecord(value)) throw configError('"autoApply" must be an object like {"AI Sandbox": "additions"}');

  for (const [graph, mode] of Object.entries(value)) {
    if (!AUTO_MODES.includes(mode as AutoApplyMode)) {
      throw configError(`autoApply["${graph}"] must be "none", "additions", "own" or "all"`);
    }
  }

  return { ...value } as Record<string, AutoApplyMode>;
}

function parsePositiveInteger(key: string, value: unknown): number {
  if (!isWholeNumberBetween(value, 1, Infinity)) throw configError(`"${key}" must be a positive integer`);

  return value;
}

function parseBoolean(key: string, value: unknown): boolean {
  if (typeof value !== 'boolean') throw configError(`"${key}" must be true or false`);

  return value;
}

function parseOllamaUrl(value: unknown): string {
  if (typeof value !== 'string' || !LOCAL_OLLAMA_URL.test(value)) {
    throw configError('"ollamaUrl" must look like http://127.0.0.1:11434 (this Mac only)');
  }

  return value;
}

function parseOllamaContext(value: unknown): number {
  if (!isWholeNumberBetween(value, MIN_OLLAMA_CONTEXT_TOKENS, MAX_OLLAMA_CONTEXT_TOKENS)) {
    throw configError('"ollamaContext" must be a whole number from 8192 to 262144');
  }

  return value;
}

function parseApiModels(value: unknown): Record<string, string[]> {
  if (!isRecord(value)) throw configError('"apiModels" must map a provider to a list of model ids');

  for (const [provider, ids] of Object.entries(value)) {
    if (!API_PROVIDER_IDS.includes(provider)) throw configError(`unknown provider "${provider}" in "apiModels"`);

    if (!isStringArray(ids) || !ids.every((id) => MODEL_ID.test(id))) {
      throw configError(`"apiModels.${provider}" must be a list of model ids`);
    }
  }

  return value as Record<string, string[]>;
}

const PARSERS: ConfigParsers = {
  port: parsePort,
  policy: (value, base) => ({ ...base.policy, ...parsePolicy(value) }),
  allowedOrigins: parseAllowedOrigins,
  logseqBin: (value) => parseBin('logseqBin', value),
  claudeBin: (value) => parseBin('claudeBin', value),
  // `codex` is allowed so a normal CLI install (or the ChatGPT/VS Code bundled CLI) can be
  // found through the launch agent's inherited PATH. Other bare names stay disallowed.
  codexBin: (value) => parseBin('codexBin', value, 'codex'),
  graph: parseGraph,
  writeGraphs: parseWriteGraphs,
  aiTag: parseAiTag,
  memoryPage: parseMemoryPage,
  readProperties: parseReadProperties,
  autoApply: parseAutoApply,
  cliTimeoutMs: (value) => parsePositiveInteger('cliTimeoutMs', value),
  cliConcurrency: (value) => parsePositiveInteger('cliConcurrency', value),
  webSearch: (value) => parseBoolean('webSearch', value),
  ollamaUrl: parseOllamaUrl,
  ollamaContext: parseOllamaContext,
  apiModels: parseApiModels,
  claudeRestricted: (value) => parseBoolean('claudeRestricted', value),
};

function parsePolicyRules(key: keyof PolicyConfig, value: unknown): string[] {
  if (!isStringArray(value)) throw configError(`"policy.${key}" must be an array of strings`);

  for (const rule of value) {
    try {
      parseRule(rule);
    } catch (error) {
      // A broken rule must stop the bridge, not be skipped: skipping a deny rule would leak.
      throw configError(`policy.${key}: ${(error as Error).message}`, error);
    }
  }

  return [...value];
}

function parsePolicy(value: unknown): Partial<PolicyConfig> {
  if (!isRecord(value)) throw configError('"policy" must be an object');

  const unknownKey = Object.keys(value).find((key) => !Object.hasOwn(POLICY_KEYS, key));
  if (unknownKey !== undefined) throw configError(`unknown policy key "${unknownKey}"`);

  return Object.fromEntries(
    (Object.keys(POLICY_KEYS) as (keyof PolicyConfig)[])
      .filter((key) => value[key] !== undefined)
      .map((key) => [key, parsePolicyRules(key, value[key])]),
  );
}

/**
 * Validates a parsed config.json and merges it over the defaults.
 * Unknown keys are rejected so typos don't silently weaken a setting.
 */
export function mergeConfig(base: BridgeConfig, raw: unknown): BridgeConfig {
  if (!isRecord(raw)) throw new Error('config.json must contain a JSON object');

  const unknownKey = Object.keys(raw).find((key) => !Object.hasOwn(PARSERS, key));
  if (unknownKey !== undefined) throw configError(`unknown key "${unknownKey}"`);

  const parsedSettings = Object.entries(PARSERS)
    .filter(([key]) => raw[key] !== undefined)
    .map(([key, parse]) => [key, parse(raw[key], base)] as const);

  return { ...base, ...Object.fromEntries(parsedSettings) };
}
