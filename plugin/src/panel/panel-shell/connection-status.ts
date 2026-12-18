import { recordWarning } from '../../shared/warning-log/index.ts';
import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';
import { errorMessage } from '../../../../core/src/shared/errors.ts';
import { setChildren, createElement, updateElement } from '../../shared/dom/element.ts';
import { BridgeError } from '../../transport/bridge-client/index.ts';
import type { ConnState } from '../../transport/bridge-client/index.ts';
import type { EngineFailures, Engines } from './engines.ts';
import { CONNECTION_STATUS_CLASS, CONNECTION_TEXT, PANEL_CLASS, SETUP_TEXT } from './panel-shell-constants.ts';

type StatusTone = keyof typeof CONNECTION_STATUS_CLASS;

function panelOrigin(): string {
  try {
    return globalThis.location.origin;
  } catch {
    return '?';
  }
}

/** Whether the engines answer: the line in the sidebar, the alert in the top bar, and what to do about it. */
export class ConnectionStatus {
  readonly status: HTMLElement;
  readonly alert: HTMLElement;
  /** What to do when nothing can answer. */
  readonly setup: HTMLElement;
  readonly #doc: Document;
  readonly #engines: Engines;

  constructor(doc: Document, engines: Engines) {
    this.#doc = doc;
    this.#engines = engines;
    this.status = createElement(doc, 'div', {
      className: CONNECTION_STATUS_CLASS.neutral,
      text: CONNECTION_TEXT.connecting,
    });
    this.alert = createElement(doc, 'div', { className: PANEL_CLASS.alert });
    this.setup = createElement(doc, 'div', { className: PANEL_CLASS.setupSlot, hidden: true });
  }

  warn(message: string): void {
    if (message && message !== this.alert.textContent) recordWarning(message, { source: 'connection' });

    updateElement(this.alert, { text: message });
  }

  hideSetup(): void {
    updateElement(this.setup, { hidden: true });
  }

  /** At least one engine is ready. */
  showReady({ bridge }: EngineFailures): void {
    const { bridgeVersion } = this.#engines;
    const hasLocal = this.#engines.isReady('plugin');
    const bridgeStatus = hasLocal ? CONNECTION_TEXT.readyBoth : CONNECTION_TEXT.connected(bridgeVersion);
    this.warn(bridge !== null && hasLocal ? CONNECTION_TEXT.browserLocalStillReady : '');
    this.#paint(this.#engines.isReady('bridge') ? bridgeStatus : CONNECTION_TEXT.readyBrowserLocal, 'good');
  }

  showNoEngine(failures: EngineFailures, hasBridge: boolean): void {
    const lines = [errorMessage(failures.local, SETUP_TEXT.openGraph)];
    if (failures.bridge !== null) {
      lines.push(errorMessage(failures.bridge, SETUP_TEXT.bridgeNoAnswer), SETUP_TEXT.repairEngine);
    } else if (!hasBridge) lines.push(SETUP_TEXT.addToken);

    this.#showSetup(SETUP_TEXT.noEngine, lines);
  }

  showLocalError(error: unknown): void {
    const message = CONNECTION_TEXT.nativeError(errorMessage(error, CONNECTION_TEXT.nativeErrorFallback));
    this.#paint(message, 'bad');
    this.warn(message);
  }

  showBridgeError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    const status = error instanceof BridgeError ? error.status : 0;

    if (this.#engines.isReady('plugin')) {
      this.warn(CONNECTION_TEXT.bridgeUnavailable(message));
      this.#paint(CONNECTION_TEXT.readyBrowserLocal, 'good');
    } else if (status === HTTP_STATUS.unauthorized) {
      this.#showSetup(SETUP_TEXT.tokenRejected, [SETUP_TEXT.findToken, SETUP_TEXT.pasteToken]);
    } else if (status === HTTP_STATUS.forbidden) {
      const lines = [message, SETUP_TEXT.origin(panelOrigin()), SETUP_TEXT.allowOrigin];
      this.#showSetup(SETUP_TEXT.connectionRefused, lines);
    } else this.#showSetup(SETUP_TEXT.unreachable, [message, SETUP_TEXT.installCommand]);
  }

  showConnection({ state, mode, error }: ConnState): void {
    this.warn(state === 'retrying' ? CONNECTION_TEXT.reconnecting(error) : '');

    if (state === 'live') {
      const connected = CONNECTION_TEXT.connected(this.#engines.bridgeVersion, mode === 'proxy');
      this.hideSetup();
      this.#paint(this.#engines.isReady('plugin') ? CONNECTION_TEXT.readyBoth : connected, 'good');
    } else if (state === 'retrying') this.#paint(CONNECTION_TEXT.reconnecting(error), 'bad');
    else this.#paint(CONNECTION_TEXT.connecting, 'neutral');
  }

  #paint(text: string, tone: StatusTone): void {
    updateElement(this.status, { text, className: CONNECTION_STATUS_CLASS[tone] });
  }

  #showSetup(heading: string, lines: readonly string[]): void {
    const doc = this.#doc;
    this.#paint(heading, 'bad');
    this.warn(heading);
    const box = createElement(doc, 'div', {
      className: PANEL_CLASS.setup,
      children: [
        createElement(doc, 'strong', { text: heading }),
        ...lines.map((line) => createElement(doc, 'div', { className: PANEL_CLASS.setupLine, text: line })),
      ],
    });
    setChildren(this.setup, [box]);
    updateElement(this.setup, { hidden: false });
  }
}
