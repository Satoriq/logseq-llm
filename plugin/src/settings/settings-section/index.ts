import { LOGSEQ_SETTING_KEY_ATTRIBUTE, LOGSEQ_SETTINGS_PAGE_CLASS } from './settings-section-constants.ts';

/** A card the panel adds to Logseq's plugin-settings page. `destroy` ends its subscriptions and listeners. */
export type SettingsCard = { readonly root: HTMLElement; destroy: () => void };

export type SettingsSectionOptions<Identity> = {
  doc: Document;
  /** The schema key of the settings heading the card sits under. */
  headingKey: string;
  /**
   * What the card shows, such as the active graph. Null hides the card; a different value replaces it.
   * Cards that never change use `alwaysShown`.
   */
  identity: () => Promise<Identity | null>;
  create: (identity: Identity) => SettingsCard;
};

export type SettingsSection = {
  /** Rebuilds the card, for example after the active graph changed. */
  remount: () => void;
  stop: () => void;
};

type MountedCard<Identity> = { card: SettingsCard; identity: Identity };

export const alwaysShown = async (): Promise<true> => Promise.resolve(true);

/**
 * Keeps one card right after its heading while Logseq's settings page is open. Logseq re-renders that page
 * freely, so the card is re-checked on the next animation frame after any change to the page.
 */
class SettingsSectionWatcher<Identity> implements SettingsSection {
  readonly #options: SettingsSectionOptions<Identity>;
  readonly #observer: MutationObserver;
  #mounted: MountedCard<Identity> | null = null;
  #latestRequest = 0;
  #pendingFrame: number | null = null;
  #isStopped = false;

  constructor(options: SettingsSectionOptions<Identity>) {
    this.#options = options;
    this.#observer = new MutationObserver(() => this.#scheduleMount());
    this.#observer.observe(options.doc.body, { childList: true, subtree: true });
    void this.#mount();
  }

  remount(): void {
    this.#unmount();
    void this.#mount();
  }

  /**
   * Final. A plugin reload makes Logseq re-render the settings page just before this runs, so a check may
   * already be queued: it is cancelled, and nothing mounts afterwards, or a card would outlive its plugin.
   */
  stop(): void {
    this.#isStopped = true;
    this.#observer.disconnect();
    if (this.#pendingFrame !== null) this.#frameScheduler().cancelAnimationFrame(this.#pendingFrame);

    this.#pendingFrame = null;
    this.#unmount();
  }

  #frameScheduler(): Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'> {
    return this.#options.doc.defaultView ?? globalThis;
  }

  #scheduleMount(): void {
    const { doc } = this.#options;
    if (this.#pendingFrame !== null || doc.getElementsByClassName(LOGSEQ_SETTINGS_PAGE_CLASS).length === 0) return;

    this.#pendingFrame = this.#frameScheduler().requestAnimationFrame(() => {
      this.#pendingFrame = null;
      void this.#mount();
    });
  }

  async #mount(): Promise<void> {
    if (this.#isStopped) return;

    this.#latestRequest += 1;
    const request = this.#latestRequest;
    const identity = await this.#options.identity().catch(() => null);
    if (this.#isStopped || request !== this.#latestRequest) return;

    const heading = this.#findHeading();

    if (!heading || identity === null) {
      this.#unmount();
      return;
    }

    if (this.#mounted?.identity === identity && this.#mounted.card.root === heading.nextElementSibling) return;

    this.#unmount();
    const card = this.#options.create(identity);
    heading.after(card.root);
    this.#mounted = { card, identity };
  }

  #findHeading(): Element | null {
    const { doc, headingKey } = this.#options;
    return doc.querySelector(`.${LOGSEQ_SETTINGS_PAGE_CLASS} [${LOGSEQ_SETTING_KEY_ATTRIBUTE}="${headingKey}"]`);
  }

  #unmount(): void {
    this.#mounted?.card.root.remove();
    this.#mounted?.card.destroy();
    this.#mounted = null;
  }
}

export function watchSettingsSection<Identity>(options: SettingsSectionOptions<Identity>): SettingsSection {
  return new SettingsSectionWatcher(options);
}
