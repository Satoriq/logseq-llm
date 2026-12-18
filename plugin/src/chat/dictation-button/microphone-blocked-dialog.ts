import { errorMessage } from '../../../../core/src/shared/errors.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { copyText } from '../../shared/dom/clipboard.ts';
import { updateElement, createElement, setChildren } from '../../shared/dom/element.ts';
import { createStatusLine } from '../../shared/dom/status-line.ts';
import { ModalDialog } from '../../shared/modal-dialog/index.ts';
import { MICROPHONE_BLOCKED_DIALOG } from './dictation-button-constants.ts';
import type { LauncherOffer } from './dictation-button-constants.ts';
import type { MicrophoneLauncherBridge } from './types.ts';

const { class: CLASS, text: TEXT } = MICROPHONE_BLOCKED_DIALOG;

export type MicrophoneBlockedDialogOptions = {
  doc: Document;
  host: HTMLElement;
  /** The Terminal command that builds the launcher; null when this plugin folder can't give one. */
  launcherCommand: string | null;
  /** A Bridge that can build the launcher, or null: then only the Terminal command is offered. */
  bridge: MicrophoneLauncherBridge | null;
  openGuide: () => void;
};

/** What the dialog shows: the first offer, the Bridge at work, its success, or its failure. */
type DialogStep =
  { kind: 'offer'; offer: LauncherOffer } | { kind: 'working' } | { kind: 'done' } | { kind: 'failed'; reason: string };

type ButtonOptions = { label: string; title: string; primary: boolean; onClick: () => void };

/** Which offer fits: the Bridge's one click when it can build the launcher, else the Terminal command. */
export async function launcherOffer(bridge: MicrophoneLauncherBridge | null): Promise<LauncherOffer> {
  if (!bridge) return 'terminal';

  try {
    const status = await bridge.microphoneLauncherStatus();
    if (!status.supported) return 'terminal';

    return status.installed ? 'installed' : 'bridge';
  } catch {
    // No Bridge running, or one from before this route: the Terminal command still works.
    return 'terminal';
  }
}

/**
 * Explains why Logseq opened from the Dock records only silence on macOS, and fixes it: one click when the
 * Bridge can build "Logseq + Mic", or the Terminal command and the README guide. After the Bridge set it up,
 * it asks you to reopen Logseq from the Dock. The plugin itself never runs a command.
 */
class MicrophoneBlockedDialog {
  readonly #options: MicrophoneBlockedDialogOptions;
  readonly #modal: ModalDialog;
  readonly #copyNotice: HTMLElement;
  #step: DialogStep;

  constructor(options: MicrophoneBlockedDialogOptions, offer: LauncherOffer) {
    this.#options = options;
    this.#step = { kind: 'offer', offer };
    this.#modal = new ModalDialog({
      document: options.doc,
      host: options.host,
      label: TEXT.label,
      title: TEXT.title,
      closeTitle: TEXT.close,
      instanceKey: MICROPHONE_BLOCKED_DIALOG.instanceKey,
    });
    this.#copyNotice = createStatusLine(options.doc, '');
    updateElement(this.#copyNotice, { hidden: true });
  }

  open(): void {
    this.#render();
    this.#modal.open();
  }

  #render(): void {
    setChildren(this.#modal.body, [this.#createParagraph(TEXT.why), ...this.#stepContent(), this.#copyNotice]);
    setChildren(this.#modal.actions, this.#stepButtons());
  }

  #stepContent(): HTMLElement[] {
    const step = this.#step;

    switch (step.kind) {
      case 'offer':
        if (step.offer === 'terminal') return this.#terminalSteps(TEXT.offer.terminal);

        return [this.#createParagraph(TEXT.offer[step.offer])];
      case 'working':
        return [createStatusLine(this.#options.doc, TEXT.working)];
      case 'done':
        return [createStatusLine(this.#options.doc, TEXT.done, 'good')];
      case 'failed':
        return this.#terminalSteps(TEXT.failed(step.reason));
    }
  }

  /** The command to copy, then the relaunch step; without a command, where the script is. */
  #terminalSteps(lead: string): HTMLElement[] {
    const command = this.#options.launcherCommand;
    if (command === null) return [this.#createParagraph(TEXT.noCommand), this.#createParagraph(TEXT.relaunch)];

    return [
      this.#createParagraph(lead),
      createElement(this.#options.doc, 'code', { className: CLASS.command, text: command }),
      this.#createParagraph(TEXT.relaunch),
    ];
  }

  #stepButtons(): HTMLButtonElement[] {
    const step = this.#step;
    if (step.kind === 'working') return [];

    if (step.kind === 'done') {
      return [
        this.#createButton({ label: TEXT.close, title: TEXT.close, primary: true, onClick: () => this.#modal.close() }),
      ];
    }

    const guide = (primary: boolean): HTMLButtonElement =>
      this.#createButton({ label: TEXT.guide, title: TEXT.guideHint, primary, onClick: this.#options.openGuide });

    if (step.kind === 'offer' && step.offer !== 'terminal') {
      const label = step.offer === 'installed' ? TEXT.setUpAgain : TEXT.setUp;
      return [
        guide(false),
        this.#createButton({ label, title: TEXT.setUpHint, primary: true, onClick: () => void this.#setUp() }),
      ];
    }

    const command = this.#options.launcherCommand;
    if (command === null) return [guide(true)];

    return [
      this.#createButton({
        label: TEXT.copy,
        title: TEXT.copyHint,
        primary: false,
        onClick: () => void this.#copyCommand(command),
      }),
      guide(true),
    ];
  }

  async #setUp(): Promise<void> {
    const bridge = this.#options.bridge;
    if (!bridge) return;

    this.#showStep({ kind: 'working' });

    try {
      await bridge.setUpMicrophoneLauncher();
      this.#showStep({ kind: 'done' });
    } catch (error) {
      this.#showStep({ kind: 'failed', reason: errorMessage(error, TEXT.noReason) });
    }
  }

  async #copyCommand(command: string): Promise<void> {
    const copied = await copyText(this.#options.doc, command);
    updateElement(this.#copyNotice, { text: copied ? TEXT.copied : TEXT.copyFallback, hidden: false });
  }

  #showStep(step: DialogStep): void {
    if (this.#modal.isClosed) return;

    this.#step = step;
    updateElement(this.#copyNotice, { hidden: true });
    this.#render();
  }

  #createParagraph(text: string): HTMLElement {
    return createElement(this.#options.doc, 'div', { className: CLASS.text, text });
  }

  #createButton(options: ButtonOptions): HTMLButtonElement {
    return createButton(this.#options.doc, {
      className: options.primary ? CLASS.primaryButton : CLASS.secondaryButton,
      label: options.label,
      title: options.title,
      signal: this.#modal.lifecycleSignal,
      onClick: options.onClick,
    });
  }
}

/** Opens the explanation with the best offer this panel can make right now. */
export async function openMicrophoneBlockedDialog(options: MicrophoneBlockedDialogOptions): Promise<void> {
  const offer = await launcherOffer(options.bridge);
  new MicrophoneBlockedDialog(options, offer).open();
}
