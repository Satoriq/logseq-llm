import type { ChatMeta } from '../../contracts/plugin-contracts.ts';
import type { BridgeClient } from '../../transport/bridge-client/index.ts';
import type { ContextChips } from '../context-chips/index.ts';
import { BridgeError } from '../../transport/bridge-client/bridge-error.ts';
import type { ModelControls } from '../model-controls/index.ts';
import type { ChatFeed } from './chat-feed.ts';
import type { ChatStream } from './chat-stream.ts';
import { CHAT_VIEW_TEXT } from './chat-view-constants.ts';
import type { Composer, Draft } from './composer.ts';
import { hasImage, newChatTitle, queuedTurn, sendInput } from './outgoing-message.ts';

const STEERING = /^\/steer(?:\s+|$)/u;
export type MessageSenderOptions = {
  bridge: BridgeClient | null;
  isBrowserLocal: boolean;
  controls: ModelControls;
  contextChips: ContextChips;
  composer: Composer;
  feed: ChatFeed;
  stream: ChatStream;
  chatId: () => string | null;
  isBusy: () => boolean;
  setBusy: (isBusy: boolean) => void;
  onChatCreated: (chat: ChatMeta) => void;
};

/** Sends what is in the box: starts a chat for it when there is none, or queues it behind a running reply. */
export class MessageSender {
  readonly #options: MessageSenderOptions;

  constructor(options: MessageSenderOptions) {
    this.#options = options;
  }

  async send(): Promise<void> {
    const { bridge, composer, controls, feed, isBusy, setBusy } = this.#options;
    if (!bridge || !controls.modelId || !composer.isReady) return;

    const { draft } = composer;
    if (!this.#acceptsFiles(draft)) return;

    const prepared = await composer.prepareDraft(draft);
    if (!prepared) return;

    const isQueued = isBusy();
    if (!isQueued) setBusy(true);

    try {
      if (isQueued) await this.#deliver(bridge, prepared, true);
      else await this.#options.stream.duringSend(() => this.#deliver(bridge, prepared, false));
    } catch (error) {
      if (!isQueued) setBusy(false);

      composer.restore(draft);
      const message = CHAT_VIEW_TEXT.sendFailed((error as Error).message);
      feed.alert(message, {
        source: 'send',
        error,
        inputCharacters: draft.text.length,
        attachments: draft.attachments.length,
        status: error instanceof BridgeError ? error.status : undefined,
      });
      feed.transcript.addError(message);
      feed.transcript.scrollToEnd();
    }
  }

  /** False, with the reason under the box, when the chosen model can't see an attached image. */
  #acceptsFiles({ attachments }: Draft): boolean {
    const { composer, controls } = this.#options;
    const { provider } = controls;
    if (!hasImage(attachments) || provider?.imageInput === true) return true;

    composer.explain(CHAT_VIEW_TEXT.imagesUnsupported(provider?.label ?? CHAT_VIEW_TEXT.unknownProvider));
    return false;
  }

  async #steer(bridge: BridgeClient, draft: Draft, isQueued: boolean) {
    const { feed, composer } = this.#options;
    const id = this.#options.chatId(),
      turnId = feed.currentTurnId;
    const text = draft.text.replace(STEERING, '').trim();

    if (!isQueued || !id || !turnId || !text || draft.attachments.length) {
      throw new Error('Use /steer followed by text only during a running Codex reply.');
    }

    composer.clear();
    await bridge.steer(id, turnId, text);
    feed.transcript.addUser({ ...draft, text, ts: Date.now(), isFresh: true });
    feed.transcript.scrollToEnd();
  }
  async #deliver(bridge: BridgeClient, draft: Draft, isQueued: boolean): Promise<void> {
    const { composer, contextChips, controls, feed, isBrowserLocal, stream } = this.#options;

    if (!isBrowserLocal && controls.providerId === 'codex' && STEERING.test(draft.text)) {
      return this.#steer(bridge, draft, isQueued);
    }

    const message = sendInput(draft, controls, []);
    const chatId = this.#options.chatId() ?? (await this.#createChat(bridge, draft));
    // Resolved at send time, so a page opened or closed after the popover was shown is accurate.
    // The browser engine's tools make their own policy-checked reads, so it gets no implicit context.
    const pendingItems = isBrowserLocal ? [] : contextChips.items();
    const restoreText = isBrowserLocal ? undefined : contextChips.takeText();
    const contextItems = await pendingItems;

    // A queued request is not in the transcript until it starts, so don't draw it as if the
    // model had already received it. The queue list below the transcript makes that explicit.
    let rollback: (() => void) | undefined;

    if (!isQueued) {
      const { transcript } = feed;
      const user = transcript.addUser({ ...draft, ts: Date.now(), isFresh: true });
      rollback = feed.startRun(user);
      transcript.scrollToEnd();
    }

    composer.clear();
    controls.saveChoicesToTab();
    message.context = { items: contextItems };
    const started = await bridge.send(chatId, message).catch((error: unknown) => {
      restoreText?.();
      rollback?.();
      throw error;
    });
    if (started.queued) feed.queue.add(queuedTurn(started.turnId, message), started.queuePosition);
    // The prior reply happened to finish while this request was on its way. Reloading puts the
    // now-started user message before the stream instead of leaving the transcript out of order.
    else if (isQueued) void stream.load();
  }

  async #createChat(bridge: BridgeClient, draft: Draft): Promise<string> {
    const { feed, stream, onChatCreated } = this.#options;
    const chat = await bridge.createChat(newChatTitle(draft));
    onChatCreated(chat);
    feed.transcript.clear();
    stream.follow(bridge, chat.id, 0);
    return chat.id;
  }
}
