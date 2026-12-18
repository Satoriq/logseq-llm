import { BRIDGE_VERSION, isOlderVersion } from '../../../core/src/contracts/bridge-version.ts';

export const BRIDGE_UPDATE_MESSAGE = {
  withButtons:
    'Logseq AI was updated, but the old Bridge is still running. Open the plugin settings and press Reinstall under Bridge service.',
  withCommands:
    'Logseq AI was updated, but the old Bridge is still running. In the Logseq AI panel, open Engine and select Reinstall under Bridge service.',
} as const;

export type BridgeUpdateNoticeOptions = {
  message: string;
  /** Both are about one notice, which stays on screen until it is closed. */
  show: (message: string) => void;
  close: () => void;
};

/**
 * Updating the plugin replaces its files, but a Bridge that already runs keeps its old code until it is
 * reinstalled. This says so once per plugin start, and takes the notice away when the Bridge is new again.
 */
export class BridgeUpdateNotice {
  readonly #options: BridgeUpdateNoticeOptions;
  #wasShown = false;
  #isOpen = false;

  constructor(options: BridgeUpdateNoticeOptions) {
    this.#options = options;
  }

  /** `version` is the running Bridge's; null while that is not known, such as during a reinstall. */
  update(version: string | null): void {
    if (version === null) return;

    const isOutdated = isOlderVersion(version, BRIDGE_VERSION);

    if (isOutdated && !this.#wasShown) {
      this.#wasShown = true;
      this.#isOpen = true;
      this.#options.show(this.#options.message);
    } else if (!isOutdated) this.close();
  }

  close(): void {
    if (!this.#isOpen) return;

    this.#isOpen = false;
    this.#options.close();
  }
}
