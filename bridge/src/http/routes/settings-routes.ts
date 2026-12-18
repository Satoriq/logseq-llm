import { secretStoreFailure } from '../../security/keychain-secrets/index.ts';
import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';
import { SettingsError } from '../../configuration/bridge-settings/index.ts';
import type { Settings } from '../../configuration/bridge-settings/index.ts';
import { InstructionsError, MAX_INSTRUCTION_CHARS, MAX_RULES_CHARS } from '../../prompts/custom-instructions.ts';
import type { Instructions } from '../../prompts/custom-instructions.ts';
import type { ApiKeys, ServerDeps } from '../bridge-http-server/types.ts';
import { optionalString, readJsonBody } from '../request-body.ts';
import { badRequest, HttpError, notFound } from '../http-error.ts';
import { recordSettingChange } from './route-context.ts';
import type { RouteContext, Routes } from './route-context.ts';
import { applySettingUpdate } from './setting-updates.ts';

const MAX_KEY_PROVIDER_ID_CHARS = 40;

/** What the user chooses in the panel: settings, API keys and their own instructions. */
export const SETTINGS_ROUTES: Routes = {
  'GET settings': async (context) => {
    const settings = await settingsForOpenGraph(context.dependencies);
    context.reply(await describeSettings(context.dependencies, settings));
  },
  'POST settings': updateSettings,
  'GET keys': async (context) => {
    context.reply({ keys: await requireApiKeys(context).list() });
  },
  'POST keys': changeApiKey,
  'GET instructions': async (context) => {
    context.reply(await describeInstructions(context.dependencies, requireInstructions(context)));
  },
  'POST instructions': updateInstructions,
};

/** What's shown and saved here is per graph. With nothing open, it stays on the last one. */
async function settingsForOpenGraph({ settings, followGraph }: ServerDeps): Promise<Settings> {
  if (!settings) throw notFound();

  await followGraph?.().catch(() => undefined);
  return settings;
}

async function updateSettings({ request, dependencies, reply }: RouteContext): Promise<void> {
  const settings = await settingsForOpenGraph(dependencies);
  const body = await readJsonBody(request);

  try {
    const { tool, outcome } = await applySettingUpdate(body, { settings, dependencies });
    recordSettingChange(dependencies, tool, outcome);
  } catch (error) {
    throw error instanceof SettingsError ? badRequest(error.message) : error;
  }

  reply(await describeSettings(dependencies, settings));
}

async function describeSettings(dependencies: ServerDeps, settings: Settings) {
  const { consult, worker, codex, privacy } = dependencies;
  return {
    consult: modelChoice(await consult?.target()),
    worker: modelChoice(await worker?.target()),
    graph: settings.graph,
    writable: dependencies.writable === true,
    autoApprove: await settings.autoApprove(),
    advancedGraphTools: await settings.advancedGraphTools(),
    bannedWords: await settings.bannedWords(),
    workerAuto: await settings.workerAuto(),
    aiTagEnabled: await settings.aiTagEnabled(),
    workerWeb: await settings.workerWeb(),
    workLimits: await settings.workLimits(),
    apiTimeoutMinutes: await settings.apiTimeoutMinutes(),
    sandbox: await settings.sandbox(),
    memoryWords: await settings.memoryWords(),
    memoryAuto: await settings.memoryAuto(),
    ...(codex ? { codex: await codex.status() } : {}),
    ...(privacy ? { privacy: privacy.state() } : {}),
  };
}

function modelChoice(target: { provider: { id: string }; model: string } | null | undefined) {
  return target ? { provider: target.provider.id, model: target.model } : null;
}

function requireApiKeys({ dependencies }: RouteContext): ApiKeys {
  if (!dependencies.apiKeys) throw notFound();

  return dependencies.apiKeys;
}

/** The response says which keys are set, never a key. */
async function changeApiKey(context: RouteContext): Promise<void> {
  const apiKeys = requireApiKeys(context);
  const body = await readJsonBody(context.request);
  const providerId = optionalString(body, 'provider', MAX_KEY_PROVIDER_ID_CHARS);
  if (!providerId) throw badRequest('"provider" is required');

  const isRemoval = body.remove === true;
  const key = typeof body.key === 'string' ? body.key.trim() : '';
  const outcome = isRemoval ? await apiKeys.remove(providerId) : await apiKeys.save(providerId, key);
  if (outcome === 'unknown') throw badRequest(`unknown provider "${providerId}"`);

  // Never echo the key back, even in an error.
  if (outcome === 'invalid') {
    throw badRequest("That doesn't look like an API key: paste it as one line, without spaces.");
  }

  if (outcome === 'failed') {
    throw new HttpError(HTTP_STATUS.badGateway, secretStoreFailure(isRemoval ? 'remove' : 'save'));
  }

  recordSettingChange(context.dependencies, 'apiKey', `${outcome} ${providerId}`);
  context.reply({ keys: await apiKeys.list() });
}

function requireInstructions({ dependencies }: RouteContext): Instructions {
  if (!dependencies.instructions) throw notFound();

  return dependencies.instructions;
}

async function updateInstructions(context: RouteContext): Promise<void> {
  const instructions = requireInstructions(context);
  const body = await readJsonBody(context.request);

  try {
    await saveInstructions(context.dependencies, instructions, body);
  } catch (error) {
    throw error instanceof InstructionsError ? badRequest(error.message) : error;
  }

  context.reply(await describeInstructions(context.dependencies, instructions));
}

/** Audits the length only: the audit log never holds text. */
async function saveInstructions(
  dependencies: ServerDeps,
  instructions: Instructions,
  body: Record<string, unknown>,
): Promise<void> {
  if (body.rules === undefined) {
    const saved = await instructions.set(body.text);
    recordSettingChange(dependencies, 'instructions', `saved ${saved.text.length} chars`);
    return;
  }

  const saved = await instructions.setRules(body.rules);
  recordSettingChange(dependencies, 'rules', saved.edited ? `saved ${saved.text.length} chars` : 'default');
}

async function describeInstructions({ memoryPage }: ServerDeps, instructions: Instructions) {
  const { text, updatedAt } = await instructions.get();
  const rules = await instructions.rules();
  return {
    text,
    updatedAt,
    maxChars: MAX_INSTRUCTION_CHARS,
    builtIn: instructions.builtIn,
    rules: rules.text,
    rulesEdited: rules.edited,
    maxRules: MAX_RULES_CHARS,
    memoryPage: memoryPage ?? null,
  };
}
