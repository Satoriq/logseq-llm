import type { SettingSchemaDesc } from '@logseq/libs/dist/LSPlugin';
import type { PanelSide } from '../../contracts/plugin-contracts';
import type { PluginSettings } from './types';

export type { PluginSettings } from './types';

export const PANEL_SIDES: PanelSide[] = ['right', 'left', 'top', 'bottom'];

/** The shell's own connection and placement settings, before chat/bridge settings are added. */
export const pluginShellSettings: SettingSchemaDesc[] = [
  {
    key: 'bridgeUrl',
    type: 'string',
    default: 'http://127.0.0.1:47615',
    title: 'Bridge URL',
    description: 'Where the local bridge listens. Only http://127.0.0.1:<port> is accepted.',
  },
  {
    key: 'bridgeToken',
    type: 'string',
    default: '',
    title: 'Bridge token',
    description: 'Run the OS-specific setup or repair command from Bridge controls, then paste the token it prints.',
  },
  {
    key: 'panelSide',
    type: 'enum',
    enumChoices: PANEL_SIDES,
    enumPicker: 'select',
    default: 'right',
    title: 'Panel side',
    description: 'Right and left sit next to the page (the page gets narrower). Top and bottom float over the page.',
  },
  {
    key: 'panelSize',
    type: 'number',
    default: 420,
    title: 'Panel size (px)',
    description: 'Width for right/left, height for top/bottom. You can also drag the panel edge.',
  },
];

export function readPluginSettings(rawSettings: unknown): PluginSettings {
  return (rawSettings ?? {}) as PluginSettings;
}

export function panelSideFromSettings(settings: PluginSettings): PanelSide {
  const panelSide = settings.panelSide;
  return PANEL_SIDES.includes(panelSide as PanelSide) ? (panelSide as PanelSide) : 'right';
}

export function panelSizeFromSettings(settings: PluginSettings): number {
  const panelSize = Number(settings.panelSize);
  return Number.isFinite(panelSize) && panelSize >= 260 && panelSize <= 2000 ? Math.round(panelSize) : 420;
}
