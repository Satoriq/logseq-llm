import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { parseRule } from '../../policy/privacy-rules/index.ts';
import type { AutoApplyMode, BridgeConfig, DataPaths, ReadPropertiesMode } from './types.ts';

export type { AutoApplyMode, BridgeConfig, DataPaths, PolicyConfig, ReadPropertiesMode } from './types.ts';

export const BRIDGE_NAME = 'logseq-ai-bridge';
export const BRIDGE_VERSION = '0.28.104';

/** The API providers (providers/api-provider.ts). Here so a typo in apiModels stops the bridge. */
export const API_PROVIDER_IDS = ['anthropic', 'openai', 'gemini', 'xai', 'deepseek', 'mistral', 'openrouter'];
export const DEFAULT_PORT = 47615;
export const MIN_NODE_MAJOR = 26;

const READ_PROPERTY_MODES: readonly ReadPropertiesMode[] = ['names', 'values', 'off'];
const AUTO_MODES: readonly AutoApplyMode[] = ['none', 'additions', 'own', 'all'];

export function defaultDataDir(): string {
  const fromEnv = process.env.LOGSEQ_AI_DATA_DIR;
  if (fromEnv && fromEnv.trim() !== '') return fromEnv;
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'logseq-ai');
  }
  return join(homedir(), '.local', 'share', 'logseq-ai');
}

export function dataPaths(root: string): DataPaths {
  const secrets = join(root, 'secrets');
  return {
    root,
    config: join(root, 'config.json'),
    secrets,
    tokens: join(secrets, 'tokens.json'),
    mcpClients: join(secrets, 'mcp-clients.json'),
    chats: join(root, 'chats'),
    audit: join(root, 'audit.jsonl'),
    traces: join(root, 'traces.jsonl'),
    logs: join(root, 'logs'),
    run: join(root, 'run'),
    claudeCwd: join(root, 'claude-cwd'),
    codexCwd: join(root, 'codex-cwd'),
    doctor: join(root, 'doctor'),
    instructions: join(root, 'instructions.md'),
    rules: join(root, 'rules.md'),
    privacy: join(root, 'privacy.json'),
    settings: join(root, 'settings.json'),
    jobs: join(root, 'jobs.json'),
  };
}

export function defaultConfig(): BridgeConfig {
  const home = homedir();
  return {
    port: DEFAULT_PORT,
    // Unpacked plugins load from lsp://logseq.com/external/... (same origin as the app).
    // Confirm in DevTools during step 2 and change here if it differs.
    allowedOrigins: ['lsp://logseq.com'],
    logseqBin: join(home, '.local', 'bin', 'logseq'),
    claudeBin: join(home, '.local', 'bin', 'claude'),
    codexBin: 'codex',
    graph: null,
    writeGraphs: [],
    autoApply: {},
    aiTag: 'ai',
    memoryPage: 'AI Memory',
    readProperties: 'names',
    cliTimeoutMs: 15000,
    cliConcurrency: 2,
    claudeRestricted: true,
    webSearch: true,
    ollamaUrl: 'http://127.0.0.1:11434',
    ollamaContext: 32768,
    apiModels: {},
    policy: { deny: [], allow: [] },
  };
}

/** Creates the data directory tree with owner-only permissions. */
export async function ensureDataDirs(paths: DataPaths): Promise<void> {
  for (const dir of [paths.root, paths.secrets, paths.chats, paths.logs, paths.run, paths.claudeCwd, paths.codexCwd, paths.doctor]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
  }
}

function expandHome(path: string): string {
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return join(homedir(), path.slice(2));
  return path;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/**
 * Validates a parsed config.json and merges it over the defaults.
 * Unknown keys are rejected so typos don't silently weaken a setting.
 */
export function mergeConfig(base: BridgeConfig, raw: unknown): BridgeConfig {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('config.json must contain a JSON object');
  }
  const input = raw as Record<string, unknown>;
  const known = new Set(Object.keys(base));
  for (const key of Object.keys(input)) {
    if (!known.has(key)) throw new Error(`config.json: unknown key "${key}"`);
  }
  const mergedConfig: BridgeConfig = { ...base, policy: { ...base.policy } };

  if (input.port !== undefined) {
    const port = input.port;
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new Error('config.json: "port" must be an integer between 1024 and 65535');
    }
    mergedConfig.port = port;
  }
  if (input.allowedOrigins !== undefined) {
    if (!isStringArray(input.allowedOrigins)) throw new Error('config.json: "allowedOrigins" must be an array of strings');
    for (const origin of input.allowedOrigins) {
      if (origin === 'null' || origin === '*' || origin.trim() === '') throw new Error(`config.json: origin "${origin}" is not allowed`);
    }
    mergedConfig.allowedOrigins = [...input.allowedOrigins];
  }
  for (const key of ['logseqBin', 'claudeBin', 'codexBin'] as const) {
    const configuredPath = input[key];
    if (configuredPath === undefined) continue;
    if (typeof configuredPath !== 'string') throw new Error(`config.json: "${key}" must be a string`);
    const absolutePath = expandHome(configuredPath);
    // `codex` is allowed so a normal CLI install (or the ChatGPT/VS Code bundled CLI) can be
    // found through the launch agent's inherited PATH. Other bare names stay disallowed.
    if (!isAbsolute(absolutePath) && !(key === 'codexBin' && absolutePath === 'codex')) throw new Error(`config.json: "${key}" must be an absolute path${key === 'codexBin' ? ' or exactly "codex"' : ''}`);
    mergedConfig[key] = absolutePath;
  }
  if (input.graph !== undefined) {
    if (input.graph !== null && (typeof input.graph !== 'string' || input.graph.trim() === '')) {
      throw new Error('config.json: "graph" must be a non-empty string or null');
    }
    mergedConfig.graph = input.graph as string | null;
  }
  if (input.writeGraphs !== undefined) {
    if (!isStringArray(input.writeGraphs)) throw new Error('config.json: "writeGraphs" must be an array of strings');
    mergedConfig.writeGraphs = [...input.writeGraphs];
  }
  if (input.aiTag !== undefined) {
    const aiTag = input.aiTag;
    if (typeof aiTag !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_\-/]{0,59}$/.test(aiTag)) throw new Error('config.json: "aiTag" must be a tag name like "ai" (letters, digits, - _ /)');
    mergedConfig.aiTag = aiTag;
  }
  if (input.memoryPage !== undefined) {
    const memoryPage = input.memoryPage;
    if (memoryPage !== null && (typeof memoryPage !== 'string' || !/^[^\n\r[\]#]{1,120}$/.test(memoryPage) || memoryPage.trim() !== memoryPage)) {
      throw new Error('config.json: "memoryPage" must be a page title like "AI Memory", or null to turn memory off');
    }
    mergedConfig.memoryPage = memoryPage as string | null;
  }
  if (input.readProperties !== undefined) {
    if (!READ_PROPERTY_MODES.includes(input.readProperties as ReadPropertiesMode)) throw new Error('config.json: "readProperties" must be "names", "values" or "off"');
    mergedConfig.readProperties = input.readProperties as ReadPropertiesMode;
  }
  if (input.autoApply !== undefined) {
    const autoApplyByGraph = input.autoApply;
    if (autoApplyByGraph === null || typeof autoApplyByGraph !== 'object' || Array.isArray(autoApplyByGraph)) throw new Error('config.json: "autoApply" must be an object like {"AI Sandbox": "additions"}');
    const validatedAutoApply: Record<string, AutoApplyMode> = {};
    for (const [graph, mode] of Object.entries(autoApplyByGraph as Record<string, unknown>)) {
      if (!AUTO_MODES.includes(mode as AutoApplyMode)) throw new Error(`config.json: autoApply["${graph}"] must be "none", "additions", "own" or "all"`);
      validatedAutoApply[graph] = mode as AutoApplyMode;
    }
    mergedConfig.autoApply = validatedAutoApply;
  }
  for (const key of ['cliTimeoutMs', 'cliConcurrency'] as const) {
    const configuredValue = input[key];
    if (configuredValue === undefined) continue;
    if (typeof configuredValue !== 'number' || !Number.isInteger(configuredValue) || configuredValue < 1) {
      throw new Error(`config.json: "${key}" must be a positive integer`);
    }
    mergedConfig[key] = configuredValue;
  }
  if (input.webSearch !== undefined) {
    if (typeof input.webSearch !== 'boolean') throw new Error('config.json: "webSearch" must be true or false');
    mergedConfig.webSearch = input.webSearch;
  }
  if (input.ollamaUrl !== undefined) {
    if (typeof input.ollamaUrl !== 'string' || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(input.ollamaUrl)) {
      throw new Error('config.json: "ollamaUrl" must look like http://127.0.0.1:11434 (this Mac only)');
    }
    mergedConfig.ollamaUrl = input.ollamaUrl;
  }
  if (input.ollamaContext !== undefined) {
    const contextSize = input.ollamaContext;
    if (typeof contextSize !== 'number' || !Number.isInteger(contextSize) || contextSize < 8192 || contextSize > 262144) {
      throw new Error('config.json: "ollamaContext" must be a whole number from 8192 to 262144');
    }
    mergedConfig.ollamaContext = contextSize;
  }
  if (input.apiModels !== undefined) {
    const apiModels = input.apiModels;
    if (apiModels === null || typeof apiModels !== 'object' || Array.isArray(apiModels)) throw new Error('config.json: "apiModels" must map a provider to a list of model ids');
    for (const [provider, ids] of Object.entries(apiModels as Record<string, unknown>)) {
      if (!API_PROVIDER_IDS.includes(provider)) throw new Error(`config.json: unknown provider "${provider}" in "apiModels"`);
      if (!isStringArray(ids) || !ids.every((id) => /^[\w.:/-]{1,100}$/.test(id))) throw new Error(`config.json: "apiModels.${provider}" must be a list of model ids`);
    }
    mergedConfig.apiModels = apiModels as Record<string, string[]>;
  }
  if (input.claudeRestricted !== undefined) {
    if (typeof input.claudeRestricted !== 'boolean') throw new Error('config.json: "claudeRestricted" must be true or false');
    mergedConfig.claudeRestricted = input.claudeRestricted;
  }
  if (input.policy !== undefined) {
    const policy = input.policy;
    if (policy === null || typeof policy !== 'object' || Array.isArray(policy)) throw new Error('config.json: "policy" must be an object');
    const policyFields = policy as Record<string, unknown>;
    for (const policyKey of Object.keys(policyFields)) {
      if (policyKey !== 'deny' && policyKey !== 'allow') throw new Error(`config.json: unknown policy key "${policyKey}"`);
    }
    for (const key of ['deny', 'allow'] as const) {
      const policyRules = policyFields[key];
      if (policyRules === undefined) continue;
      if (!isStringArray(policyRules)) throw new Error(`config.json: "policy.${key}" must be an array of strings`);
      for (const rule of policyRules) {
        try {
          parseRule(rule);
        } catch (error) {
          // A broken rule must stop the bridge, not be skipped: skipping a deny rule would leak.
          throw new Error(`config.json: policy.${key}: ${(error as Error).message}`);
        }
      }
      mergedConfig.policy[key] = [...policyRules];
    }
  }
  return mergedConfig;
}

/** Loads config.json, creating it with defaults (mode 0600) on first run. */
export async function loadConfig(paths: DataPaths): Promise<BridgeConfig> {
  const base = defaultConfig();
  let text: string;
  try {
    text = await readFile(paths.config, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    await writeFileAtomic(paths.config, JSON.stringify(base, null, 2) + '\n');
    return base;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`config.json is not valid JSON (${paths.config})`);
  }
  return mergeConfig(base, raw);
}

/** Writes a file via a temp file + rename, owner read/write only. */
export async function writeFileAtomic(path: string, content: string): Promise<void> {
  // Date.now() alone collides when two panel requests arrive in the same millisecond.
  // A collision lets one rename the other's temp file, turning a harmless pair of saves into 500s.
  const temporaryPath = `${path}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, content, { mode: 0o600 });
  await rename(temporaryPath, path);
}
