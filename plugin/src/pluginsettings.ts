import type { SettingSchemaDesc } from '@logseq/libs/dist/LSPlugin';
import type { AutoApprove, ModelInfo, ProviderInfo } from './types';

/**
 * What goes on Logseq's own settings page for this plugin. Its lists can only hold plain text, so a
 * model is shown as "Claude · Opus 5.5" and turned back into its ids here. No Logseq calls in this
 * file, so it can be tested on its own.
 */

export type ModelPick = { provider: string; model: string };

export type GlobalSettings = {
  defaultModel?: string;
  consultModel?: string;
  workerModel?: string;
  voiceModel?: string;
  workerWeb?: boolean;
  autoWrites?: boolean;
  autoEdits?: boolean;
  autoDeletes?: boolean;
  workerAutoWrites?: boolean;
  workerAutoEdits?: boolean;
  workerAutoDeletes?: boolean;
};

export const OFF = 'Off';

/** "Claude (Pro, claude CLI)" → "Claude". */
export function shortLabel(p: ProviderInfo): string {
  return p.label.replace(/\s*\([^)]*\)/g, '');
}

function modelLabel(p: ProviderInfo, m: ModelInfo): string {
  return `${shortLabel(p)} · ${m.label}`;
}

/** The echo provider is for testing the plumbing, so it stays out of these. */
function allModels(providers: ProviderInfo[]): { label: string; pick: ModelPick }[] {
  return providers.filter((p) => p.id !== 'echo').flatMap((p) => p.models.map((m) => ({ label: modelLabel(p, m), pick: { provider: p.id, model: m.id } })));
}

export function labelFor(providers: ProviderInfo[], pick: ModelPick | null | undefined): string | null {
  return allModels(providers).find((x) => x.pick.provider === pick?.provider && x.pick.model === pick?.model)?.label ?? null;
}

export function pickFor(providers: ProviderInfo[], label: string | undefined): ModelPick | null {
  return allModels(providers).find((x) => x.label === label)?.pick ?? null;
}

const list = (key: string, title: string, description: string, choices: string[]): SettingSchemaDesc => ({ key, type: 'enum', enumChoices: choices, enumPicker: 'select', default: choices[0] ?? '', title, description });

const flag = (key: string, title: string, description: string): SettingSchemaDesc => ({ key, type: 'boolean', default: false, title, description });
const heading = (key: string, title: string, description = ''): SettingSchemaDesc => ({ key, type: 'heading', default: null, title, description });

/** Without the bridge there are no models to list, so only the rest shows. */
export function globalSchema(providers: ProviderInfo[]): SettingSchemaDesc[] {
  const models = allModels(providers).map((x) => x.label);
  const cloud = allModels(providers.filter((p) => p.locality === 'cloud' && p.consult === true)).map((x) => x.label);
  const key = (name: string, fallback: string, title: string): SettingSchemaDesc => ({ key: name, type: 'string', default: fallback, title, description: 'While you are in the chat. Write it like Cmd+Q, Cmd+Shift+J or Alt+1.' });
  const has = models.length > 0;
  return [
    ...(has
      ? [
          heading('headingModels', 'Models'),
          list('defaultModel', 'Default model', 'New chats start on this model. In a chat, the list under the box changes that chat only.', models),
          list('voiceModel', 'Voice', 'What you say to the voice helper goes to this model. A local model keeps it on this Mac.', models),
          list('consultModel', 'Consult a cloud model', 'A local model can ask this model one question. You answer Yes or No, and only the question is sent.', [...cloud, OFF]),
        ]
      : []),
    heading('headingChanges', 'Auto-approve in chats', 'Skip the card for these changes. A chat can have its own in its settings. A change with a warning and any memory change still ask.'),
    flag('autoWrites', 'Approve all writes', 'New blocks, tasks and pages'),
    flag('autoEdits', 'Approve all edits', 'Changes to existing blocks. They wait 2 seconds, so you can Abort.'),
    flag('autoDeletes', 'Approve all deletes', 'Removing blocks. They wait 2 seconds, so you can Abort.'),
    heading('headingWorker', '@ai in your notes', 'Anything containing @ai can start these, including text you paste, so think before ticking the boxes below.'),
    ...(has ? [list('workerModel', 'Model', 'Write @ai in a block or a comment and this model answers. Off stops it.', [...models, OFF])] : []),
    flag('workerWeb', 'Web search', 'Let it search the internet, with a model that can.'),
    flag('workerAutoWrites', 'Approve all writes', 'New blocks, tasks and pages, and its replies to your notes'),
    flag('workerAutoEdits', 'Approve all edits', 'Changes to existing blocks'),
    flag('workerAutoDeletes', 'Approve all deletes', 'Removing blocks'),
    heading('headingKeys', 'Keyboard'),
    key('keyPrevTab', 'Cmd+Q', 'Tab to the left'),
    key('keyNextTab', 'Cmd+E', 'Tab to the right'),
    key('keyCloseTab', 'Cmd+W', 'Close tab'),
  ];
}

export type SettingsChanges = {
  defaultModel?: ModelPick;
  worker?: ModelPick | null;
  voice?: ModelPick;
  consult?: ModelPick | null;
  workerWeb?: boolean;
  auto?: AutoApprove;
  workerAuto?: AutoApprove;
};

/** What you changed on that page, against what it last showed. */
export function settingsChanges(next: GlobalSettings, shown: GlobalSettings, providers: ProviderInfo[]): SettingsChanges {
  const defaultModel = next.defaultModel !== shown.defaultModel ? pickFor(providers, next.defaultModel) : null;
  const voice = next.voiceModel !== shown.voiceModel ? pickFor(providers, next.voiceModel) : null;
  const orOff = (now: string | undefined, was: string | undefined): ModelPick | null | undefined => (now === was ? undefined : now === OFF ? null : (pickFor(providers, now) ?? undefined));
  const worker = orOff(next.workerModel, shown.workerModel);
  const consult = orOff(next.consultModel, shown.consultModel);
  const boxes = (w: boolean | undefined, e: boolean | undefined, d: boolean | undefined): AutoApprove => ({ writes: w === true, edits: e === true, deletes: d === true });
  const auto = boxes(next.autoWrites, next.autoEdits, next.autoDeletes);
  const was = boxes(shown.autoWrites, shown.autoEdits, shown.autoDeletes);
  const workerAuto = boxes(next.workerAutoWrites, next.workerAutoEdits, next.workerAutoDeletes);
  const workerWas = boxes(shown.workerAutoWrites, shown.workerAutoEdits, shown.workerAutoDeletes);
  const same = (a: AutoApprove, b: AutoApprove): boolean => a.writes === b.writes && a.edits === b.edits && a.deletes === b.deletes;
  return {
    ...(defaultModel ? { defaultModel } : {}),
    ...(voice ? { voice } : {}),
    ...(worker !== undefined ? { worker } : {}),
    ...(consult !== undefined ? { consult } : {}),
    ...(next.workerWeb !== undefined && next.workerWeb !== shown.workerWeb ? { workerWeb: next.workerWeb } : {}),
    ...(same(auto, was) ? {} : { auto }),
    ...(same(workerAuto, workerWas) ? {} : { workerAuto }),
  };
}
