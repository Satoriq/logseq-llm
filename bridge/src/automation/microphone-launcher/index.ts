import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  DockChange,
  MicrophoneLauncherControl,
  MicrophoneLauncherDeps,
  MicrophoneLauncherResult,
  ScriptRun,
} from './types.ts';

export type {
  DockChange,
  MicrophoneLauncherControl,
  MicrophoneLauncherResult,
  MicrophoneLauncherStatus,
} from './types.ts';

/** A runtime asset beside `bin/`, staged with the Bridge into the plugin. */
export const MICROPHONE_LAUNCHER_SCRIPT = fileURLToPath(
  new URL('../../../scripts/make-logseq-launcher-macos.sh', import.meta.url),
);
const LAUNCHER_APP = join('Applications', 'Logseq + Mic.app');
/** osacompile, codesign and the Dock restart take a few seconds; anything longer is stuck. */
const SCRIPT_TIMEOUT_MS = 60_000;
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const RESULT_LINE = /^result dock=(replaced|added|already|skipped) app=(.+)$/u;

/** Reads the script's last line: `result dock=<change> app=<path>`. */
export function parseLauncherResult(out: string): MicrophoneLauncherResult | null {
  const lastLine = out.trimEnd().split('\n').at(-1) ?? '';
  const match = RESULT_LINE.exec(lastLine);
  if (!match?.[1] || !match[2]) return null;

  return { dock: match[1] as DockChange, app: match[2] };
}

/** Only HOME (where the app and the Dock settings live) and the system tools' folders. */
export function launcherEnvironment(home: string): Record<string, string> {
  return Object.fromEntries([
    ['HOME', home],
    ['PATH', SYSTEM_PATH],
  ]);
}

function lastLineOf(text: string): string {
  return text.trimEnd().split('\n').at(-1) ?? '';
}

/**
 * Builds "Logseq + Mic", the macOS launcher that lets Logseq use the microphone, and puts it in the Dock in
 * Logseq's place. Logseq's signature lacks the microphone entitlement, so Logseq opened from the Dock records
 * only silence; started by the launcher, it records under the launcher's permission. The Bridge itself can't
 * start Logseq that way: Node is signed without the entitlement too.
 *
 * Runs only the script shipped beside `bin/`, with fixed arguments, through bash without a shell, and with a
 * minimal environment. It never touches Logseq.app.
 */
export function createMicrophoneLauncher(dependencies: MicrophoneLauncherDeps): MicrophoneLauncherControl {
  const supported = dependencies.platform === 'darwin';
  let running: Promise<MicrophoneLauncherResult> | null = null;

  const build = async (): Promise<MicrophoneLauncherResult> => {
    if (!supported) throw new Error('Logseq + Mic is for macOS only.');

    if (!(await dependencies.exists(dependencies.script))) {
      throw new Error('This Bridge was installed without the Logseq + Mic script.');
    }

    const run = await dependencies.runBash(
      [dependencies.script, '--no-reveal'],
      launcherEnvironment(dependencies.home),
    );
    if (!run.ok) throw new Error(lastLineOf(run.stderr) || 'Building Logseq + Mic failed.');

    const result = parseLauncherResult(run.stdout);
    if (!result) throw new Error('Building Logseq + Mic gave no result.');

    return result;
  };

  return {
    status: async () => ({
      supported,
      installed: supported && (await dependencies.exists(join(dependencies.home, LAUNCHER_APP))),
    }),
    // Two clicks in a row share one build, so the Dock is never edited twice at once.
    install: () => {
      running ??= build().finally(() => {
        running = null;
      });
      return running;
    },
  };
}

function realRunBash(args: string[], environment: Record<string, string>): Promise<ScriptRun> {
  return new Promise((resolve) => {
    execFile(
      '/bin/bash',
      args,
      { shell: false, timeout: SCRIPT_TIMEOUT_MS, encoding: 'utf8', env: environment },
      (error, stdout, stderr) => {
        resolve({ ok: !error, stdout, stderr: stderr || (error?.message ?? '') });
      },
    );
  });
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export function defaultMicrophoneLauncherDeps(): MicrophoneLauncherDeps {
  return {
    platform: process.platform,
    home: homedir(),
    script: MICROPHONE_LAUNCHER_SCRIPT,
    exists: fileExists,
    runBash: realRunBash,
  };
}
