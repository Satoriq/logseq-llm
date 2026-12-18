import { recordWarning } from '../shared/warning-log/index.ts';
import { errorMessage } from '../../../core/src/shared/errors.ts';
import { Panel } from '../panel/panel-shell/index.ts';
import type { PanelDeps } from '../panel/panel-shell/types.ts';
import { logseqEditor } from './logseq-editor-port.ts';
import { currentSettings } from './logseq-host.ts';
import { mountPanel } from './panel-mount/index.ts';
import type { Mount } from './panel-mount/index.ts';
import { PANEL_MOUNT_CLASS } from './panel-mount/panel-mount-constants.ts';
import { LOCAL_CHAT_MESSAGE } from './plugin-entry-constants.ts';
import { panelSideFromSettings, panelSizeFromSettings } from './plugin-shell-settings/index.ts';

type PanelHostOptions = {
  doc: Document;
  /** What a new panel needs, read when it is made: a new URL or token means a new Bridge client. */
  dependencies: () => Omit<PanelDeps, 'doc' | 'onClose'>;
  onCreated: (panel: Panel) => void;
  /** Shows the terms over the panel until they are accepted; false when they were declined. */
  acceptTerms: (host: HTMLElement) => Promise<boolean>;
};

/** The panel inside Logseq's page: made when first opened, then shown and hidden. */
export class PanelHost {
  readonly #options: PanelHostOptions;
  #mount: Mount | null = null;
  #panel: Panel | null = null;

  constructor(options: PanelHostOptions) {
    this.#options = options;
  }

  get panel(): Panel | null {
    return this.#panel;
  }

  async open(): Promise<Panel> {
    const { doc } = this.#options;
    this.#mount ??= mountPanel(doc, {
      side: panelSideFromSettings(currentSettings()),
      size: panelSizeFromSettings(currentSettings()),
      onResize: (panelSize) => logseq.updateSettings({ panelSize }),
    });
    this.#mount.setVisible(true);
    const panel = this.#panel ?? (await this.#create(this.#mount.root));
    logseq.updateSettings({ panelOpen: true });
    // The terms dialog covers the panel, so nothing can be typed or sent before they are accepted.
    if (!(await this.#options.acceptTerms(this.#mount.root))) this.close();

    return panel;
  }

  close(): void {
    this.#mount?.setVisible(false);
    logseq.updateSettings({ panelOpen: false });
  }

  async toggle(): Promise<void> {
    const isShown = this.#mount !== null && !this.#mount.root.classList.contains(PANEL_MOUNT_CLASS.hidden);
    if (isShown) this.close();
    else (await this.open()).focus();
  }

  async pin(blocks: { uuid: string; title: string }[]): Promise<void> {
    const panel = await this.open();
    panel.pinBlocks(blocks);
    panel.focus();
  }

  /** Opens another native DB chat tab. */
  async openLocalChat(): Promise<void> {
    try {
      const panel = await this.open();
      await panel.openPluginEngineChat();
      panel.focus();
    } catch (error) {
      const reason = errorMessage(error, LOCAL_CHAT_MESSAGE.notReady);
      recordWarning(reason, { source: 'local-chat' });
      await logseq.UI.showMsg(LOCAL_CHAT_MESSAGE.failed(reason), 'warning');
    }
  }

  async followRoute(): Promise<void> {
    this.#panel?.setCurrentPage(await logseqEditor.currentPage().catch(() => null));
  }

  /** Moves the panel as the settings say; its chats stay as they are. */
  place(): void {
    this.#mount?.setSide(panelSideFromSettings(currentSettings()), panelSizeFromSettings(currentSettings()));
  }

  /** Starts over for a new connection. `reconnect` runs while there is no panel. */
  async rebuild(reconnect: () => void): Promise<void> {
    const wasOpen = this.#mount !== null && currentSettings().panelOpen !== false;
    this.destroy();
    reconnect();
    if (wasOpen) await this.open();
  }

  destroy(): void {
    this.#panel?.destroy();
    this.#mount?.destroy();
    this.#panel = null;
    this.#mount = null;
  }

  async #create(root: HTMLElement): Promise<Panel> {
    const panel = new Panel(root, {
      ...this.#options.dependencies(),
      doc: this.#options.doc,
      onClose: () => this.close(),
    });
    this.#panel = panel;
    panel.setCurrentPage(await logseqEditor.currentPage().catch(() => null));
    void panel.start();
    this.#options.onCreated(panel);
    return panel;
  }
}
