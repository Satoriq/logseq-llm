import type { AgentControlAction, AgentController } from '../login-agent/types.ts';
import { SYSTEMD_UNIT } from './linux-service-files.ts';
import { currentRegistration, register, registerAutostart, unregister } from './registration.ts';
import type { Registration, ServiceDeps, ServiceStatus } from './types.ts';

export type { ServiceDeps } from './types.ts';

/**
 * The Bridge as a background program on Linux and Windows; macOS has `login-agent`. Every step has a fallback,
 * because these systems differ so much: systemd, else the desktop's autostart folder, else it just runs until
 * you log out. `docs/HANDOFF.md` says which parts were tried on a real machine.
 */

const POLL_MS = 500;
const STOP_WAIT_MS = 10_000;
/** A virus scanner may read every file on the first start. */
const START_WAIT_MS = 30_000;
/** The HTTP reply has to leave before this Bridge stops. */
const HANDOVER_DELAY_MS = 600;

const REGISTERED_AS: Readonly<Record<Registration, string>> = {
  systemd: `starts at every login, through systemd (${SYSTEMD_UNIT})`,
  autostart: 'starts at every login, through your desktop’s autostart folder',
  startup: 'starts at every sign-in, through your Startup folder',
  none: 'does not start at login',
};

async function waitForHealth(dependencies: ServiceDeps, wanted: boolean, limitMs: number): Promise<boolean> {
  for (let waited = 0; waited < limitMs; waited += POLL_MS) {
    if ((await dependencies.health()) === wanted) return true;

    await dependencies.sleep(POLL_MS);
  }

  return (await dependencies.health()) === wanted;
}

async function stopBridge(dependencies: ServiceDeps): Promise<boolean> {
  if ((await currentRegistration(dependencies)) === 'systemd') await dependencies.systemctl(['stop', SYSTEMD_UNIT]);
  if (await dependencies.health()) await dependencies.stopRunning();

  return waitForHealth(dependencies, false, STOP_WAIT_MS);
}

/** A unit that systemd accepts but cannot run is given up for the autostart folder. */
async function startBridge(dependencies: ServiceDeps, registration: Registration): Promise<Registration | null> {
  if (registration === 'systemd') {
    const isStarted = (await dependencies.systemctl(['restart', SYSTEMD_UNIT])).ok;
    if (isStarted && (await waitForHealth(dependencies, true, START_WAIT_MS))) return registration;

    dependencies.out('agent: systemd could not run the Bridge; using the autostart folder instead.');
    await dependencies.systemctl(['stop', SYSTEMD_UNIT]);
    return startBridge(dependencies, await registerAutostart(dependencies));
  }

  await dependencies.launch();
  return (await waitForHealth(dependencies, true, START_WAIT_MS)) ? registration : null;
}

function reportStart(dependencies: ServiceDeps, registration: Registration | null): boolean {
  const { port, logFile, out } = dependencies;

  if (registration === null) {
    out(`agent: the Bridge did not answer on port ${port}. Its log: ${logFile}`);
    return false;
  }

  out(`agent: the Bridge runs on port ${port} and ${REGISTERED_AS[registration]}.`);
  return true;
}

async function installService(dependencies: ServiceDeps): Promise<boolean> {
  if (!(await stopBridge(dependencies))) {
    dependencies.out(
      `agent: the old Bridge on port ${dependencies.port} does not stop. Log out and in again, then repeat this.`,
    );
    return false;
  }

  return reportStart(dependencies, await startBridge(dependencies, await register(dependencies)));
}

async function restartService(dependencies: ServiceDeps): Promise<boolean> {
  await stopBridge(dependencies);
  return reportStart(dependencies, await startBridge(dependencies, await currentRegistration(dependencies)));
}

async function uninstallService(dependencies: ServiceDeps): Promise<boolean> {
  const hasStopped = await stopBridge(dependencies);
  await unregister(dependencies);
  dependencies.out(
    hasStopped
      ? 'agent: removed. Your chats and settings were kept.'
      : 'agent: removed from login, but the running Bridge does not stop. It ends when you log out.',
  );
  return true;
}

/** What the login files call: they cannot hide a window or write a log, so this starts the Bridge properly. */
async function startService(dependencies: ServiceDeps): Promise<boolean> {
  if (!(await dependencies.health())) await dependencies.launch();

  return true;
}

async function reportService(dependencies: ServiceDeps): Promise<boolean> {
  const registration = await currentRegistration(dependencies);
  const isHealthy = await dependencies.health();
  dependencies.out(`agent: ${REGISTERED_AS[registration]}`);
  dependencies.out(`bridge: ${isHealthy ? 'answering' : 'not answering'} on port ${dependencies.port}`);
  dependencies.out(`log: ${dependencies.logFile}`);
  return registration !== 'none' && isHealthy;
}

const SERVICE_COMMANDS: ReadonlyMap<string, (dependencies: ServiceDeps) => Promise<boolean>> = new Map([
  ['install', installService],
  ['uninstall', uninstallService],
  ['restart', restartService],
  ['start', startService],
  ['status', reportService],
]);

export async function runService(command: string, dependencies: ServiceDeps): Promise<boolean> {
  const run = SERVICE_COMMANDS.get(command);

  if (!run) {
    dependencies.out(`usage: agent ${[...SERVICE_COMMANDS.keys()].join(' | ')}`);
    return false;
  }

  return run(dependencies);
}

async function serviceStatus(dependencies: ServiceDeps): Promise<ServiceStatus> {
  return {
    supported: true,
    installed: (await currentRegistration(dependencies)) !== 'none',
    loaded: dependencies.isService,
    state: null,
    pid: process.pid,
    lastExit: null,
    bridgeHealthy: true,
  };
}

/** A new Bridge waits for the port, and this one gives it up. */
async function handOver(dependencies: ServiceDeps): Promise<void> {
  const isSystemd = (await currentRegistration(dependencies)) === 'systemd';
  // Without waiting: systemd stops this process as part of the restart.
  const isRestarting = isSystemd && (await dependencies.systemctl(['restart', '--no-block', SYSTEMD_UNIT])).ok;
  if (!isRestarting) await dependencies.launch();

  dependencies.stopSelf();
}

/** Fixed, panel-safe actions on this Bridge itself. No paths or arguments come from the panel. */
export function createServiceController(dependencies: ServiceDeps): AgentController {
  const afterReply = async (message: string, work: () => Promise<void> | void): Promise<AgentControlAction> => {
    const run = async (): Promise<void> => {
      await dependencies.sleep(HANDOVER_DELAY_MS);
      await work();
    };

    run().catch((error: unknown) => dependencies.out(`agent: ${(error as Error).message}`));
    return { status: await serviceStatus(dependencies), scheduled: true, message };
  };

  return {
    status: () => serviceStatus(dependencies),
    install: async () => {
      if ((await register(dependencies)) === 'none') throw new Error('The start at login could not be set up.');

      return afterReply('The Bridge was installed and is restarting.', () => handOver(dependencies));
    },
    restart: () => afterReply('The Bridge is restarting.', () => handOver(dependencies)),
    stop: () => afterReply('The Bridge is stopping.', () => dependencies.stopSelf()),
    uninstall: async () => {
      await unregister(dependencies);
      return afterReply('The Bridge was uninstalled and is stopping.', () => dependencies.stopSelf());
    },
  };
}
