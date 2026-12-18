import { environmentValue } from './process-environment.ts';

/**
 * Logseq's own program can run the Bridge, so nobody has to install Node: Electron acts as plain Node while
 * this variable is set (Logseq's CLI works the same way). Every program file that starts the Bridge later,
 * such as the login agent or an app's MCP entry, has to set it again.
 */
export const RUN_AS_NODE_VARIABLE = 'ELECTRON_RUN_AS_NODE';

/** What a program that starts this Bridge with the same runtime must add to its environment. */
export function runtimeEnvironment(versions: NodeJS.ProcessVersions = process.versions): Record<string, string> {
  return versions.electron === undefined ? {} : { [RUN_AS_NODE_VARIABLE]: '1' };
}

/**
 * The program to start this Bridge with again. Logseq's AppImage for Linux runs from a folder that exists only
 * while it runs, so there the AppImage itself is the program.
 */
export function runtimeProgram(
  versions: NodeJS.ProcessVersions = process.versions,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const appImage = versions.electron === undefined ? undefined : environmentValue('APPIMAGE', environment);
  return appImage ?? process.execPath;
}

/** The variable has done its work once the Bridge runs. Other Electron apps it starts must not inherit it. */
export function forgetRunAsNode(environment: NodeJS.ProcessEnv = process.env): void {
  Reflect.deleteProperty(environment, RUN_AS_NODE_VARIABLE);
}
