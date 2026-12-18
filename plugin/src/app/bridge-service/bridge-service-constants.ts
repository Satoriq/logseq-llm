import { PAIRING_LIFETIME_MS } from '../../../../core/src/contracts/bridge-pairing.ts';
import type { BridgeServiceAction, BridgeServiceState } from './types.ts';

export const BRIDGE_SERVICE_LIMIT = {
  secretBytes: 32,
  requestTimeoutMs: 2_000,
  pollIntervalMs: 500,
  /** The system has this long to start the app. */
  appStartPolls: 40,
  /** The whole installation; it ends well within the ten minutes the Bridge accepts a pairing request. */
  appFinishPolls: 360,
  answerPolls: 60,
  /** The Bridge replies to a restart request first and stops a moment later. */
  restartDelayMs: 1_500,
  /** Logseq stands still while it asks about the link, so the panel first has to show that it is busy. */
  linkDelayMs: 200,
  commandPollIntervalMs: 2_000,
  /** How long a copied command may wait in the clipboard: as long as its pairing request is valid. */
  commandWaitMs: PAIRING_LIFETIME_MS,
} as const;

/** The words `scripts/run-in-background.sh` and `.ps1` write; `pending` is the panel's own, from before the app starts. */
export const SETUP_RESULT = { pending: 'pending', ok: 'ok', failed: 'failed' } as const;

type ActionsByState = Readonly<Record<BridgeServiceState, readonly BridgeServiceAction[]>>;

export const ACTIONS_BY_STATE: ActionsByState = {
  checking: [],
  missing: ['install'],
  stopped: ['turnOn', 'uninstall'],
  disconnected: ['connect', 'reinstall', 'uninstall'],
  manual: ['install'],
  running: ['reinstall', 'restart', 'uninstall'],
};

export const BRIDGE_SERVICE_TEXT = {
  badSecret: 'this Logseq could not make a one-time secret',
  appNotOpened: 'this system could not open the setup program',
  appNotStarted: 'this system did not start the setup program',
  appFailed: 'the setup program reported an error. Its message and setup.log say why',
  appTimedOut: 'the setup program did not finish in time',
  noAnswer: 'the Bridge did not answer. Check the Bridge URL in the plugin settings',
  stillRunning: 'the Bridge did not stop',
  commandTimedOut: 'no Bridge answered. If the command showed an error, it says what to do',
  unknownError: 'unknown error',
  failed: {
    install: 'Could not install the Bridge',
    turnOn: 'Could not turn on the Bridge',
    connect: 'Could not connect',
    reinstall: 'Could not reinstall the Bridge',
    restart: 'Could not restart the Bridge',
    uninstall: 'Could not uninstall the Bridge',
    command: 'Could not connect',
  },
  finished: {
    install: 'The Bridge is installed and connected.',
    turnOn: 'The Bridge is on.',
    connect: 'Logseq AI is connected to the Bridge.',
    reinstall: 'The Bridge is reinstalled and connected.',
    restart: 'The Bridge has restarted.',
    uninstall: 'The Bridge is uninstalled. Your chats and settings are still on this computer.',
    command: 'The Bridge is on and connected.',
  },
} as const satisfies Record<string, string | Readonly<Record<BridgeServiceAction, string>>>;
