import { recordWarning } from '../shared/warning-log/index.ts';
import { LIMIT_KEYS, readWorkLimits } from '../../../core/src/contracts/work-limits.ts';
import { omitUndefined } from '../../../core/src/shared/objects.ts';
import type { Appearance, ModelChoice, ProviderInfo } from '../contracts/plugin-contracts.ts';
import { APPEARANCE_KEYS, appearanceFromSettings, appearanceSettings } from '../settings/appearance-settings/index.ts';
import type { AppearanceSettings } from '../settings/appearance-settings/index.ts';
import type { prefStore } from '../settings/persisted-preferences/index.ts';
import { labelFor, settingsChanges } from '../settings/plugin-settings-schema/index.ts';
import type { GlobalSettings } from '../settings/plugin-settings-schema/index.ts';
import type { Panel } from '../panel/panel-shell/index.ts';
import { currentBridgeClient, currentSettings } from './logseq-host.ts';
import { pluginSettingsSchema } from './plugin-shell-settings/index.ts';
import type { PluginSettings } from './plugin-shell-settings/index.ts';

/** Settings the Bridge keeps a copy of. */
const BRIDGE_SETTING_KEYS = [
  'aiTagEnabled',
  'aiModel',
  'aiWebSearch',
  'workerModel',
  'workerWeb',
  'memoryWords',
  'memorySaving',
] as const;

type SettingsSyncOptions = {
  prefs: ReturnType<typeof prefStore>;
  localProviders: () => Promise<ProviderInfo[]>;
  panel: () => Pick<
    Panel,
    'refreshApprovals' | 'inspectorChanged' | 'activityDetailChanged' | 'appearanceChanged' | 'defaultsChanged'
  > | null;
  onBridgeSettings: () => void;
};

function pickDefined<Key extends keyof GlobalSettings>(
  settings: GlobalSettings,
  keys: readonly Key[],
): Partial<GlobalSettings> {
  return Object.fromEntries(keys.filter((key) => settings[key] !== undefined).map((key) => [key, settings[key]]));
}

function isSameAppearance(first: AppearanceSettings, second: AppearanceSettings): boolean {
  return APPEARANCE_KEYS.every((key) => first[key] === second[key]);
}

/** Keeps Logseq's settings page, the panel and the Bridge on the same choices. */
export class SettingsSync {
  readonly #options: SettingsSyncOptions;
  #providers: ProviderInfo[] = [];
  #pendingLimits = Promise.resolve();
  /**
   * What the page last showed. Keep the schema defaults locally even while the bridge is off.
   * Otherwise Logseq's string setting value ("14") can be compared with an older numeric cache
   * (14) and echo forever.
   */
  #shown: GlobalSettings;

  constructor(options: SettingsSyncOptions) {
    this.#options = options;
    this.#shown = this.#preferences();
  }

  /** The models the page last listed. */
  get providers(): readonly ProviderInfo[] {
    return this.#providers;
  }

  /** Lists the models the plugin and the Bridge have, and shows what is in force. */
  async show(): Promise<void> {
    try {
      const localProviders = await this.#options.localProviders();
      const bridge = currentBridgeClient();
      if (bridge) this.#syncLimits(currentSettings());

      const bridgeProviders = bridge ? await bridge.providers().catch(() => []) : [];
      this.#providers = [...localProviders, ...bridgeProviders];
      logseq.useSettingsSchema(pluginSettingsSchema(this.#providers));
      this.#options.onBridgeSettings();
      this.#shown = { ...this.#preferences(), ...this.#modelChoices() };
      logseq.updateSettings(this.#shown);
    } catch {
      // A DB graph or local model can be unavailable while Logseq is opening.
      // Keep the schema usable; the native panel reports readiness on use.
      logseq.useSettingsSchema(pluginSettingsSchema([]));
    }
  }

  /**
   * This observes an update Logseq has already persisted. Never write it back from here: doing so
   * creates an updateSettings feedback loop when the bridge is unavailable.
   */
  apply(incoming: PluginSettings): void {
    if (LIMIT_KEYS.some((key) => incoming[key] !== undefined)) this.#syncLimits({ ...currentSettings(), ...incoming });

    const { activityDetail } = incoming;
    const isNewDetail = activityDetail !== undefined && activityDetail !== this.#shown.activityDetail;
    const { defaultModel } = settingsChanges(incoming, this.#shown, this.#providers);
    const shownKeys = Object.keys(this.#shown) as (keyof GlobalSettings)[];
    const appearance = this.#changedAppearance(incoming);
    Object.assign(this.#shown, pickDefined(incoming, shownKeys), appearance && appearanceSettings(appearance));

    if (incoming.showTurnInspector !== undefined) this.#options.panel()?.inspectorChanged(incoming.showTurnInspector);
    if (
      incoming.chatAutoWrites !== undefined ||
      incoming.chatAutoEdits !== undefined ||
      incoming.chatAutoDeletes !== undefined
    ) {
      this.#options.panel()?.refreshApprovals();
    }
    if (isNewDetail) this.#options.panel()?.activityDetailChanged(activityDetail);
    if (appearance) this.#options.panel()?.appearanceChanged(appearance);
    if (defaultModel) this.#applyDefaultModel(defaultModel);
    if (BRIDGE_SETTING_KEYS.some((key) => incoming[key] !== undefined)) this.#options.onBridgeSettings();
  }

  #syncLimits(settings: PluginSettings): void {
    const bridge = currentBridgeClient();
    if (!bridge) return;

    this.#pendingLimits = this.#pendingLimits
      .then(async () => {
        let limits;

        try {
          limits = readWorkLimits(settings);
        } catch (error) {
          recordWarning((error as Error).message, { source: 'settings' });
          void logseq.UI.showMsg((error as Error).message, 'error');
          return;
        }

        await bridge.saveWorkLimits(limits);
      })
      .catch(() => {
        recordWarning('Limits could not be saved to the Bridge.', { source: 'settings' });
        void logseq.UI.showMsg(
          'Limits could not be saved to the Bridge. Check the connection and reopen settings.',
          'warning',
        );
      });
  }

  #applyDefaultModel(choice: ModelChoice): void {
    this.#options.prefs.set(choice);
    this.#options.panel()?.defaultsChanged();
  }

  #preferences(): GlobalSettings {
    const { activityDetail, appearance, showTurnInspector } = this.#options.prefs.get();
    return { activityDetail, showTurnInspector: showTurnInspector === true, ...appearanceSettings(appearance) };
  }

  /** Carries the @ai choices over to their new names once, so the page keeps showing them. */
  #modelChoices(): GlobalSettings {
    const { aiModel, aiWebSearch, workerModel, workerWeb } = currentSettings();
    return omitUndefined({
      defaultModel: labelFor(this.#providers, this.#options.prefs.get()) ?? undefined,
      aiModel: aiModel === undefined ? workerModel : undefined,
      aiWebSearch: aiWebSearch === undefined ? workerWeb : undefined,
    });
  }

  /**
   * Compares parsed values, never their transport representation. Logseq's settings schema
   * uses strings, while an older in-memory cache can still contain a numeric font size.
   */
  #changedAppearance(incoming: GlobalSettings): Appearance | null {
    const before = appearanceSettings(appearanceFromSettings(this.#shown));
    const appearance = appearanceFromSettings({ ...before, ...pickDefined(incoming, APPEARANCE_KEYS) });
    return isSameAppearance(appearanceSettings(appearance), before) ? null : appearance;
  }
}
