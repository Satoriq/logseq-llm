import { omitKeys } from '../../../../core/src/shared/objects.ts';
import type { ChatOptions } from '../../contracts/plugin-contracts.ts';
import { PANEL_ROOT_SELECTOR } from '../../shared/dom/panel-root-constants.ts';
import type { BridgeClient } from '../../transport/bridge-client/index.ts';
import { openChatConfig, openChatInstructions } from '../chat-options-dialog.ts';
import { VOICE_INPUT_GUIDE_URL } from '../dictation-button/dictation-button-constants.ts';
import { openEngineControlDialog } from '../engine-control-dialog.ts';
import type { ModelControls } from '../model-controls/index.ts';
import { engineLabel } from '../model-controls/model-controls-view.ts';
import type { ComposerOptions } from './composer.ts';
import type { ViewServices, ViewCallbacks } from './types.ts';

type BridgeServices = Pick<ViewServices, 'bridge' | 'bridgeService' | 'engine'>;
type DialogDependencies = BridgeServices &
  Pick<ViewServices, 'doc' | 'prefs' | 'pluginEngine' | 'bridgeControls'> &
  Pick<ViewCallbacks, 'onBridgeRestart'>;

const ENGINE_LABEL_PREFIX = /^Engine: /u;

/** The real Bridge, even in a browser-local tab whose own client is the plugin engine. */
export function bridgeServiceOf({ bridge, bridgeService, engine }: BridgeServices): BridgeClient | null {
  return bridgeService ?? (engine === 'plugin' ? null : bridge);
}

/** Voice input for the chat at `root`, or null when the panel has none. */
export function dictationFor(
  dependencies: BridgeServices & Pick<ViewServices, 'dictation' | 'bridgeSetup' | 'editor'>,
  root: HTMLElement,
): ComposerOptions['dictation'] {
  const { dictation: port, bridgeSetup, editor } = dependencies;
  if (!port) return null;

  const microphoneHelp = {
    isMacOS: bridgeSetup.platform === 'macos',
    launcherCommand: bridgeSetup.microphoneLauncher ?? null,
    bridge: () => bridgeServiceOf(dependencies),
    openGuide: () => editor.openExternal(VOICE_INPUT_GUIDE_URL),
    host: () => root.closest<HTMLElement>(PANEL_ROOT_SELECTOR),
  };
  return { port, microphoneHelp };
}

/** The windows a chat opens over the panel. Each does nothing while the chat is in no panel. */
export class ChatDialogs {
  readonly #root: HTMLElement;
  readonly #dependencies: DialogDependencies;
  readonly #controls: ModelControls;

  constructor(root: HTMLElement, dependencies: DialogDependencies, controls: ModelControls) {
    this.#root = root;
    this.#dependencies = dependencies;
    this.#controls = controls;
  }

  get #host(): HTMLElement | null {
    return this.#root.closest<HTMLElement>(PANEL_ROOT_SELECTOR);
  }

  openInstructions(): void {
    const host = this.#host;
    if (!host) return;

    openChatInstructions({
      doc: this.#dependencies.doc,
      host,
      value: this.#controls.chatOptions,
      apply: (options) => this.#controls.setChatOptions(options),
    });
  }

  async openChatSettings(): Promise<void> {
    const host = this.#host;
    const controls = this.#controls;
    if (!host || !controls.choice) return;

    // Where the chat's own boxes start from: what it follows now.
    const globalAuto = controls.globalAuto;
    openChatConfig({
      doc: this.#dependencies.doc,
      host,
      claude: controls.providerId === 'claude',
      models: controls.provider?.models ?? [],
      model: controls.modelId,
      value: controls.chatOptions,
      globalAuto,
      apply: (chatOptions) => controls.setChatOptions(chatOptions),
      makeDefault: (chatOptions) => this.#makeDefault(chatOptions),
    });
  }

  openEngineControls(): void {
    const host = this.#host;
    if (!host) return;

    const { choice, modelInfo, providerId } = this.#controls;
    const { doc, engine, pluginEngine, bridgeControls, onBridgeRestart } = this.#dependencies;
    const isBrowserLocal = engine === 'plugin';
    openEngineControlDialog({
      doc,
      host,
      current: engineLabel(isBrowserLocal, providerId).replace(ENGINE_LABEL_PREFIX, ''),
      nativeQwen: pluginEngine,
      ...(isBrowserLocal && choice ? { nativeModel: choice.model, nativeModelLabel: modelInfo?.label } : {}),
      bridge: bridgeServiceOf(this.#dependencies),
      service: bridgeControls,
      onProvidersChanged: onBridgeRestart,
    });
  }

  #makeDefault(chatOptions: ChatOptions): void {
    const { prefs } = this.#dependencies;
    this.#controls.setChatOptions(chatOptions);
    // Web search and fast mode aren't in that window, and this chat's own boxes are its own.
    const defaults = omitKeys(chatOptions, ['web', 'fast', 'auto', 'instructions']);
    const { web } = prefs.get().options ?? {};
    prefs.set({ options: { ...defaults, ...(web !== undefined ? { web } : {}) } });
  }
}
