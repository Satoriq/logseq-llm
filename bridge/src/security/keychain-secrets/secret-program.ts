import { spawn } from 'node:child_process';
import type { SecurityResult } from './types.ts';

export type SecretProgramRun = {
  file: string;
  args: readonly string[];
  /** Where a secret goes in: never as an argument, which other programs can see. */
  input: string;
  timeoutMs: number;
};

/** Runs one of the system's own password programs. A missing or stuck one is an ordinary failure. */
export function runSecretProgram({ file, args, input, timeoutMs }: SecretProgramRun): Promise<SecurityResult> {
  return new Promise((resolve) => {
    const child = spawn(file, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';

    const finish = (ok: boolean): void => {
      clearTimeout(timer);
      resolve({ ok, out: ok ? out : '' });
    };

    const timer = setTimeout(() => {
      child.kill();
      finish(false);
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
    });
    child.once('error', () => finish(false));
    child.once('close', (exitCode) => finish(exitCode === 0));
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}
