import type { DataPaths } from '../configuration/bridge-configuration/index.ts';
import { loadOrCreateTokens } from '../security/token-authentication/index.ts';
import { defaultServiceDeps } from './background-service/default-dependencies.ts';
import { createServiceController, runService } from './background-service/index.ts';
import type { ServiceDeps } from './background-service/index.ts';
import type { ServicePlatform } from './background-service/types.ts';
import { createAgentController, defaultAgentDeps, runAgent } from './login-agent/index.ts';
import type { AgentController } from './login-agent/index.ts';

type AgentPlace = { paths: DataPaths; port: number };

const SERVICE_PLATFORMS: ReadonlySet<string> = new Set<ServicePlatform>(['linux', 'win32']);

function isServicePlatform(platform: string): platform is ServicePlatform {
  return SERVICE_PLATFORMS.has(platform);
}

function serviceDeps(platform: ServicePlatform, { paths, port }: AgentPlace): ServiceDeps {
  const readToken = async (): Promise<string> => (await loadOrCreateTokens(paths.tokens)).plugin;
  return defaultServiceDeps({ platform, logDir: paths.logs, port, readToken });
}

/** What starts the Bridge at login here: launchd on macOS, `background-service` on Linux and Windows. */
export function agentControllerFor(place: AgentPlace, platform: string = process.platform): AgentController {
  if (isServicePlatform(platform)) return createServiceController(serviceDeps(platform, place));

  const { paths, port } = place;
  return createAgentController(defaultAgentDeps({ dataDir: paths.root, logDir: paths.logs, port }));
}

export function runAgentCommandFor(
  command: string,
  place: AgentPlace,
  platform: string = process.platform,
): Promise<boolean> {
  if (isServicePlatform(platform)) return runService(command, serviceDeps(platform, place));

  const { paths, port } = place;
  return runAgent(command, defaultAgentDeps({ dataDir: paths.root, logDir: paths.logs, port }));
}
