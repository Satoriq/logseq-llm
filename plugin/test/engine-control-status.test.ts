import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CodexStatus, ProviderInfo } from '../src/contracts/plugin-contracts.ts';
import type { StatusMessage, StatusTone } from '../src/shared/dom/status-line.ts';
import {
  codexChoices,
  codexStateFromSettings,
  codexSummary,
  connectedBridgeRuntimes,
  isPickedCodexSource,
  nativeModelStatus,
  noticeAfterAction,
  shouldOfferCodexInstall,
} from '../src/chat/engine-control-status.ts';

function provider(id: string, name: string, modelNames: readonly string[] = []): ProviderInfo {
  return {
    id,
    label: name,
    locality: 'local',
    models: modelNames.map((modelName) => ({ id: modelName, label: modelName, efforts: ['auto'] })),
  };
}

const EXTENSION_PATH = '/Applications/Fixture.app/codex';
const CLI_PATH = '/usr/local/bin/codex';

function codex(overrides: Partial<CodexStatus> = {}): CodexStatus {
  return {
    source: 'extension',
    picked: false,
    path: EXTENSION_PATH,
    extension: { path: EXTENSION_PATH, version: '26.5.1' },
    cli: { path: CLI_PATH },
    install: [],
    ...overrides,
  };
}

test('the browser-local model status names the chosen model or the default one', () => {
  assert.deepEqual(nativeModelStatus('ready', 'Qwen3.5 0.8B'), {
    status: 'Ready',
    detail: 'Qwen3.5 0.8B is loaded in this Logseq session.',
  });
  assert.equal(
    nativeModelStatus('preparing').detail,
    'Downloading or preparing the default browser-local model in the browser worker.',
  );
  assert.equal(nativeModelStatus('not-prepared').status, 'Not loaded');
  assert.deepEqual(nativeModelStatus('unavailable', 'Qwen3.5 0.8B'), {
    status: 'Unavailable',
    detail: 'Browser-local Hugging Face is unavailable for this graph.',
  });
});

test('a connected Bridge reports its version, up to three Ollama models, and its CLI programs', () => {
  const runtimes = connectedBridgeRuntimes({
    version: '0.28.101',
    providers: [
      { ...provider('claude', 'Claude'), executablePath: '/bin/claude' },
      provider('Ollama', 'Ollama', ['a', 'b', 'c', 'd']),
      provider('codex', 'Codex'),
    ],
  });
  assert.equal(
    runtimes.bridge.detail,
    'Bridge 0.28.101 is available. Its Ollama and CLI models appear in the same Model menu.',
  );
  assert.deepEqual(runtimes.ollama, { status: 'Connected', detail: '4 local models via Bridge: a · b · c.' });
  assert.deepEqual(runtimes.claude, { status: 'Unknown', detail: 'Claude Code CLI · /bin/claude' });
});

test('a connected Bridge without Ollama or CLI providers says what it did not report', () => {
  const runtimes = connectedBridgeRuntimes({ providers: [provider('openai', 'OpenAI')] });
  assert.match(runtimes.bridge.detail, /^Bridge running is available\./);
  assert.deepEqual(runtimes.ollama, {
    status: 'Unavailable',
    detail: 'Bridge did not report a usable Ollama connection.',
  });
  assert.deepEqual(runtimes.claude, { status: 'Unavailable', detail: 'Bridge did not report Claude Code.' });
});

test('an Ollama connection with one or no models uses the right wording', () => {
  assert.equal(
    connectedBridgeRuntimes({ providers: [provider('ollama', 'Ollama', ['gemma4:12b'])] }).ollama.detail,
    '1 local model via Bridge: gemma4:12b.',
  );
  assert.equal(
    connectedBridgeRuntimes({ providers: [provider('ollama', 'Ollama')] }).ollama.detail,
    '0 local models via Bridge.',
  );
});

test('the Codex summary separates checking, an older Bridge, a missing program, and the running source', () => {
  assert.equal(codexSummary({ kind: 'checking' }).status, 'Checking');
  assert.equal(codexSummary(codexStateFromSettings({})).status, 'Unknown');
  assert.deepEqual(codexSummary({ kind: 'reported', status: codex({ source: 'cli', path: null }) }), {
    status: 'Program missing',
    detail: 'Codex is set up but its program is missing: no standalone Codex CLI was found.',
    isMissing: true,
  });
  assert.deepEqual(codexSummary({ kind: 'reported', status: codex({ picked: true }) }), {
    status: 'Sign-in unknown',
    detail: `Your choice: ${EXTENSION_PATH}`,
  });
  assert.equal(codexSummary({ kind: 'reported', status: codex() }).detail, `Picked automatically: ${EXTENSION_PATH}`);
});

/** "source: label / note / title" lines, with the found and selected flags, keep the expected wording in one array. */
function choiceLines(status: CodexStatus): string[] {
  return codexChoices(status).map(
    (choice) =>
      `${choice.source}: ${choice.label} / ${choice.note} / ${choice.title}` +
      `${choice.isFound ? '' : ' (missing)'}${choice.isSelected ? ' (selected)' : ''}`,
  );
}

test('the Codex choices show which program exists, its version, and which one runs', () => {
  assert.deepEqual(choiceLines(codex({ cli: null })), [
    `extension: ChatGPT extension / Found, 26.5.1 / Run ${EXTENSION_PATH} (selected)`,
    'cli: Standalone CLI / Not found / No standalone cli on this computer (missing)',
  ]);
  assert.deepEqual(choiceLines(codex({ source: 'cli', extension: { path: EXTENSION_PATH } })), [
    `extension: ChatGPT extension / Found / Run ${EXTENSION_PATH}`,
    `cli: Standalone CLI / Found / Run ${CLI_PATH} (selected)`,
  ]);
});

test('the CLI install commands appear only when the CLI is missing and wanted or nothing runs', () => {
  assert.equal(shouldOfferCodexInstall(codex({ cli: null, source: 'cli', path: null })), true);
  assert.equal(shouldOfferCodexInstall(codex({ cli: null, path: null })), true);
  assert.equal(shouldOfferCodexInstall(codex({ cli: null })), false);
  assert.equal(shouldOfferCodexInstall(codex({ source: 'cli', path: CLI_PATH })), false);
});

test('picking the explicitly chosen Codex source again is a no-op, but confirming an automatic pick is not', () => {
  assert.equal(isPickedCodexSource({ kind: 'reported', status: codex({ picked: true }) }, 'extension'), true);
  assert.equal(isPickedCodexSource({ kind: 'reported', status: codex() }, 'extension'), false);
  assert.equal(isPickedCodexSource({ kind: 'reported', status: codex({ picked: true }) }, 'cli'), false);
  assert.equal(isPickedCodexSource({ kind: 'unreported' }, 'cli'), false);
});

test('Bridge settings without Codex information mean an older Bridge', () => {
  assert.deepEqual(codexStateFromSettings(null), { kind: 'unreported' });
  assert.deepEqual(codexStateFromSettings({ codex: codex() }), { kind: 'reported', status: codex() });
});

test('an action result survives the status reload unless the Bridge then stops answering', () => {
  const notice = (text: string, tone: StatusTone): StatusMessage => ({ text, tone });
  const finished = notice('Restart Bridge finished.', 'neutral');
  const failed = notice('Could not restart model: a chat is still running', 'bad');
  const offline = notice('Could not refresh Bridge status: timeout', 'bad');
  assert.deepEqual(noticeAfterAction(finished, null), finished);
  assert.deepEqual(noticeAfterAction(finished, offline), offline);
  assert.deepEqual(noticeAfterAction(failed, offline), failed);
});

test('ChatGPT login and bundled CLI are identified separately', () => {
  const path = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
  const status = codex({
    login: 'chatgpt',
    source: 'cli',
    path,
    cli: { path, version: '0.178.0-alpha.5', appVersion: '26.1212.41730' },
  });
  assert.equal(codexSummary({ kind: 'reported', status }).status, 'Signed in · ChatGPT');
  assert.equal(codexChoices(status)[0]?.label, 'ChatGPT app');
  assert.equal(codexChoices(status)[0]?.note, 'App 26.1212.41730 · Codex 0.178.0-alpha.5');
});

test('cached Claude aliases do not imply a working connection', () => {
  const claude = { ...provider('claude', 'Claude'), catalogError: 'Check failed' };
  const result = connectedBridgeRuntimes({ providers: [claude] });
  assert.equal(result.claude.status, 'Unknown');
  assert.match(result.claude.detail, /Check failed/);
});

test('Claude native launcher identifies the standalone version', () => {
  const claude = {
    ...provider('claude', 'Claude'),
    executablePath: '/bin/claude',
    resolvedExecutable: '/home/.local/share/claude/versions/2.1.317',
  };
  assert.equal(
    connectedBridgeRuntimes({ providers: [claude] }).claude.detail,
    'Standalone Claude Code 2.1.317 · /bin/claude',
  );
});
