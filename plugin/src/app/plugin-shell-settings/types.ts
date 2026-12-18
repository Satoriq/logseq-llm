import type { StoredPrefs } from '../../settings/persisted-preferences/index';
import type { GlobalSettings } from '../../settings/plugin-settings-schema/index';

export type PluginSettings = {
  bridgeAutoStart?: boolean;
  bridgeUrl?: string;
  bridgeToken?: string;
  panelSide?: string;
  panelSize?: number;
  panelOpen?: boolean;
} & StoredPrefs &
  GlobalSettings;
