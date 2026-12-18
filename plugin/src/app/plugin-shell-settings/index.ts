import type { SettingSchemaDesc } from '@logseq/libs/dist/LSPlugin';
import { bridgeServiceHeading, globalSchema } from '../../settings/plugin-settings-schema/index.ts';
import type { PanelSide, ProviderInfo } from '../../contracts/plugin-contracts';
import { SHELL_SETTING_TEXT } from './plugin-shell-settings-constants.ts';
import type { PluginSettings } from './types';

export type { PluginSettings } from './types';

const PANEL_SIZE_PX = { min: 260, max: 2_000, default: 420 } as const;

export const PANEL_SIDES: PanelSide[] = ['right', 'left', 'top', 'bottom'];

const connectionSettings: SettingSchemaDesc[] = [
  {
    key: 'bridgeAutoStart',
    type: 'boolean',
    default: true,
    title: 'Start Bridge with Logseq',
    description:
      'Start the bundled Bridge when the plugin loads. Turn this off for browser-only use. Login services are managed separately.',
  },
  {
    key: 'bridgeUrl',
    type: 'string',
    default: 'http://127.0.0.1:47615',
    ...SHELL_SETTING_TEXT.bridgeUrl,
  },
  {
    key: 'bridgeToken',
    type: 'string',
    default: '',
    ...SHELL_SETTING_TEXT.bridgeToken,
  },
];

const panelSettings: SettingSchemaDesc[] = [
  {
    key: 'panelSide',
    type: 'enum',
    enumChoices: PANEL_SIDES,
    enumPicker: 'select',
    default: 'right',
    ...SHELL_SETTING_TEXT.panelSide,
  },
  {
    key: 'panelSize',
    type: 'number',
    default: 420,
    ...SHELL_SETTING_TEXT.panelSize,
  },
];

export function pluginSettingsSchema(providers: ProviderInfo[]): SettingSchemaDesc[] {
  return [bridgeServiceHeading(), ...connectionSettings, ...globalSchema(providers, panelSettings)];
}

export function readPluginSettings(rawSettings: unknown): PluginSettings {
  return (rawSettings ?? {}) as PluginSettings;
}

export function panelSideFromSettings(settings: PluginSettings): PanelSide {
  const panelSide = settings.panelSide;
  return PANEL_SIDES.includes(panelSide as PanelSide) ? (panelSide as PanelSide) : 'right';
}

export function panelSizeFromSettings(settings: PluginSettings): number {
  const panelSize = Number(settings.panelSize);
  const isUsable = Number.isFinite(panelSize) && panelSize >= PANEL_SIZE_PX.min && panelSize <= PANEL_SIZE_PX.max;
  return isUsable ? Math.round(panelSize) : PANEL_SIZE_PX.default;
}
