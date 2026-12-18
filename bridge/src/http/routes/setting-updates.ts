import type { AutoApprove, Settings } from '../../configuration/bridge-settings/index.ts';
import type { PrivacyRules } from '../../policy/privacy-levels/index.ts';
import type { ServerDeps } from '../bridge-http-server/types.ts';
import { badRequest } from '../http-error.ts';

/** What the audit log keeps of a saved setting. */
export type SettingChange = { tool: string; outcome: string };

type UpdateContext = { settings: Settings; dependencies: ServerDeps };

/** Saves one setting, or returns undefined when this Bridge process does not have that part. */
type SettingUpdate = (value: unknown, context: UpdateContext) => Promise<SettingChange> | undefined;

type PrivacyState = Awaited<ReturnType<PrivacyRules['set']>>;

/** The settings a request may change, by their key in the body. A request changes the first one it has. */
const SETTING_UPDATES: Readonly<Record<string, SettingUpdate>> = {
  advancedGraphTools: (value, { settings }) =>
    change('advancedGraphTools', settings.setAdvancedGraphTools(value), ({ enabled, localOnly }) =>
      enabled ? `on${localOnly ? ', local models only' : ''}` : 'off',
    ),
  bannedWords: (value, { settings }) =>
    change('bannedWords', settings.setBannedWords(value), (words) => `${words.length} banned word(s)`),
  workerAuto: (value, { settings }) => change('workerAuto', settings.setWorkerAuto(value), describeAutoApprove),
  workLimits: (value, { settings }) => change('workLimits', settings.setWorkLimits(value), () => 'updated'),
  apiTimeoutMinutes: (value, { settings }) =>
    change('apiTimeoutMinutes', settings.setApiTimeoutMinutes(value), (minutes) => `${minutes} minutes`),
  aiTagEnabled: (value, { settings }) => change('aiTagEnabled', settings.setAiTagEnabled(value), describeSwitch),
  workerWeb: (value, { settings }) => change('workerWeb', settings.setWorkerWeb(value), describeSwitch),
  memoryWords: (value, { settings }) =>
    change('memoryWords', settings.setMemoryWords(value), (words) => `${words} words`),
  memoryAuto: (value, { settings }) => change('memoryAuto', settings.setMemoryAuto(value), describeSwitch),
  claudeSource: (value, { settings }) => change('claudeSource', settings.setClaudeSource(value), (source) => source),
  codexSource: (value, { settings }) => change('codexSource', settings.setCodexSource(value), (source) => source),
  worker: (value, { dependencies: { worker } }) => worker && change('worker', worker.set(value), describeModel),
  writeGraphs: (value, { dependencies: { privacy } }) =>
    privacy && change('writeGraphs', privacy.setWriteGraphs(value), (graphs) => `${graphs.length} graphs`),
  sandbox: (value, { settings }) =>
    change('sandbox', settings.setSandbox(value), ({ enabled }) => describeSwitch(enabled)),
  privacySync: (value, { settings, dependencies: { privacy } }) => privacy && syncPrivacy(value, settings, privacy),
  privacy: (value, { dependencies: { privacy } }) => privacy && change('privacy', privacy.set(value), describePrivacy),
  consult: (value, { dependencies: { consult } }) => consult && change('consult', consult.set(value), describeModel),
};

export async function applySettingUpdate(
  body: Record<string, unknown>,
  context: UpdateContext,
): Promise<SettingChange> {
  for (const [key, update] of Object.entries(SETTING_UPDATES)) {
    const saved = body[key] === undefined ? undefined : update(body[key], context);
    if (saved) return saved;
  }

  return change('autoApprove', context.settings.setAutoApprove(body.autoApprove), describeAutoApprove);
}

async function change<Saved>(
  tool: string,
  saving: Promise<Saved>,
  describe: (saved: Saved) => string,
): Promise<SettingChange> {
  return { tool, outcome: describe(await saving) };
}

/** The panel's lists for one graph, sent before every chat and after every edit. */
async function syncPrivacy(value: unknown, settings: Settings, privacy: PrivacyRules): Promise<SettingChange> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest('"privacySync" needs graph, rules and bannedWords');
  }

  const { graph, rules, bannedWords } = value as Record<string, unknown>;
  const privacyState = await privacy.setForGraph(graph, rules);
  // Banned words are kept per graph in settings, which follow the open graph.
  const isOpenGraph = bannedWords !== undefined && settings.graph === graph;
  const savedWords = isOpenGraph ? await settings.setBannedWords(bannedWords) : null;
  const wordsOutcome = savedWords ? `, ${savedWords.length} banned word(s)` : '';
  return { tool: 'privacy', outcome: `synced from the panel: ${describePrivacy(privacyState)}${wordsOutcome}` };
}

function describeAutoApprove({ writes, edits, deletes }: AutoApprove): string {
  return `writes=${writes} edits=${edits} deletes=${deletes}`;
}

function describePrivacy({ local, cloud, none }: PrivacyState): string {
  return `local=${local.length} cloud=${cloud.length} none=${none.length}`;
}

function describeModel(model: { provider: string; model: string } | null): string {
  return model ? `${model.provider} ${model.model}` : 'off';
}

function describeSwitch(isOn: boolean): string {
  return isOn ? 'on' : 'off';
}
