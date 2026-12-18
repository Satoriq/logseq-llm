import { onContentLimit, onChatNotification } from '../chat/chat-view/limit-popup.ts';
import { startWarningLog, WarningLog } from '../shared/warning-log/index.ts';
import '@logseq/libs';
import { log } from '../shared/logger.ts';
import css from '../styles/panel-theme.ts';
import { blockTitle } from './logseq-entity-utils.ts';
import { PluginApp } from './plugin-app.ts';
import { limitReport, ASK_TEXT, PALETTE_COMMAND, PANEL_STYLE_KEY, TOOLBAR_BUTTON } from './plugin-entry-constants.ts';
import { pluginSettingsSchema } from './plugin-shell-settings/index.ts';
import type { PluginSettings } from './plugin-shell-settings/index.ts';

/** Plugin entry: settings, toolbar button, commands, and the panel inside Logseq's DOM. */

async function pinSelectedBlocks(app: PluginApp): Promise<void> {
  const blocks = (await logseq.Editor.getSelectedBlocks()) ?? [];
  await app.panel.pin(blocks.map((block) => ({ uuid: block.uuid, title: blockTitle(block) })));
}

function registerCommands(app: PluginApp): void {
  logseq.provideModel({ lsaiToggle: () => void app.panel.toggle() });
  logseq.App.registerUIItem('toolbar', TOOLBAR_BUTTON);
  logseq.App.registerCommandPalette(PALETTE_COMMAND.togglePanel, () => void app.panel.toggle());
  logseq.App.registerCommandPalette(PALETTE_COMMAND.checkGpu, () => void app.checkGpu());
  logseq.App.registerCommandPalette(PALETTE_COMMAND.newLocalChat, () => void app.panel.openLocalChat());
  logseq.App.registerCommandPalette(PALETTE_COMMAND.buildNoteIndex, () => void app.buildNoteIndex());
  logseq.App.registerCommandPalette(PALETTE_COMMAND.askSelection, () => void pinSelectedBlocks(app));
  logseq.Editor.registerBlockContextMenuItem(ASK_TEXT.blockMenu, async ({ uuid }) => {
    const block = await logseq.Editor.getBlock(uuid);
    await app.panel.pin([{ uuid, title: blockTitle(block) }]);
  });
  logseq.Editor.registerSlashCommand(ASK_TEXT.slashCommand, async ({ uuid }) => {
    const block = await logseq.Editor.getBlock(uuid);
    await logseq.Editor.exitEditingMode();
    await app.panel.pin([{ uuid, title: blockTitle(block) }]);
  });
}

function followLogseq(app: PluginApp, warnings: WarningLog): void {
  logseq.DB.onChanged(({ blocks }) => app.blocksChanged(blocks));
  logseq.App.onCurrentGraphChanged(() => app.graphChanged());
  logseq.App.onRouteChanged(() => void app.panel.followRoute());
  logseq.onSettingsChanged((updated: PluginSettings, previous: PluginSettings) =>
    app.settingsChanged(updated, previous),
  );
  logseq.beforeunload(() => {
    app.stop();
    logseq.provideStyle({ key: PANEL_STYLE_KEY, style: '' });
    return warnings.flush();
  });
}

export async function main(): Promise<void> {
  const warnings = new WarningLog(logseq.FileStorage, () => {
    void logseq.UI.showMsg('Could not write warnings.jsonl. Check plugin storage and disk space.', 'error');
  });
  const plugin = 'version' in logseq && typeof logseq.version === 'string' ? logseq.version : undefined;
  let host: string | undefined;
  startWarningLog(warnings, () => ({ settings: logseq.settings ?? {}, plugin, host }));
  void logseq.App.getInfo('version')
    .then((value: unknown) => {
      if (typeof value === 'string') host = value;
    })
    .catch(() => undefined);
  onChatNotification((message) => {
    void logseq.UI.showMsg('Logseq AI · ' + message, 'info', { key: 'lsai-chat-notification', timeout: 7000 });
  });
  onContentLimit((message) => {
    void logseq.UI.showMsg(limitReport(message), 'warning');
  });
  logseq.useSettingsSchema(pluginSettingsSchema([]));
  logseq.provideStyle({ key: PANEL_STYLE_KEY, style: css });
  const app = new PluginApp(parent.document); // Logseq's page (the plugin iframe itself stays hidden)
  app.mountSettings();
  registerCommands(app);
  followLogseq(app, warnings);
  await app.start();

  log.info('ready; plugin origin =', globalThis.location.origin);
}
