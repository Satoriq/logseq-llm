import { errorMessage } from '../../../../core/src/shared/errors.ts';
import { Component } from '../../shared/dom/component.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { updateElement, createElement, DOM_ATTRIBUTE, setAttributes } from '../../shared/dom/element.ts';
import { statusLineClassName } from '../../shared/dom/status-line.ts';
import type { StatusTone } from '../../shared/dom/status-line.ts';
import { classNames } from '../../shared/dom/class-names.ts';
import { icon } from '../../shared/icon-library/index.ts';
import {
  MAX_DICTATION_SECONDS,
  MAX_SPEECH_SAMPLES,
  MIN_SPEECH_SAMPLES,
  SPEECH_SAMPLE_RATE_HZ,
} from '../../engine/speech/speech-constants.ts';
import { BLOCKED_MICROPHONE_CHECK_MS, DICTATION_CLASS, DICTATION_TEXT } from './dictation-button-constants.ts';
import {
  dictationButtonClassName,
  isBlockedRecording,
  isDictationButtonEnabled,
  isSilentRecording,
  microphoneErrorText,
  peakDecibels,
} from './dictation-decisions.ts';
import { createLogger } from '../../shared/logger.ts';
import { MicrophoneRecording } from './microphone-recording.ts';
import { openMicrophoneBlockedDialog } from './microphone-blocked-dialog.ts';
import { decodeRecordingToSpeechSamples } from './recording-audio.ts';
import type { DictationPhase, DictationPort, MicrophoneHelp } from './types.ts';

export type { DictationPort, MicrophoneHelp } from './types.ts';
export { insertDictatedText } from './dictation-decisions.ts';

export type DictationButtonOptions = {
  doc: Document;
  port: DictationPort;
  /** Recognized text, to be placed in the draft. Never sent from here. */
  onText: (text: string) => void;
  microphoneHelp: MicrophoneHelp;
};

const dictationLog = createLogger('dictation');
const TICK_MS = 1000;
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;

/**
 * The composer's mic: click to speak, click again to transcribe. The audio is
 * recorded in Logseq's window, decoded to 16 kHz mono here, and transcribed by
 * the voice model the settings pick, in the GPU worker; it loads while you speak. `root` is
 * the button; `notice` is the status line under the draft.
 */
export class DictationButton extends Component {
  readonly notice: HTMLElement;
  readonly #options: DictationButtonOptions;
  readonly #button: HTMLButtonElement;
  #phase: DictationPhase = 'idle';
  #recording: MicrophoneRecording | null = null;
  #startedAt = 0;
  #ticker: ReturnType<typeof setInterval> | undefined;

  constructor(options: DictationButtonOptions) {
    // The click handler needs `this`, which exists only after super(): the button forwards to it.
    const clicks = { handle: (): void => undefined };
    const button = createButton(options.doc, {
      className: DICTATION_CLASS.button,
      title: DICTATION_TEXT.title.idle,
      icon: icon(options.doc, 'mic'),
      pressed: false,
      onClick: () => clicks.handle(),
    });
    super(button);
    clicks.handle = () => void this.#handleClick();
    this.#button = button;
    this.#options = options;
    this.notice = createElement(options.doc, 'div', {
      className: DICTATION_CLASS.notice,
      hidden: true,
      attributes: { [DOM_ATTRIBUTE.role]: 'status', [DOM_ATTRIBUTE.ariaLive]: 'polite' },
    });
  }

  override destroy(): void {
    this.#stopTicker();
    this.#recording?.cancel();
    this.#recording = null;
    super.destroy();
  }

  async #handleClick(): Promise<void> {
    if (this.#phase === 'idle') await this.#start();
    else if (this.#phase === 'recording') await this.#finishRecording();
  }

  async #start(): Promise<void> {
    this.#render('starting');
    this.#setNotice(null);
    const isInstalled = await this.#options.port.isInstalled().catch(() => false);
    if (!isInstalled) return this.#showFailure(DICTATION_TEXT.notInstalled);

    const view = this.#options.doc.defaultView;
    if (!view) return this.#showFailure(DICTATION_TEXT.microphoneFailed);

    try {
      this.#recording = await MicrophoneRecording.start(view);
    } catch (error) {
      return this.#showFailure(microphoneErrorText(error));
    }

    if (this.signal.aborted) return this.#recording.cancel();

    this.#beginListening(this.#recording);
  }

  #beginListening(recording: MicrophoneRecording): void {
    this.#startedAt = Date.now();
    this.#render('recording');
    this.#updateElapsedTime();
    this.#ticker = setInterval(() => this.#updateElapsedTime(), TICK_MS);
    // A failed load is reported by transcribe(), which loads the model again and says why.
    this.#options.port.prepare().catch(() => undefined);
    void this.#stopIfBlocked(recording);
  }

  /** A blocked microphone shows itself in the first moments: say so now, not after you have spoken. */
  async #stopIfBlocked(recording: MicrophoneRecording): Promise<void> {
    const deliversSound = await recording.deliversSound(BLOCKED_MICROPHONE_CHECK_MS).catch(() => true);
    // Stopped, cancelled or replaced meanwhile: the stream ended, so its zeros say nothing.
    if (deliversSound || this.#recording !== recording || this.signal.aborted) return;

    this.#recording = null;
    this.#stopTicker();
    recording.cancel();
    this.#options.port.cancel();
    this.#reportBlocked(recording.deviceLabel || DICTATION_TEXT.unknownDevice);
  }

  /** Every sample exactly zero: on macOS, Logseq was opened without the microphone; elsewhere, generic advice. */
  #reportBlocked(device: string): void {
    dictationLog.info('blocked microphone', { device });
    const help = this.#options.microphoneHelp;
    if (!help.isMacOS) return this.#showFailure(DICTATION_TEXT.noSound);

    this.#showFailure(DICTATION_TEXT.blockedByMacOS);
    const host = help.host();
    if (!host) return;

    void openMicrophoneBlockedDialog({
      doc: this.#options.doc,
      host,
      launcherCommand: help.launcherCommand,
      bridge: help.bridge(),
      openGuide: help.openGuide,
    });
  }

  #updateElapsedTime(): void {
    const seconds = (Date.now() - this.#startedAt) / MS_PER_SECOND;
    if (seconds < MAX_DICTATION_SECONDS) return this.#setNotice(DICTATION_TEXT.listening(seconds));

    void this.#finishRecording(DICTATION_TEXT.limitReached(MAX_DICTATION_SECONDS / SECONDS_PER_MINUTE));
  }

  async #finishRecording(limitNote?: string): Promise<void> {
    const recording = this.#recording;
    this.#recording = null;
    this.#stopTicker();
    if (!recording) return;

    this.#render('transcribing');
    this.#setNotice(limitNote ?? DICTATION_TEXT.transcribing);

    try {
      await this.#transcribe(recording);
    } catch (error) {
      this.#showFailure(errorMessage(error, DICTATION_TEXT.failed));
    }
  }

  async #transcribe(recording: MicrophoneRecording): Promise<void> {
    const view = this.#options.doc.defaultView;
    if (!view) return this.#showFailure(DICTATION_TEXT.microphoneFailed);

    const device = recording.deviceLabel || DICTATION_TEXT.unknownDevice;
    const samples = await decodeRecordingToSpeechSamples(view, await recording.stop());
    const decibels = peakDecibels(samples);
    // Counts only, never the audio or the text: enough to tell a silent mic from a model problem.
    dictationLog.info('recording', { device, seconds: samples.length / SPEECH_SAMPLE_RATE_HZ, peakDecibels: decibels });

    if (samples.length < MIN_SPEECH_SAMPLES) {
      this.#options.port.cancel();
      return this.#showFailure(DICTATION_TEXT.tooShort);
    }

    if (isBlockedRecording(samples)) {
      this.#options.port.cancel();
      return this.#reportBlocked(device);
    }

    if (isSilentRecording(samples)) {
      this.#options.port.cancel();
      return this.#showFailure(DICTATION_TEXT.silent(device, decibels));
    }

    const text = await this.#options.port.transcribe(samples.slice(0, MAX_SPEECH_SAMPLES));
    if (this.signal.aborted) return;
    if (text === '') return this.#showFailure(DICTATION_TEXT.nothingHeard(device, decibels));

    this.#setNotice(null);
    this.#render('idle');
    this.#options.onText(text);
  }

  #showFailure(text: string): void {
    this.#setNotice(text, 'bad');
    this.#render('idle');
  }

  #stopTicker(): void {
    clearInterval(this.#ticker);
    this.#ticker = undefined;
  }

  #render(phase: DictationPhase): void {
    this.#phase = phase;
    updateElement(this.#button, { className: dictationButtonClassName(phase), title: DICTATION_TEXT.title[phase] });
    this.#button.disabled = !isDictationButtonEnabled(phase);
    setAttributes(this.#button, {
      [DOM_ATTRIBUTE.ariaLabel]: DICTATION_TEXT.title[phase],
      [DOM_ATTRIBUTE.ariaPressed]: String(phase === 'recording'),
    });
  }

  #setNotice(text: string | null, tone: StatusTone = 'neutral'): void {
    updateElement(this.notice, {
      hidden: text === null,
      text: text ?? '',
      className: classNames(statusLineClassName(tone), { [DICTATION_CLASS.notice]: true }),
    });
  }
}
