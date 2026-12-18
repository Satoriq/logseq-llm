import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import type { BridgeEvent, ChatState } from '../../contracts/plugin-contracts.ts';
import type { BridgeClient } from '../../transport/bridge-client/index.ts';
import { LiveRecovery } from './live-recovery.ts';
import type { ViewServices, ViewCallbacks } from './types.ts';

export type ChatStreamOptions = Pick<ViewServices, 'bridge'> &
  Pick<ViewCallbacks, 'onConn' | 'onError' | 'onBridgeRestart'> & {
    chatId: () => string | null;
    isBusy: () => boolean;
    isVisible: () => boolean;
    /** Draws a stored chat in place of what is there. */
    show: (state: ChatState) => void;
    /** There is no chat to draw yet. */
    showBlank: () => void;
    onEvent: (event: BridgeEvent) => void;
    onRelease: () => void;
    /** The bridge restarted while a reply ran, and the chat was drawn again without it. */
    onReplyLost: () => void;
  };

/**
 * Keeps what is drawn in step with the stored chat: loads it, follows its events from there, and
 * loads it again when events were missed.
 */
export class ChatStream {
  readonly #options: ChatStreamOptions;
  readonly #recovery = new LiveRecovery(() => this.#recover());
  #epoch: string | null = null;
  /** The newest event drawn; what the chat has beyond it is missing here. */
  #seq = -1;
  /** Only the latest load counts: an older one may answer after it. */
  #loading = 0;
  #pendingSends = 0;
  #sendVersion = 0;
  #unsubscribe: (() => void) | null = null;
  #isDestroyed = false;

  constructor(options: ChatStreamOptions) {
    this.#options = options;
  }

  async cancel(chatId: string, onFailure: () => void): Promise<boolean> {
    try {
      const result = await this.#options.bridge?.cancel(chatId);

      return result?.cancelled === true;
    } catch {
      if (!this.#isDestroyed && this.#options.chatId() === chatId && this.#options.isBusy()) onFailure();

      return false;
    }
  }

  get isOpen(): boolean {
    return this.#unsubscribe !== null;
  }

  /** Draws the chat. What's there stays until the new state has arrived, so it never flashes empty. */
  async load(ready?: ChatState): Promise<void> {
    this.release();
    this.#loading += 1;
    const run = this.#loading;
    const { bridge, show, showBlank } = this.#options;
    const chatId = this.#options.chatId();

    if (!chatId || !bridge) {
      showBlank();
      return;
    }

    const state = ready ?? (await this.#fetch(bridge, chatId));
    if (!state || !this.#isCurrent(run, chatId)) return;

    this.#epoch = state.epoch;
    this.#seq = state.lastSeq;
    show(state);
    this.follow(bridge, chatId, state.lastSeq);
  }

  /** Back in view. The chat is still drawn here, so unless something happened meanwhile only the stream starts again. */
  async resume(): Promise<void> {
    const { bridge, isVisible } = this.#options;
    const chatId = this.#options.chatId();
    if (!bridge || !chatId) return;

    this.#loading += 1;
    const run = this.#loading;
    const state = await this.#fetch(bridge, chatId);
    if (!state || !isVisible() || !this.#isCurrent(run, chatId)) return;

    const isUpToDate = !state.busy && state.epoch === this.#epoch && state.lastSeq === this.#seq;
    if (isUpToDate) this.follow(bridge, chatId, state.lastSeq);
    else await this.load(state);
  }

  follow(bridge: BridgeClient, chatId: string, after: number): void {
    this.#unsubscribe = bridge.subscribe(chatId, after, {
      onEvent: (event) => {
        if (!this.#isDestroyed && chatId === this.#options.chatId()) this.#receive(event);
      },
      onState: this.#options.onConn,
    });
  }

  release(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#options.onRelease();
  }

  /** The bridge can still be preparing context, with only the preceding exchange on disk. */
  async duringSend(deliver: () => Promise<void>): Promise<void> {
    this.#sendVersion += 1;
    this.#pendingSends += 1;
    try {
      await deliver();
    } finally {
      this.#pendingSends -= 1;
    }
  }

  /** While a reply runs, the stored chat is compared with what is drawn. */
  watch(isBusy: boolean): void {
    if (isBusy) this.#recovery.start();
    else this.#recovery.stop();
  }

  destroy(): void {
    this.#isDestroyed = true;
    this.#recovery.stop();
    this.#unsubscribe?.();
  }

  #receive(event: BridgeEvent): void {
    const isOtherEpoch = this.#epoch !== null && event.epoch !== '' && event.epoch !== this.#epoch;

    if (event.type === BRIDGE_EVENT.logGap || isOtherEpoch) {
      void this.#reloadAfterRestart(event.epoch || null);
      return;
    }

    this.#epoch = event.epoch || this.#epoch;
    if (event.seq > 0) this.#seq = event.seq;

    this.#options.onEvent(event);
  }

  /** The bridge restarted or events were dropped. */
  async #reloadAfterRestart(epoch: string | null): Promise<void> {
    const { isBusy, onBridgeRestart, onReplyLost } = this.#options;
    const wasBusy = isBusy();
    this.#epoch = epoch;
    const reloaded = this.load();
    onBridgeRestart();
    await reloaded;
    if (wasBusy && !isBusy()) onReplyLost();
  }

  async #fetch(bridge: BridgeClient, chatId: string): Promise<ChatState | null> {
    try {
      return await bridge.chat(chatId);
    } catch (error) {
      this.#options.onError(error);
      return null;
    }
  }

  #isCurrent(run: number, chatId: string): boolean {
    return !this.#isDestroyed && run === this.#loading && this.#options.chatId() === chatId;
  }

  /** Quietly reloads a running chat when its stored events went past what was drawn. */
  async #recover(): Promise<void> {
    const { bridge, isBusy } = this.#options;
    const chatId = this.#options.chatId();
    if (!bridge || !chatId || this.#pendingSends > 0) return;

    const version = this.#sendVersion;
    const run = this.#loading;
    const state = await bridge.chat(chatId);
    if (!this.#isCurrent(run, chatId) || version !== this.#sendVersion || !isBusy()) return;
    if (state.epoch === this.#epoch && state.lastSeq < this.#seq) return;
    if (!state.busy || state.epoch !== this.#epoch || state.lastSeq > this.#seq) void this.load(state);
  }
}
