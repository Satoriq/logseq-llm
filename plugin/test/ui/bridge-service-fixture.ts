import { ACTIONS_BY_STATE } from '../../src/app/bridge-service/bridge-service-constants.ts';
import type {
  BridgeServiceAction,
  BridgeServiceControls,
  BridgeServiceSnapshot,
} from '../../src/app/bridge-service/types.ts';

export type BridgeServiceFixture = {
  controls: BridgeServiceControls;
  actions: BridgeServiceAction[];
  show: (change: Partial<BridgeServiceSnapshot>) => void;
};

/** One-click buttons that only write down what was clicked; the test ends each action with `show`. */
export function createBridgeServiceFixture(
  state: BridgeServiceSnapshot['state'],
  isLinux = false,
): BridgeServiceFixture {
  const listeners = new Set<(snapshot: BridgeServiceSnapshot) => void>();
  const actions: BridgeServiceAction[] = [];
  const actionsFor = (current: BridgeServiceSnapshot['state']): readonly BridgeServiceAction[] =>
    ACTIONS_BY_STATE[current];
  let snapshot: BridgeServiceSnapshot = {
    state,
    version: null,
    isOutdated: false,
    actions: actionsFor(state),
    running: null,
    error: null,
  };

  const show = (change: Partial<BridgeServiceSnapshot>): void => {
    snapshot = { ...snapshot, ...change };
    snapshot = { ...snapshot, actions: change.actions ?? actionsFor(snapshot.state) };
    for (const listener of listeners) listener(snapshot);
  };

  const controls: BridgeServiceControls = {
    get snapshot() {
      return snapshot;
    },
    setupCommand: isLinux
      ? { platform: 'linux', terminal: 'Terminal', text: "bash '/plugin/scripts/install-linux.sh'" }
      : { platform: 'macos', terminal: 'Terminal', text: "bash '/plugin/scripts/install-macos.sh'" },
    subscribe: (listener) => {
      listeners.add(listener);
      listener(snapshot);
      return () => listeners.delete(listener);
    },
    refresh: async () => undefined,
    run: async (action) => {
      actions.push(action);
      show({ running: action, error: null });
    },
    cancel: () => show({ running: null }),
  };
  return { controls, actions, show };
}
