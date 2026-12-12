import type { PluginEngineChatClient } from '../app/plugin-engine-chat-client';
import type { CodexSource, CodexStatus, ProviderInfo } from '../contracts/plugin-contracts';
import type { BridgeClient } from '../transport/bridge-client/index';

export type EngineControlOptions = {
  doc: Document;
  host: HTMLElement;
  current: string;
  nativeQwen?: PluginEngineChatClient;
  nativeModel?: string;
  nativeModelLabel?: string;
  bridge: BridgeClient | null;
  /** Reloads the Model menu after the Bridge starts running a different program. */
  onProvidersChanged?: () => void;
};

const CODEX_SOURCE_LABEL: Record<CodexSource, string> = { extension: 'ChatGPT extension', cli: 'Standalone CLI' };

type EngineRow = { name: string; status: string; detail: string; action?: { label: string; run: () => Promise<void> } };

function nativeModelStatus(client: PluginEngineChatClient | undefined, model: string | undefined, label: string | undefined): Pick<EngineRow, 'status' | 'detail'> {
  const modelLabel = label ?? 'the default browser-local model';
  const status = client?.nativeQwenStatus(model) ?? 'unavailable';
  if (status === 'ready') return { status: 'Ready', detail: `${modelLabel} is loaded in this Logseq session.` };
  if (status === 'preparing') return { status: 'Preparing', detail: `Downloading or preparing ${modelLabel} in the browser worker.` };
  if (status === 'not-prepared') return { status: 'Not loaded', detail: `Choose ${modelLabel} in the Model menu to download it on first use.` };
  return { status: 'Unavailable', detail: 'Browser-local Hugging Face is unavailable for this graph.' };
}

function providerById(providers: readonly ProviderInfo[], id: string): ProviderInfo | undefined {
  return providers.find((provider) => provider.id.toLowerCase() === id);
}

/** A compact control surface for runtimes; it never changes the selected chat provider. */
export function openEngineControlDialog(options: EngineControlOptions): void {
  options.host.querySelector('.lsai-engine-modal-wrap')?.remove();
  const { doc } = options;
  const create = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const opener = doc.activeElement as HTMLElement | null;
  const wrapper = create('div', 'lsai-modal-wrap lsai-engine-modal-wrap');
  const dialog = create('div', 'lsai-modal lsai-engine-modal');
  dialog.tabIndex = -1;
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', 'Engine status and controls');
  const header = create('div', 'lsai-modal-head');
  const closeButton = create('button', 'lsai-icon', '×');
  closeButton.type = 'button';
  closeButton.title = 'Close engine controls';
  header.append(create('strong', undefined, 'Engine'), closeButton);
  const body = create('div', 'lsai-modal-body lsai-engine-body');
  const actions = create('div', 'lsai-actions lsai-modal-actions');
  dialog.append(header, body, actions);
  wrapper.append(dialog);

  let closed = false;
  let busy = false;
  let bridgeDetail = options.bridge ? 'Checking…' : 'Bridge is not configured for this plugin.';
  let bridgeStatus = options.bridge ? 'Checking' : 'Not configured';
  let ollamaDetail = options.bridge ? 'Checking through Bridge…' : 'Requires a configured Bridge.';
  let ollamaStatus = options.bridge ? 'Checking' : 'Not configured';
  let cliDetail = options.bridge ? 'Checking through Bridge…' : 'Requires a configured Bridge.';
  let cliStatus = options.bridge ? 'Checking' : 'Not configured';
  let codex: CodexStatus | null = null;
  let codexChecked = false;
  let notice = '';

  const close = (): void => {
    closed = true;
    wrapper.remove();
    opener?.focus();
  };
  closeButton.addEventListener('click', close);
  wrapper.addEventListener('pointerdown', (event) => {
    if (event.target === wrapper) close();
  });
  wrapper.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  });

  const button = (label: string, title: string, run: () => void, primary = false): HTMLButtonElement => {
    const control = create('button', primary ? 'lsai-primary' : 'lsai-btn2', label);
    control.type = 'button';
    control.title = title;
    control.disabled = busy;
    control.addEventListener('click', run);
    return control;
  };

  /** Codex: which of the two programs runs, what was found, and how to get the CLI. */
  const codexSection = (): HTMLElement | null => {
    if (!options.bridge) return null;
    const element = create('section', 'lsai-engine-row lsai-engine-codex');
    const words = create('div', 'lsai-engine-words');
    element.append(words);
    if (!codex) {
      words.append(create('strong', undefined, 'Codex'), create('span', 'lsai-engine-status', codexChecked ? 'Unknown' : 'Checking'), create('div', 'lsai-hint', codexChecked ? 'This Bridge does not say where Codex comes from. Restart it after updating.' : 'Checking through Bridge…'));
      return element;
    }
    const status = codex;
    const sourceLabel = CODEX_SOURCE_LABEL[status.source];
    const detail = status.path
      ? `${status.picked ? 'Your choice' : 'Picked automatically'}: ${status.path}`
      : `Codex is set up but its program is missing: no ${status.source === 'extension' ? 'ChatGPT extension' : 'standalone Codex CLI'} was found.`;
    words.append(create('strong', undefined, 'Codex'), create('span', status.path ? 'lsai-engine-status' : 'lsai-engine-status lsai-bad', status.path ? sourceLabel : 'Program missing'), create('div', 'lsai-hint', detail));
    const choices = create('div', 'lsai-engine-choices');
    choices.setAttribute('role', 'radiogroup');
    choices.setAttribute('aria-label', 'Which Codex the Bridge runs');
    for (const source of ['extension', 'cli'] as const) {
      const found = status[source];
      const choice = create('button', 'lsai-engine-choice');
      choice.type = 'button';
      choice.setAttribute('role', 'radio');
      choice.setAttribute('aria-checked', String(status.source === source));
      choice.disabled = busy;
      const note = found ? (source === 'extension' && status.extension?.version ? `Found, ${status.extension.version}` : 'Found') : 'Not found';
      choice.title = found ? `Run ${found.path}` : `No ${CODEX_SOURCE_LABEL[source].toLowerCase()} on this Mac`;
      choice.append(create('span', 'lsai-engine-choice-label', CODEX_SOURCE_LABEL[source]), create('span', found ? 'lsai-engine-choice-note' : 'lsai-engine-choice-note lsai-bad', note));
      choice.addEventListener('click', () => void pickCodex(source));
      choices.append(choice);
    }
    element.append(choices);
    // The CLI keeps one path across updates. Offer it when it's missing and it's wanted or nothing works.
    if (!status.cli && (status.source === 'cli' || !status.path)) {
      const install = create('div', 'lsai-engine-install');
      install.append(create('div', 'lsai-hint', 'No standalone Codex CLI was found. To install it, run one of these in Terminal, then press Refresh status:'));
      for (const command of status.install) {
        const line = create('div', 'lsai-engine-command');
        const code = create('code', 'lsai-code', command);
        const copy = create('button', 'lsai-btn2 lsai-engine-copy', 'Copy');
        copy.type = 'button';
        copy.title = `Copy “${command}”`;
        copy.addEventListener('click', () => {
          void doc.defaultView?.navigator.clipboard?.writeText(command).then(() => {
            copy.textContent = 'Copied';
            setTimeout(() => (copy.textContent = 'Copy'), 1200);
          });
        });
        line.append(code, copy);
        install.append(line);
      }
      element.append(install);
    }
    return element;
  };

  const draw = (): void => {
    if (closed) return;
    const native = nativeModelStatus(options.nativeQwen, options.nativeModel, options.nativeModelLabel);
    const rows: EngineRow[] = [
      {
        name: 'Browser-local Hugging Face',
        ...native,
        ...(options.nativeQwen === undefined
          ? {}
          : { action: { label: native.status === 'Preparing' ? 'Preparing…' : 'Restart model', run: async () => options.nativeQwen?.restartNativeQwen(options.nativeModel) } }),
      },
      {
        name: 'Ollama connection',
        status: ollamaStatus,
        detail: ollamaDetail,
      },
      {
        name: 'Bridge service',
        status: bridgeStatus,
        detail: bridgeDetail,
        ...(options.bridge === null ? {} : { action: { label: 'Restart Bridge', run: async () => restartBridge() } }),
      },
      { name: 'Bridge CLI', status: cliStatus, detail: cliDetail },
    ];
    body.replaceChildren(
      create('div', 'lsai-engine-summary', `Current chat engine: ${options.current}. Pick any available model from the single Model menu; this panel only shows engine status and controls.`),
      ...rows.map((row) => {
        const element = create('section', 'lsai-engine-row');
        const words = create('div', 'lsai-engine-words');
        words.append(create('strong', undefined, row.name), create('span', 'lsai-engine-status', row.status), create('div', 'lsai-hint', row.detail));
        element.append(words);
        if (row.action) element.append(button(row.action.label, `${row.name}: ${row.action.label}`, () => void run(row.action!)));
        return element;
      }),
      ...[codexSection()].filter((element): element is HTMLElement => element !== null),
      ...(notice === '' ? [] : [create('div', notice.startsWith('Could not') ? 'lsai-hint lsai-bad' : 'lsai-hint', notice)]),
    );
    actions.replaceChildren(button('Refresh status', 'Check all available engine connections again', () => void refresh()));
  };

  const refresh = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    notice = '';
    draw();
    try {
      const bridge = options.bridge;
      if (!bridge) return;
      const [health, providers, settings] = await Promise.all([bridge.health(3_000), bridge.providers(), bridge.settings().catch(() => null)]);
      codex = settings?.codex ?? null;
      codexChecked = true;
      bridgeStatus = 'Connected';
      bridgeDetail = `Bridge ${health.version ?? 'running'} is available. Its Ollama and CLI models appear in the same Model menu.`;
      const ollama = providerById(providers, 'ollama');
      ollamaStatus = ollama ? 'Connected' : 'Unavailable';
      const names = ollama?.models.slice(0, 3).map((model) => model.label || model.id).join(' · ') ?? '';
      ollamaDetail = ollama
        ? `${ollama.models.length} local model${ollama.models.length === 1 ? '' : 's'} via Bridge${names === '' ? '.' : `: ${names}.`}`
        : 'Bridge did not report a usable Ollama connection.';
      const cli = providers.filter((provider) => /claude|codex/iu.test(provider.id));
      cliStatus = cli.length > 0 ? 'Connected' : 'Unavailable';
      cliDetail = cli.length > 0 ? cli.map((provider) => provider.label).join(' · ') : 'Bridge did not report Claude Code or Codex CLI.';
    } catch (error) {
      bridgeStatus = 'Offline';
      bridgeDetail = 'Bridge did not answer its health check.';
      ollamaStatus = 'Unknown';
      ollamaDetail = 'Bridge is offline, so Ollama cannot be checked here.';
      cliStatus = 'Unknown';
      cliDetail = 'Bridge is offline, so CLI services cannot be checked here.';
      notice = `Could not refresh Bridge status: ${error instanceof Error ? error.message : 'unknown error'}`;
    } finally {
      busy = false;
      draw();
    }
  };

  const run = async (action: { label: string; run: () => Promise<void> }): Promise<void> => {
    if (busy) return;
    busy = true;
    notice = `${action.label}…`;
    draw();
    try {
      await action.run();
      notice = `${action.label} finished.`;
    } catch (error) {
      notice = `Could not ${action.label.toLowerCase()}: ${error instanceof Error ? error.message : 'unknown error'}`;
    } finally {
      busy = false;
      await refresh();
    }
  };

  const pickCodex = async (source: CodexSource): Promise<void> => {
    const bridge = options.bridge;
    if (!bridge || busy || codex?.source === source && codex.picked) return;
    busy = true;
    notice = '';
    draw();
    let switched = false;
    try {
      codex = (await bridge.saveCodexSource(source)).codex ?? codex;
      switched = true;
      options.onProvidersChanged?.();
    } catch (error) {
      notice = `Could not switch Codex: ${error instanceof Error ? error.message : 'unknown error'}`;
    } finally {
      busy = false;
      // A refresh clears the notice, so a failed switch only redraws to keep its message.
      if (switched) await refresh();
      else draw();
    }
  };

  const restartBridge = async (): Promise<void> => {
    const bridge = options.bridge;
    if (!bridge) throw new Error('Bridge is not configured.');
    await bridge.agentAction('restart');
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 500));
      try {
        await bridge.health(1_000);
        return;
      } catch {
        // The status refresh below explains a slow or failed restart.
      }
    }
  };

  options.host.append(wrapper);
  dialog.focus();
  void refresh();
}
