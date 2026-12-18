import { BRIDGE_VERSION, isOlderVersion } from '../../../../core/src/contracts/bridge-version.ts';
import { errorMessage } from '../../../../core/src/shared/errors.ts';
import {
  ACTIONS_BY_STATE,
  BRIDGE_SERVICE_LIMIT,
  BRIDGE_SERVICE_TEXT,
  SETUP_RESULT,
} from './bridge-service-constants.ts';
import { createPairingSecret, pairingRequestFor } from './pairing-secret.ts';
import type {
  BridgeServiceAction,
  BridgeServiceControls,
  BridgeServiceOptions,
  BridgeServiceSnapshot,
  BridgeServiceState,
  BridgeSetupCommand,
} from './types.ts';

type DetectedService = Pick<BridgeServiceSnapshot, 'state' | 'version' | 'isOutdated'>;

/** The setup command does nothing for a Bridge that could not be uninstalled. */
const ACTIONS_WITH_COMMAND_FALLBACK: ReadonlySet<BridgeServiceAction> = new Set<BridgeServiceAction>([
  'install',
  'turnOn',
  'connect',
  'reinstall',
  'restart',
]);

/**
 * The Bridge's buttons. Logseq can open a file but not run a command, so installing and uninstalling open a
 * small program from the plugin's folder, which runs the same script as the command and writes down how it went.
 * On Linux that takes a link which Logseq asks about first, so there a running Bridge reinstalls or removes
 * itself instead. A failed button offers the command to copy.
 * The panel gets its token through pairing (see `core` bridge-pairing).
 */
export class BridgeService implements BridgeServiceControls {
  readonly #options: BridgeServiceOptions;
  readonly #listeners = new Set<(snapshot: BridgeServiceSnapshot) => void>();
  #snapshot: BridgeServiceSnapshot = {
    state: 'checking',
    version: null,
    isOutdated: false,
    actions: [],
    running: null,
    error: null,
  };
  #latestRefresh = 0;
  #offersCommand = false;
  #isCancelled = false;
  #starting = false;

  constructor(options: BridgeServiceOptions) {
    this.#options = options;
  }

  get snapshot(): BridgeServiceSnapshot {
    return this.#snapshot;
  }

  get setupCommand(): BridgeSetupCommand {
    return this.#options.setupCommand;
  }

  subscribe(listener: (snapshot: BridgeServiceSnapshot) => void): () => void {
    this.#listeners.add(listener);
    listener(this.#snapshot);
    return () => this.#listeners.delete(listener);
  }

  async refresh(): Promise<void> {
    this.#latestRefresh += 1;
    const refresh = this.#latestRefresh;
    const detected = await this.#detect();
    // A running action reports the state itself when it ends.
    if (!this.#starting && refresh === this.#latestRefresh && this.#snapshot.running === null) this.#update(detected);
  }

  /** Start the bundled server without registering a login service or repairing a stopped one. */
  async startAutomatically(signal: AbortSignal): Promise<void> {
    const { files, probe, isInstalled, onChanged } = this.#options;
    const path = files.apps.start;
    if (!path || this.#starting || this.#snapshot.running || signal.aborted) return;
    this.#starting = true;
    try {
      const status = await probe();
      if (
        status.state !== 'offline' ||
        status.url !== 'http://127.0.0.1:47615' ||
        (await isInstalled()) ||
        signal.aborted
      )
        return;
      this.#update({ state: 'checking', error: null });
      const linux = this.#options.setupCommand.platform === 'linux';
      if (linux) this.#options.writeFile(files.apps.resultFile, 'start-requested');
      try {
        await this.#startBundled(path, signal);
      } finally {
        if (linux) this.#options.writeFile(files.apps.resultFile, 'start-ended');
      }
      if (!signal.aborted) onChanged();
    } catch {
      if (!signal.aborted) {
        this.#offersCommand = true;
        this.#update({ error: 'Automatic startup failed. Use the Bridge service controls or copy the setup command.' });
      }
    } finally {
      this.#starting = false;
      if (!signal.aborted) await this.refresh();
    }
  }

  async #startBundled(path: string, signal: AbortSignal): Promise<void> {
    const { openApp, probe, report, requestToken, saveToken } = this.#options;
    let failed = false;
    // Launch Services can keep the open call pending while the server is already ready.
    void openApp(path).catch(() => {
      failed = true;
    });
    const ready = await this.#poll(BRIDGE_SERVICE_LIMIT.appStartPolls, async () => {
      if (signal.aborted || failed) return false;
      return (await probe()).state === 'online' ? true : null;
    });
    if (!ready || signal.aborted) throw new Error(BRIDGE_SERVICE_TEXT.noAnswer);
    if ((await report()) !== 'refused') return;
    const secret = await this.#writePairingRequest();
    const token = await this.#poll(BRIDGE_SERVICE_LIMIT.appStartPolls, async () =>
      signal.aborted ? '' : requestToken(secret),
    );
    if (!token || signal.aborted) throw new Error(BRIDGE_SERVICE_TEXT.noAnswer);
    saveToken(token);
  }

  async run(action: BridgeServiceAction): Promise<void> {
    if (this.#starting || this.#snapshot.running !== null) return;

    this.#isCancelled = false;
    this.#offersCommand = false;
    this.#update({ running: action, error: null });
    const error = await this.#failureOf(action);
    this.#offersCommand = error !== null && ACTIONS_WITH_COMMAND_FALLBACK.has(action);
    this.#update({ ...(await this.#detect()), running: null, error });
    if (error === null && action === 'uninstall') this.#options.disableAutomaticStart?.();
    if (error === null && !this.#isCancelled) this.#options.notify(BRIDGE_SERVICE_TEXT.finished[action]);

    this.#options.onChanged();
  }

  cancel(): void {
    this.#isCancelled = true;
  }

  #update(change: Partial<BridgeServiceSnapshot>): void {
    const snapshot = { ...this.#snapshot, ...change };
    this.#snapshot = { ...snapshot, actions: this.#actionsFor(snapshot.state) };
    for (const listener of this.#listeners) listener(this.#snapshot);
  }

  #actionsFor(state: BridgeServiceState): readonly BridgeServiceAction[] {
    const actions = ACTIONS_BY_STATE[state];
    return this.#offersCommand && !actions.includes('command') ? [...actions, 'command'] : actions;
  }

  async #detect(): Promise<DetectedService> {
    const { probe, report, isInstalled } = this.#options;

    if ((await probe()).state !== 'online') {
      const state = (await isInstalled()) ? 'stopped' : 'missing';
      return { state, version: null, isOutdated: false };
    }

    const reported = await report();
    if (reported === 'refused') return { state: 'disconnected', version: null, isOutdated: false };

    const { version, agent } = reported;
    const isManual = agent !== null && agent.supported && !agent.installed;
    const isOutdated = version !== null && isOlderVersion(version, BRIDGE_VERSION);
    return { state: isManual ? 'manual' : 'running', version, isOutdated };
  }

  async #failureOf(action: BridgeServiceAction): Promise<string | null> {
    try {
      await this.#perform(action);
      return null;
    } catch (error) {
      return `${BRIDGE_SERVICE_TEXT.failed[action]}: ${errorMessage(error, BRIDGE_SERVICE_TEXT.unknownError)}.`;
    }
  }

  #perform(action: BridgeServiceAction): Promise<void> {
    switch (action) {
      case 'install':
      case 'turnOn':
      case 'reinstall':
        return this.#replacesItself() ? this.#replace('install') : this.#setUp();
      case 'connect':
        return this.#connect();
      case 'restart':
        return this.#replace('restart');
      case 'uninstall':
        return this.#replacesItself() ? this.#uninstall() : this.#runApp(this.#options.files.apps.uninstall);
      case 'command':
        return this.#waitForCommand();
    }
  }

  #replacesItself(): boolean {
    const { state } = this.#snapshot;
    if (state === 'manual') return true;
    return this.#options.setupCommand.platform === 'linux' && state === 'running';
  }

  async #setUp(): Promise<void> {
    const secret = await this.#writePairingRequest();
    await this.#runApp(this.#options.files.apps.setup);
    const token = await this.#poll(BRIDGE_SERVICE_LIMIT.answerPolls, () => this.#options.requestToken(secret));
    if (token === null) throw new Error(BRIDGE_SERVICE_TEXT.noAnswer);

    this.#options.saveToken(token);
  }

  /** A Bridge that can pair answers at once. An older one is set up again, from this plugin's folder. */
  async #connect(): Promise<void> {
    const token = await this.#options.requestToken(await this.#writePairingRequest());
    if (token === null) await this.#setUp();
    else this.#options.saveToken(token);
  }

  /** The running Bridge starts a new one in its place. */
  async #replace(action: 'install' | 'restart'): Promise<void> {
    await this.#options.control(action);
    await this.#options.wait(BRIDGE_SERVICE_LIMIT.restartDelayMs);
    if (!(await this.#waitUntilOnline(true))) throw new Error(BRIDGE_SERVICE_TEXT.noAnswer);
  }

  async #uninstall(): Promise<void> {
    await this.#options.control('uninstall');
    if (!(await this.#waitUntilOnline(false))) throw new Error(BRIDGE_SERVICE_TEXT.stillRunning);
  }

  async #waitUntilOnline(wanted: boolean): Promise<boolean> {
    const hasArrived = async (): Promise<true | null> =>
      ((await this.#options.probe()).state === 'online') === wanted ? true : null;
    return (await this.#poll(BRIDGE_SERVICE_LIMIT.answerPolls, hasArrived)) === true;
  }

  /**
   * Nothing tells the panel when the command is pasted, so it asks until a Bridge knows the secret. An old
   * Bridge that still runs knows it too, so then the wait goes on until the new one is there.
   */
  async #waitForCommand(): Promise<void> {
    const { commandPollIntervalMs, commandWaitMs } = BRIDGE_SERVICE_LIMIT;
    const secret = await this.#writePairingRequest();
    await this.#options.copyCommand();
    let isPaired = false;
    const isFinished = await this.#poll(
      commandWaitMs / commandPollIntervalMs,
      async () => {
        if (this.#isCancelled) return true;

        const token = isPaired ? null : await this.#options.requestToken(secret);
        if (token !== null) this.#options.saveToken(token);

        isPaired ||= token !== null;
        return isPaired && !(await this.#detect()).isOutdated ? true : null;
      },
      commandPollIntervalMs,
    );
    if (!isFinished) throw new Error(BRIDGE_SERVICE_TEXT.commandTimedOut);
  }

  async #writePairingRequest(): Promise<string> {
    const secret = createPairingSecret();
    this.#options.writeFile(this.#options.files.pairingFile, await pairingRequestFor(secret));
    return secret;
  }

  async #runApp(app: string): Promise<void> {
    const { files, openApp, writeFile, readResult } = this.#options;
    const { resultFile } = files.apps;
    writeFile(resultFile, SETUP_RESULT.pending);
    const opening: { failure?: Error } = {};
    // Not awaited: the system may report it as opened only once it has finished.
    openApp(app).catch((error: unknown) => {
      opening.failure = new Error(errorMessage(error, BRIDGE_SERVICE_TEXT.appNotOpened));
    });

    let polls = 0;
    const isFinished = await this.#poll(BRIDGE_SERVICE_LIMIT.appFinishPolls, async () => {
      if (opening.failure) throw opening.failure;

      polls += 1;
      const result = await readResult();
      if (result === SETUP_RESULT.failed) throw new Error(BRIDGE_SERVICE_TEXT.appFailed);

      if (result === SETUP_RESULT.pending && polls >= BRIDGE_SERVICE_LIMIT.appStartPolls) {
        // On Linux this also keeps a late answer to Logseq's question from starting it after all.
        writeFile(resultFile, SETUP_RESULT.failed);
        throw new Error(BRIDGE_SERVICE_TEXT.appNotStarted);
      }

      return result === SETUP_RESULT.ok ? true : null;
    });
    if (!isFinished) throw new Error(BRIDGE_SERVICE_TEXT.appTimedOut);
  }

  /** The first answer that is not null, or null after `attempts` tries. */
  async #poll<Answer>(
    attempts: number,
    ask: () => Promise<Answer | null>,
    intervalMs: number = BRIDGE_SERVICE_LIMIT.pollIntervalMs,
  ): Promise<Answer | null> {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      await this.#options.wait(intervalMs);
      const answer = await ask();
      if (answer !== null) return answer;
    }

    return null;
  }
}
