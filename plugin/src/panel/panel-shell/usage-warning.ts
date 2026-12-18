import { recordWarning } from '../../shared/warning-log/index.ts';
import type { ChatView } from '../../chat/chat-view/index.ts';
import { usageText } from '../../shared/usage-summary/index.ts';
import type { Usage } from '../../shared/usage-summary/index.ts';

/** A dismissed usage warning comes back after each further 1/20 (5%) of the limit. */
const USAGE_WARNING_STEPS = 20;

/** By the step: closing it at 93% shouldn't hide 99%. */
function warningKey({ status, window, used = 0 }: Usage): string {
  return `${status} ${window ?? ''} ${Math.floor((used ?? 0) * USAGE_WARNING_STEPS)}`;
}

/** Your plan's limit: above the box, in every tab, rather than a line in every reply. */
export class UsageWarning {
  readonly #views: () => readonly ChatView[];
  #usage: Usage | null = null;
  /** The warning you closed: it comes back when there's something new to say. */
  #closedKey = '';
  #recorded = '';

  constructor(views: () => readonly ChatView[]) {
    this.#views = views;
  }

  /** False when there are no usage credits, as far as is known. */
  get hasCredits(): boolean {
    return this.#usage?.credits !== false;
  }

  note(usage: Usage): void {
    this.#usage = usage;
    this.#paintAll();
  }

  paint(view: ChatView): void {
    const usage = this.#usage;
    const isShown = view.selectedProvider === 'claude' && usage !== null && warningKey(usage) !== this.#closedKey;

    if (isShown && usage.status !== 'allowed' && this.#recorded !== warningKey(usage)) {
      this.#recorded = warningKey(usage);
      recordWarning('Claude plan limit', { source: 'plan', provider: 'claude', used: usage.used });
    }

    view.setBanner(isShown ? usageText(usage) : null, () => {
      if (usage) this.#closedKey = warningKey(usage);

      this.#paintAll();
    });
  }

  #paintAll(): void {
    for (const view of this.#views()) this.paint(view);
  }
}
