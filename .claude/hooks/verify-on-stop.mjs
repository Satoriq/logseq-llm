/**
 * Claude Code `Stop` hook: runs the root quality gates before Claude finishes, and sends failures back to it.
 *
 * - Skips the run when no file changed since the gates last passed, so a question-only turn costs nothing.
 * - Runs all three gates, not `npm run verify`, which stops at the first failure: Claude sees every error at once.
 * - Sends Claude back once per turn. If the gates still fail after that, the turn ends with a warning for the user,
 *   so errors that Claude can't fix (such as another session's half-finished edit) never cause a loop.
 */
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const PROJECT_ROOT = process.env.CLAUDE_PROJECT_DIR ?? resolve(import.meta.dirname, '../..');
const GATES = ['lint', 'format:check', 'typecheck'];
const DEPENDENCY_FOLDERS = ['node_modules', 'plugin/node_modules'];
const LAST_PASS_FILE = join(PROJECT_ROOT, 'node_modules/.cache/verify-on-stop/last-pass');
const MAX_GATE_OUTPUT_CHARS = 6_000;
const MAX_COMMAND_OUTPUT_BYTES = 64 * 1024 * 1024;

function finish(output) {
  if (output) process.stdout.write(JSON.stringify(output));
  process.exit(0);
}

/** Changes whenever a tracked or new file is edited, added or deleted. Git-ignored files don't count. */
function workingTreeFingerprint() {
  const listing = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    maxBuffer: MAX_COMMAND_OUTPUT_BYTES,
  });
  const hash = createHash('sha256');
  for (const path of listing.split('\0').filter(Boolean)) {
    const stats = statSync(join(PROJECT_ROOT, path), { throwIfNoEntry: false });
    hash.update(`${path}\0${stats ? `${stats.size}:${stats.mtimeMs}` : 'deleted'}\0`);
  }
  return hash.digest('hex');
}

function hasAlreadyPassed(fingerprint) {
  return existsSync(LAST_PASS_FILE) && readFileSync(LAST_PASS_FILE, 'utf8') === fingerprint;
}

function rememberPass(fingerprint) {
  mkdirSync(dirname(LAST_PASS_FILE), { recursive: true });
  writeFileSync(LAST_PASS_FILE, fingerprint);
}

function shorten(output, gate) {
  if (output.length <= MAX_GATE_OUTPUT_CHARS) return output;
  return `${output.slice(0, MAX_GATE_OUTPUT_CHARS)}\n… cut here. Run npm run ${gate} for the full list.`;
}

function runGate(gate) {
  return new Promise((resolveGate) => {
    const options = { cwd: PROJECT_ROOT, encoding: 'utf8', maxBuffer: MAX_COMMAND_OUTPUT_BYTES };
    execFile('npm', ['run', '--silent', gate], options, (error, stdout, stderr) => {
      const output = `${stdout}${stderr}`.trim() || (error?.message ?? '');
      resolveGate({ gate, hasFailed: error !== null, output: shorten(output, gate) });
    });
  });
}

function failureReport(failures) {
  return [
    'The quality gates fail. Fix the errors your changes caused, following docs/CODE-STANDARDS.md. Do not add lint',
    'suppressions. If an error is in code you did not touch, another session may be editing it: leave it and tell the user.',
    ...failures.map(({ gate, output }) => `\n## npm run ${gate}\n${output}`),
  ].join('\n');
}

const hookInput = JSON.parse(readFileSync(0, 'utf8') || '{}');

const missingFolder = DEPENDENCY_FOLDERS.find((folder) => !existsSync(join(PROJECT_ROOT, folder)));
if (missingFolder) finish({ systemMessage: `Quality gates skipped: ${missingFolder} is not installed.` });

const fingerprint = workingTreeFingerprint();
if (hasAlreadyPassed(fingerprint)) finish();

const failures = (await Promise.all(GATES.map(runGate))).filter(({ hasFailed }) => hasFailed);
if (failures.length === 0) {
  rememberPass(fingerprint);
  finish();
}

const failedGates = failures.map(({ gate }) => gate).join(', ');
if (hookInput.stop_hook_active) finish({ systemMessage: `Quality gates still fail: ${failedGates}. Run npm run verify.` });
finish({ decision: 'block', reason: failureReport(failures) });
