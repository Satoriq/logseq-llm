import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import { toMilliseconds } from '../../../../core/src/shared/units.ts';
import { log } from '../../observability/bridge-logger/index.ts';
import type { ActiveTurn, ApiWatchdog, RunningTurn } from './types.ts';

const API_TIMEOUT_WARNING_MS = toMilliseconds({ minutes: 30 });
const DEFAULT_API_TIMEOUT_MS = toMilliseconds({ minutes: 60 });
const TIME_LIMIT_NOTICE = 'This API reply reached its safety time limit and was stopped to prevent an accidental loop.';

export type TimeoutWarning = { turnId: string; elapsedMs: number; remainingMs: number; timeoutMs: number };

export type ApiWatchdogDependencies = {
  /** Reads the configurable safety limit. Absent means the default. */
  timeoutMs: (() => Promise<number>) | undefined;
  isActive: (chatId: string, active: ActiveTurn) => boolean;
};

/** Warn during a long paid turn. A hard deadline and Continue are opt-in. */
export class ApiWatchdogs {
  readonly #dependencies: ApiWatchdogDependencies;
  /** Only API turns that have a deadline are in here. */
  readonly #watchdogs = new WeakMap<ActiveTurn, ApiWatchdog>();

  constructor(dependencies: ApiWatchdogDependencies) {
    this.#dependencies = dependencies;
  }

  async arm(turn: RunningTurn): Promise<void> {
    const { active, chatId } = turn;
    const timeoutMs = turn.limits.apiTimeMinutes
      ? toMilliseconds({ minutes: turn.limits.apiTimeMinutes })
      : await this.#configuredTimeoutMs();
    // The turn might have been cancelled while its persisted setting was read.
    if (!this.#dependencies.isActive(chatId, active) || active.controller.signal.aborted) return;

    const startedAt = Date.now();
    const deadlineAt = startedAt + timeoutMs;
    const remainingMs = deadlineAt - Date.now();

    const ifWaiting = (action: () => void) => (): void => {
      const isWaiting = this.#dependencies.isActive(chatId, active) && !watchdog.continued && !watchdog.timedOut;
      if (isWaiting) action();
    };

    const warn = ifWaiting(() => {
      if (!turn.limits.stopAtApiTimeout) return;

      watchdog.warned = true;
      turn.events.append(BRIDGE_EVENT.turnTimeoutWarning, timing(watchdog), active.turnId);
    });
    const stop: () => void = ifWaiting(() => {
      if (!turn.limits.stopAtApiTimeout) {
        const message =
          'Paid API timeout reached. The same request is still running and may incur charges. Use Stop to cancel or change Limits and timeouts.';
        turn.events.append(BRIDGE_EVENT.notice, { message, code: 'provider.timeout' }, active.turnId);
        watchdog.deadlineTimer = setTimeout(stop, timeoutMs);
        return;
      }

      watchdog.timedOut = true;
      turn.events.append(BRIDGE_EVENT.notice, { message: TIME_LIMIT_NOTICE, code: 'provider.timeout' }, active.turnId);
      active.controller.abort();
    });
    const watchdog: ApiWatchdog = {
      startedAt,
      deadlineAt,
      warningTimer: setTimeout(warn, Math.max(0, remainingMs - API_TIMEOUT_WARNING_MS)),
      deadlineTimer: setTimeout(stop, Math.max(0, remainingMs)),
      warned: false,
      continued: false,
      timedOut: false,
    };
    this.#watchdogs.set(active, watchdog);
  }

  async #configuredTimeoutMs(): Promise<number> {
    try {
      const configured = await this.#dependencies.timeoutMs?.();
      if (configured !== undefined && Number.isFinite(configured) && configured > 0) return configured;
    } catch {
      // A settings read must never stop an otherwise valid API turn. The default stays safe.
      log.warn('could not read API timeout; using default');
    }

    return DEFAULT_API_TIMEOUT_MS;
  }

  /** Why the bridge or the user stopped this turn, or undefined when nothing did. */
  interruption(active: ActiveTurn): 'timeout' | 'cancelled' | undefined {
    if (this.#watchdogs.get(active)?.timedOut) return 'timeout';

    return active.controller.signal.aborted ? 'cancelled' : undefined;
  }

  clear(active: ActiveTurn): void {
    const watchdog = this.#watchdogs.get(active);
    if (watchdog) clearTimers(watchdog);
  }

  /** Current warning state for a reconnecting panel. The event log alone cannot cover a late join. */
  warning(active: ActiveTurn): TimeoutWarning | undefined {
    const watchdog = this.#watchdogs.get(active);
    if (!watchdog || !watchdog.warned || watchdog.continued || watchdog.timedOut) return undefined;

    return { turnId: active.turnId, ...timing(watchdog) };
  }

  /** Turns the deadline off. Says whether it was still on, or null when there is nothing to continue. */
  continue(active: ActiveTurn): 'continued' | 'already-continued' | null {
    const watchdog = this.#watchdogs.get(active);
    if (!watchdog || watchdog.timedOut) return null;
    if (watchdog.continued) return 'already-continued';

    clearTimers(watchdog);
    watchdog.continued = true;
    return 'continued';
  }
}

function clearTimers(watchdog: ApiWatchdog): void {
  clearTimeout(watchdog.warningTimer);
  clearTimeout(watchdog.deadlineTimer);
}

function timing({ startedAt, deadlineAt }: ApiWatchdog): Omit<TimeoutWarning, 'turnId'> {
  return {
    elapsedMs: Math.max(0, Date.now() - startedAt),
    remainingMs: Math.max(0, deadlineAt - Date.now()),
    timeoutMs: Math.max(0, deadlineAt - startedAt),
  };
}
