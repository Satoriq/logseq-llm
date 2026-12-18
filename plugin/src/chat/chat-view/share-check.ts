import type { BridgeClient } from '../../transport/bridge-client/index.ts';
import type { ProviderInfo } from '../../contracts/plugin-contracts.ts';
import { shortLabel } from '../../settings/plugin-settings-schema/index.ts';
import { ShareQuestion } from '../share-question/index.ts';
import type { ShareQuestionOptions } from '../share-question/index.ts';

export type ShareCheckOptions = ShareQuestionOptions & {
  bridge: () => BridgeClient | null;
  providers: () => readonly ProviderInfo[];
  /** The chat and the model picked for it; null while there is nothing to ask about. */
  subject: () => { chatId: string; providerId: string } | null;
  isBusy: () => boolean;
};

/**
 * Asks, if the model just picked hasn't seen what's in this chat. The bridge keeps it from the
 * model until you say yes.
 */
export class ShareCheck {
  readonly question: ShareQuestion;
  readonly #options: ShareCheckOptions;
  /** Only the latest check counts: an older one may answer after it. */
  #run = 0;
  /** A check that had to wait for the reply to end. */
  #isDeferred = false;

  constructor(options: ShareCheckOptions) {
    this.#options = options;
    this.question = new ShareQuestion(options);
  }

  async check(): Promise<void> {
    this.#run += 1;
    const run = this.#run;
    this.question.close();
    const bridge = this.#options.bridge();
    const subject = this.#options.subject();
    if (!bridge || !subject) return;

    this.#isDeferred = this.#options.isBusy();
    if (this.#isDeferred) return;

    const { chatId, providerId } = subject;
    // The bridge shares nothing by itself, so no question is safe.
    const state = await bridge.shareState(chatId, providerId).catch(() => null);
    if (!state?.ask || run !== this.#run) return;

    const provider = this.#options.providers().find((candidate) => candidate.id === providerId);
    this.question.ask(provider ? shortLabel(provider) : providerId, state, async (share) => {
      await this.#options.bridge()?.share(chatId, providerId, share);
    });
  }

  /** The reply ended: asks what had to wait for it. */
  resume(): void {
    if (this.#isDeferred) void this.check();
  }

  destroy(): void {
    this.#run += 1;
    this.question.destroy();
  }
}
