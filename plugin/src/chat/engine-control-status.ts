import type { ExtraSource, ClaudeStatus } from '../../../core/src/contracts/bridge-api';
import type { CodexSource, CodexStatus, ProviderInfo } from '../contracts/plugin-contracts';
import type { StatusMessage } from '../shared/dom/status-line.ts';
import {
  CODEX_SOURCE_LABEL,
  CODEX_SOURCES,
  ENGINE_CONTROL_LIMIT,
  ENGINE_CONTROL_STATUS,
  ENGINE_CONTROL_TEXT,
} from './engine-control-dialog-constants.ts';

export type NativeModelState = 'unavailable' | 'not-prepared' | 'preparing' | 'ready';

/** One runtime's short status word and its explanation. */
export type RuntimeStatus = { status: string; detail: string; isMissing?: boolean };

/** The runtimes the Bridge serves, as the dialog last saw them. */
export type BridgeRuntimes = { bridge: RuntimeStatus; ollama: RuntimeStatus; claude: RuntimeStatus };

/** What the Bridge said about Codex: nothing yet, nothing at all (an older Bridge), or its status. */
export type CodexState = { kind: 'checking' } | { kind: 'unreported' } | { kind: 'reported'; status: CodexStatus };

export type CodexChoice = {
  source: CodexSource;
  label: string;
  note: string;
  title: string;
  isFound: boolean;
  isSelected: boolean;
};

const OLLAMA_PROVIDER_ID = 'ollama';

export const UNCONFIGURED_BRIDGE_RUNTIMES: BridgeRuntimes = {
  bridge: { status: ENGINE_CONTROL_STATUS.notConfigured, detail: ENGINE_CONTROL_TEXT.bridgeNotConfigured },
  ollama: { status: ENGINE_CONTROL_STATUS.notConfigured, detail: ENGINE_CONTROL_TEXT.requiresBridge },
  claude: { status: ENGINE_CONTROL_STATUS.notConfigured, detail: ENGINE_CONTROL_TEXT.requiresBridge },
};

export const CHECKING_BRIDGE_RUNTIMES: BridgeRuntimes = {
  bridge: { status: ENGINE_CONTROL_STATUS.checking, detail: ENGINE_CONTROL_TEXT.bridgeChecking },
  ollama: { status: ENGINE_CONTROL_STATUS.checking, detail: ENGINE_CONTROL_TEXT.viaBridgeChecking },
  claude: { status: ENGINE_CONTROL_STATUS.checking, detail: ENGINE_CONTROL_TEXT.viaBridgeChecking },
};

export const OFFLINE_BRIDGE_RUNTIMES: BridgeRuntimes = {
  bridge: { status: ENGINE_CONTROL_STATUS.offline, detail: ENGINE_CONTROL_TEXT.bridgeOffline },
  ollama: { status: ENGINE_CONTROL_STATUS.unknown, detail: ENGINE_CONTROL_TEXT.ollamaOffline },
  claude: { status: ENGINE_CONTROL_STATUS.unknown, detail: ENGINE_CONTROL_TEXT.cliOffline },
};

export function nativeModelStatus(
  state: NativeModelState,
  modelLabel: string = ENGINE_CONTROL_TEXT.defaultNativeModel,
): RuntimeStatus {
  switch (state) {
    case 'ready':
      return { status: ENGINE_CONTROL_STATUS.ready, detail: ENGINE_CONTROL_TEXT.nativeReady(modelLabel) };
    case 'preparing':
      return { status: ENGINE_CONTROL_STATUS.preparing, detail: ENGINE_CONTROL_TEXT.nativePreparing(modelLabel) };
    case 'not-prepared':
      return { status: ENGINE_CONTROL_STATUS.notLoaded, detail: ENGINE_CONTROL_TEXT.nativeNotLoaded };
    case 'unavailable':
      return { status: ENGINE_CONTROL_STATUS.unavailable, detail: ENGINE_CONTROL_TEXT.nativeUnavailable };
  }
}

function ollamaStatus(providers: readonly ProviderInfo[]): RuntimeStatus {
  const ollama = providers.find((provider) => provider.id.toLowerCase() === OLLAMA_PROVIDER_ID);
  if (!ollama) return { status: ENGINE_CONTROL_STATUS.unavailable, detail: ENGINE_CONTROL_TEXT.ollamaMissing };

  const names = ollama.models
    .slice(0, ENGINE_CONTROL_LIMIT.ollamaModelNamesShown)
    .map((model) => model.label || model.id)
    .join(ENGINE_CONTROL_TEXT.listSeparator);
  return {
    status: ENGINE_CONTROL_STATUS.connected,
    detail: ENGINE_CONTROL_TEXT.ollamaModels(ollama.models.length, names),
  };
}

function claudeStatus(providers: readonly ProviderInfo[]): RuntimeStatus {
  const claude = providers.find((provider) => provider.id === 'claude');
  if (!claude) return { status: ENGINE_CONTROL_STATUS.unavailable, detail: ENGINE_CONTROL_TEXT.claudeMissing };

  const target = claude.resolvedExecutable ?? claude.executablePath ?? '';
  const version = target.match(/\/claude\/versions\/([\w.-]+)$/u)?.[1];
  const source = version ? `Standalone Claude Code ${version}` : 'Claude Code CLI';
  return {
    status: ENGINE_CONTROL_STATUS.unknown,
    detail: [source, claude.executablePath, claude.catalogError]
      .filter(Boolean)
      .join(ENGINE_CONTROL_TEXT.listSeparator),
  };
}

export function claudeSummary(status: ClaudeStatus): RuntimeStatus {
  const active = status[status.source];
  if (!active) return { status: 'Unavailable', detail: 'Select an installed Claude source.', isMissing: true };
  const plan = status.plan ? ' · ' + status.plan.charAt(0).toUpperCase() + status.plan.slice(1) : '';
  const login = status.signedIn === null ? 'Sign-in unknown' : status.signedIn ? 'Signed in' + plan : 'Signed out';
  return { status: login, detail: active.path };
}

export function additionalSources(status: ClaudeStatus | CodexStatus): ExtraSource[] {
  return Object.keys(status).filter((key): key is ExtraSource => key.startsWith('extra-'));
}

function sourceLabel(status: CodexStatus, source: CodexSource): string {
  if (source !== 'cli' && source !== 'extension') return status[source]?.label ?? 'Other installation';
  if (source === 'extension' && status.extension?.label) return status.extension.label;
  return source === 'cli' && status.cli?.path.includes('/ChatGPT.app/Contents/Resources/codex-cli/')
    ? ENGINE_CONTROL_TEXT.chatGptApp
    : CODEX_SOURCE_LABEL[source];
}

/** The runtimes after a successful health check, from the Bridge's version and provider list. */
export function connectedBridgeRuntimes(report: {
  version?: string;
  providers: readonly ProviderInfo[];
}): BridgeRuntimes {
  return {
    bridge: {
      status: ENGINE_CONTROL_STATUS.connected,
      detail: ENGINE_CONTROL_TEXT.bridgeConnected(report.version ?? ENGINE_CONTROL_TEXT.bridgeRunningVersion),
    },
    ollama: ollamaStatus(report.providers),
    claude: claudeStatus(report.providers),
  };
}

export function codexStateFromSettings(settings: { codex?: CodexStatus } | null): CodexState {
  return settings?.codex ? { kind: 'reported', status: settings.codex } : { kind: 'unreported' };
}

/** Picking the source that is already the user's explicit choice changes nothing. */
export function isPickedCodexSource(codex: CodexState, source: CodexSource): boolean {
  return codex.kind === 'reported' && codex.status.source === source && codex.status.picked;
}

export function codexSummary(codex: CodexState): RuntimeStatus {
  if (codex.kind === 'checking') {
    return { status: ENGINE_CONTROL_STATUS.checking, detail: ENGINE_CONTROL_TEXT.viaBridgeChecking };
  }

  if (codex.kind === 'unreported') {
    return { status: ENGINE_CONTROL_STATUS.unknown, detail: ENGINE_CONTROL_TEXT.codexUnknownSource };
  }

  const { status } = codex;

  if (!status.path) {
    return {
      status: ENGINE_CONTROL_STATUS.programMissing,
      detail: ENGINE_CONTROL_TEXT.codexProgramMissing(status.source),
      isMissing: true,
    };
  }

  const detail = status.picked
    ? ENGINE_CONTROL_TEXT.codexPicked(status.path)
    : ENGINE_CONTROL_TEXT.codexPickedAutomatically(status.path);
  const labels = {
    chatgpt: 'Signed in · ChatGPT',
    'api-key': 'Signed in · API key',
    'signed-out': 'Signed out',
    unknown: 'Sign-in unknown',
  };
  return { status: labels[status.login ?? 'unknown'], detail };
}

function codexChoiceNote(status: CodexStatus, source: CodexSource): string {
  if (!status[source]) return ENGINE_CONTROL_TEXT.codexNotFound;

  const { version, appVersion } = status[source];
  if (source !== 'extension' && (version || appVersion)) {
    return [appVersion && `App ${appVersion}`, version && `Codex ${version}`].filter(Boolean).join(' · ');
  }
  return version ? ENGINE_CONTROL_TEXT.codexFoundVersion(version) : ENGINE_CONTROL_TEXT.codexFound;
}

export function codexChoices(status: CodexStatus): CodexChoice[] {
  const sources =
    sourceLabel(status, 'cli') === ENGINE_CONTROL_TEXT.chatGptApp ? [...CODEX_SOURCES].reverse() : CODEX_SOURCES;
  const keys = [...sources, ...additionalSources(status)];
  const priority = (key: CodexSource) => (!status[key] ? 2 : sourceLabel(status, key).includes(' app') ? 0 : 1);
  return keys
    .sort((a, b) => priority(a) - priority(b))
    .map((source) => {
      const found = status[source];
      return {
        source: source === 'cli' || source === 'extension' ? (status[source]?.id ?? source) : source,
        label: sourceLabel(status, source),
        note: codexChoiceNote(status, source),
        title: found ? ENGINE_CONTROL_TEXT.codexRun(found.path) : ENGINE_CONTROL_TEXT.codexAbsent(source),
        isFound: Boolean(found),
        isSelected: status.source === source,
      };
    });
}

/** The CLI keeps one path across updates: offer it when it is missing and either wanted or nothing works. */
export function shouldOfferCodexInstall(status: CodexStatus): boolean {
  return !status.cli && (status.source === 'cli' || !status.path);
}

/**
 * The notice after an action and the status reload that follows it. A failed action is the news; otherwise a
 * Bridge that stopped answering matters more than "finished".
 */
export function noticeAfterAction(outcome: StatusMessage, reloadFailure: StatusMessage | null): StatusMessage {
  if (outcome.tone === 'bad') return outcome;

  return reloadFailure ?? outcome;
}
