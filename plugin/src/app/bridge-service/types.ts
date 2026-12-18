import type { BridgeAgentStatus } from '../../contracts/plugin-contracts.ts';
import type { BridgeServiceFiles, BridgeSetupPlatform } from '../bridge-setup.ts';
import type { BridgeProbe } from '../logseq-bridge-client.ts';

/**
 * `disconnected`: it runs, but this panel has no working token. `manual`: it runs in a Terminal window and is
 * not installed.
 */
export type BridgeServiceState = 'checking' | 'missing' | 'stopped' | 'disconnected' | 'manual' | 'running';

/** `command`: copy the setup command, then connect by itself once the user has run it. It works everywhere. */
export type BridgeServiceAction = 'install' | 'turnOn' | 'connect' | 'reinstall' | 'restart' | 'uninstall' | 'command';

/** What a running Bridge can do to itself when the panel asks. */
export type BridgeSelfAction = 'install' | 'restart' | 'uninstall';

export type BridgeServiceSnapshot = {
  state: BridgeServiceState;
  version: string | null;
  /** The plugin was updated and brings a newer Bridge than the one that runs. */
  isOutdated: boolean;
  /** The buttons that make sense now; the first is the main one. */
  actions: readonly BridgeServiceAction[];
  running: BridgeServiceAction | null;
  /** Why the last action did not finish. */
  error: string | null;
};

/** What the buttons in the panel and on the settings page use. They all follow the same snapshot. */
export type BridgeServiceControls = {
  readonly snapshot: BridgeServiceSnapshot;
  readonly setupCommand: BridgeSetupCommand;
  subscribe: (listener: (snapshot: BridgeServiceSnapshot) => void) => () => void;
  refresh: () => Promise<void>;
  /** Never rejects: a failure is in the snapshot. One action at a time, a click during another is ignored. */
  run: (action: BridgeServiceAction) => Promise<void>;
  /** Ends the wait of a running `command`. */
  cancel: () => void;
};

/** The command a user runs where no button can do it, and the program to paste it into. */
export type BridgeSetupCommand = { platform: BridgeSetupPlatform; terminal: string; text: string };

/** What the Bridge says about itself, null where it does not; or that it does not accept this panel's token. */
export type BridgeReport = { version: string | null; agent: BridgeAgentStatus | null } | 'refused';

export type BridgeServiceOptions = {
  /** Paths `bridgeSetupCommands` built: the system starts whatever program two of them name. */
  files: BridgeServiceFiles;
  setupCommand: BridgeSetupCommand;
  /** The card shows the command as well, so a clipboard that refuses does no harm. */
  copyCommand: () => Promise<unknown>;
  disableAutomaticStart?: () => void;
  openApp: (path: string) => Promise<void>;
  writeFile: (path: string, text: string) => void;
  /** The word the setup or uninstall app last wrote about its progress. */
  readResult: () => Promise<string>;
  /** Whether the system has the Bridge's login service, also while the Bridge is off. */
  isInstalled: () => Promise<boolean>;
  probe: () => Promise<BridgeProbe>;
  report: () => Promise<BridgeReport>;
  /** Asks the running Bridge itself; it replaces or ends itself after its reply. */
  control: (action: BridgeSelfAction) => Promise<void>;
  /** Sends the one-time secret to the Bridge; null while it is off, too old, or refuses. */
  requestToken: (secret: string) => Promise<string | null>;
  saveToken: (token: string) => void;
  notify: (message: string) => void;
  /** The Bridge came, went or changed, so whatever shows its models has to look again. */
  onChanged: () => void;
  wait: (durationMs: number) => Promise<void>;
};
