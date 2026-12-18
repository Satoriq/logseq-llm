import { updatePluginPrivacySnapshotForGraph } from '../engine/privacy-store/index.ts';
import type { PluginPrivacySnapshot, PluginPrivacySnapshotUpdater } from '../engine/privacy-store/index.ts';
import type { NativePrivacySettingsOptions } from '../settings/native-privacy-settings/index.ts';
import { log } from '../shared/logger.ts';
import { syncBridgePrivacy } from './bridge-privacy-sync.ts';
import { activeGraphName, currentBridgeClient, loadPrivacySnapshot } from './logseq-host.ts';

type GraphPrivacyOptions = {
  /** Runs a change only while no browser-local reply can hold the older rules. */
  applyWhenIdle: (write: () => Promise<PluginPrivacySnapshot>) => Promise<PluginPrivacySnapshot>;
  /** What was built with the older rules must go. */
  onChanged: () => void;
};

/** Each graph's privacy lists: saved by the plugin, enforced by both engines. */
export class GraphPrivacy {
  readonly #options: GraphPrivacyOptions;

  constructor(options: GraphPrivacyOptions) {
    this.#options = options;
  }

  /**
   * The Bridge enforces the panel's lists, so it gets them before any note
   * can reach a Bridge model. Throws when it can't take them: the caller must
   * stop. Without a Bridge or an open graph there is nothing to protect.
   */
  readonly syncToBridge = async (): Promise<void> => {
    const bridge = currentBridgeClient();
    const graph = await activeGraphName();
    if (!bridge || !graph) return;

    await syncBridgePrivacy({
      bridge,
      graph,
      load: loadPrivacySnapshot,
      update: (name, update) => this.#save(name, update),
    });
  };

  syncQuietly(): void {
    void this.syncToBridge().catch((error) =>
      log.warn('could not send the privacy lists to the Bridge; it gets them before the next Bridge chat', error),
    );
  }

  settingsOptions(): NativePrivacySettingsOptions {
    return {
      activeGraph: activeGraphName,
      loadPolicy: async (graph) => {
        if ((await activeGraphName()) !== graph) {
          throw new Error('The active graph changed. Reopen Settings to view its privacy policy.');
        }

        return loadPrivacySnapshot(graph);
      },
      updatePolicy: async (graph, update) => {
        const saved = await this.#save(graph, update);
        this.syncQuietly();
        return saved;
      },
    };
  }

  #save(graph: string, update: PluginPrivacySnapshotUpdater): Promise<PluginPrivacySnapshot> {
    return this.#options.applyWhenIdle(async () => {
      if ((await activeGraphName()) !== graph) {
        throw new Error('The active graph changed. Reopen Settings before changing its privacy policy.');
      }

      const saved = await updatePluginPrivacySnapshotForGraph(logseq.FileStorage, graph, update);
      this.#options.onChanged();
      return saved;
    });
  }
}
