import type {
  BridgeServiceAction,
  BridgeServiceControls,
  BridgeServiceSnapshot,
  BridgeSetupCommand,
} from '../../app/bridge-service/types.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { Component } from '../../shared/dom/component.ts';
import { createElement, DOM_ATTRIBUTE, setChildren } from '../../shared/dom/element.ts';
import { createStatusLine, serviceHeading } from '../../shared/dom/status-line.ts';
import { BRIDGE_SERVICE_KEY } from '../plugin-settings-schema/index.ts';
import { alwaysShown, watchSettingsSection } from '../settings-section/index.ts';
import { BRIDGE_SERVICE_CARD_TEXT, BRIDGE_SERVICE_LOOK } from './bridge-service-card-constants.ts';

export type BridgeServiceCardOptions = {
  doc: Document;
  service: BridgeServiceControls;
  look: keyof typeof BRIDGE_SERVICE_LOOK;
  /** Off where the place around the card already names it. */
  hasTitle?: boolean;
  openErrorLogs?: () => void;
};

/** A Bridge in a Terminal window has no Reinstall button, so it keeps its own words. */
function needsReinstall({ state, isOutdated }: BridgeServiceSnapshot): boolean {
  return state === 'running' && isOutdated;
}

function stateText(snapshot: BridgeServiceSnapshot): string {
  const { state, version, running } = snapshot;
  if (running) return BRIDGE_SERVICE_CARD_TEXT.progress[running];

  const text = needsReinstall(snapshot)
    ? BRIDGE_SERVICE_CARD_TEXT.outdatedState
    : BRIDGE_SERVICE_CARD_TEXT.state[state];
  return version === null ? text : BRIDGE_SERVICE_CARD_TEXT.withVersion(text, version);
}

/** On Linux a Bridge that runs and is connected does it itself; the rest opens the setup link. */
function progressHint({ state, running }: BridgeServiceSnapshot, { platform, terminal }: BridgeSetupCommand): string {
  if (running === 'command') return BRIDGE_SERVICE_CARD_TEXT.commandProgress(terminal);

  const doesItself = state === 'running' || state === 'manual' || running === 'connect';
  return platform === 'linux' && !doesItself
    ? BRIDGE_SERVICE_CARD_TEXT.linkHint
    : BRIDGE_SERVICE_CARD_TEXT.progressHint;
}

function hintText(snapshot: BridgeServiceSnapshot, command: BridgeSetupCommand): string {
  const { state, running } = snapshot;
  if (running) return progressHint(snapshot, command);
  if (needsReinstall(snapshot)) return BRIDGE_SERVICE_CARD_TEXT.outdatedHint;

  const isElsewhere = state === 'manual' && command.platform !== 'macos';
  return isElsewhere ? BRIDGE_SERVICE_CARD_TEXT.manualHintElsewhere : BRIDGE_SERVICE_CARD_TEXT.hint[state];
}

/** Says whether the Bridge is installed and on, with only the buttons that make sense now. */
export class BridgeServiceCard extends Component {
  readonly #options: BridgeServiceCardOptions;
  readonly #unsubscribe: () => void;

  constructor(options: BridgeServiceCardOptions) {
    super(
      createElement(options.doc, 'section', {
        className: BRIDGE_SERVICE_LOOK[options.look].card,
        attributes: { [DOM_ATTRIBUTE.ariaLabel]: BRIDGE_SERVICE_CARD_TEXT.title, [DOM_ATTRIBUTE.ariaLive]: 'polite' },
      }),
    );
    this.#options = options;
    this.#unsubscribe = options.service.subscribe((snapshot) => this.#render(snapshot));
    void options.service.refresh();
  }

  override destroy(): void {
    this.#unsubscribe();
    super.destroy();
  }

  #render(snapshot: BridgeServiceSnapshot): void {
    const { doc, look, hasTitle, service } = this.#options;
    const classes = BRIDGE_SERVICE_LOOK[look];
    setChildren(this.root, [
      hasTitle &&
        serviceHeading(
          doc,
          BRIDGE_SERVICE_CARD_TEXT.title,
          !snapshot.running && (snapshot.state === 'running' || snapshot.state === 'manual') ? true : undefined,
        ),
      createElement(doc, 'div', { className: classes.state, text: stateText(snapshot) }),
      createElement(doc, 'div', { className: classes.hint, text: hintText(snapshot, service.setupCommand) }),
      snapshot.running === 'command' &&
        createElement(doc, 'code', { className: classes.command, text: service.setupCommand.text }),
      snapshot.error !== null && createStatusLine(doc, snapshot.error, 'bad'),
      createElement(doc, 'div', {
        className: classes.actions,
        children: [
          ...snapshot.actions.map((action) => this.#createButton(action, snapshot)),
          snapshot.running === 'command' && this.#createCancelButton(),
          look === 'settings' &&
            this.#options.openErrorLogs &&
            createButton(doc, {
              className: classes.button,
              label: 'Open Error logs',
              signal: this.signal,
              onClick: this.#options.openErrorLogs,
            }),
        ],
      }),
    ]);
  }

  #createButton(action: BridgeServiceAction, { actions, running }: BridgeServiceSnapshot): HTMLButtonElement {
    const { doc, look } = this.#options;
    const classes = BRIDGE_SERVICE_LOOK[look];
    return createButton(doc, {
      className:
        action === 'reinstall' && look === 'panel'
          ? 'lsai-btn2 lsai-service-reinstall'
          : actions[0] === action && action !== 'reinstall'
            ? classes.mainButton
            : classes.button,
      label: BRIDGE_SERVICE_CARD_TEXT.label[action],
      disabled: running !== null,
      signal: this.signal,
      onClick: () => this.#run(action),
    });
  }

  #createCancelButton(): HTMLButtonElement {
    const { doc, look, service } = this.#options;
    return createButton(doc, {
      className: BRIDGE_SERVICE_LOOK[look].button,
      label: BRIDGE_SERVICE_CARD_TEXT.cancel,
      signal: this.signal,
      onClick: () => service.cancel(),
    });
  }

  #run(action: BridgeServiceAction): void {
    const { doc, service } = this.#options;
    const question = action === 'uninstall' ? BRIDGE_SERVICE_CARD_TEXT.confirmUninstall : null;
    if (question !== null && !doc.defaultView?.confirm(question)) return;

    void service.run(action);
  }
}

/** Puts the card under the "Bridge service" heading of the settings page, where this Logseq can run it. */
export function watchBridgeServiceSettings(
  doc: Document,
  service: BridgeServiceControls,
  openErrorLogs: () => void,
): () => void {
  const section = watchSettingsSection({
    doc,
    headingKey: BRIDGE_SERVICE_KEY,
    identity: alwaysShown,
    create: () => new BridgeServiceCard({ doc, service, look: 'settings', openErrorLogs }),
  });
  return () => section.stop();
}
