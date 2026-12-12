import type { BridgeAgentStatus } from '../contracts/plugin-contracts';
import type { BridgeClient } from '../transport/bridge-client/index';
import type { BridgeSetupCommands } from '../app/bridge-setup';
import type { BridgeProbe } from '../app/logseq-bridge-client';

type Reachability = 'checking' | 'online' | 'offline' | 'needs-token' | 'unsupported' | 'invalid-url';

export type BridgeControlOptions = {
  doc: Document;
  host: HTMLElement;
  bridge: BridgeClient | null;
  /** The exact, copyable scripts in this installed plugin folder. */
  setup: BridgeSetupCommands;
  /** Minimal unauthenticated health check, used before a Bridge token is configured. */
  probe: () => Promise<BridgeProbe>;
  openPluginSettings: () => void;
  /** Lets the open chat refresh its connection/version after the bridge comes back. */
  onReconnected?: () => void;
};

/**
 * A small, intentionally narrow control surface for the local bridge. A Logseq plugin cannot
 * launch arbitrary local processes itself, so it gives the user a copyable, OS-specific script.
 * It probes the harmless health endpoint first, so a missing token never looks like a missing
 * Bridge or prompts someone to reinstall a service that is already running.
 */
export function openBridgeControlDialog(options: BridgeControlOptions): void {
  options.host.querySelector('.lsai-bridge-modal-wrap')?.remove();
  const { doc, bridge } = options;
  const create = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const opener = doc.activeElement as HTMLElement | null;
  const wrapper = create('div', 'lsai-modal-wrap lsai-bridge-modal-wrap');
  const dialog = create('div', 'lsai-modal lsai-bridge-modal');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', 'Bridge controls');
  dialog.tabIndex = -1;
  const header = create('div', 'lsai-modal-head');
  const title = create('strong', undefined, 'Bridge');
  const closeButton = create('button', 'lsai-icon', '×');
  closeButton.type = 'button';
  closeButton.title = 'Close bridge controls';
  header.append(title, closeButton);
  const body = create('div', 'lsai-modal-body lsai-bridge-body');
  const actions = create('div', 'lsai-actions lsai-modal-actions');
  dialog.append(header, body, actions);
  wrapper.appendChild(dialog);

  let closed = false;
  let reachability: Reachability = 'checking';
  let status: BridgeAgentStatus | null = null;
  let probeState: BridgeProbe | null = null;
  let notice = '';
  let busy = false;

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
  const openSettings = (): void => {
    close();
    options.openPluginSettings();
  };

  const button = (className: string, text: string, hint: string, run: () => void): HTMLButtonElement => {
    const control = create('button', className, text);
    control.type = 'button';
    control.title = hint;
    control.disabled = busy;
    control.addEventListener('click', run);
    return control;
  };

  const copy = async (value: string, done: string): Promise<void> => {
    try {
      const clipboard = doc.defaultView?.navigator.clipboard;
      if (!clipboard) throw new Error('clipboard unavailable');
      await clipboard.writeText(value);
      notice = done;
    } catch {
      notice = 'Select and copy the command shown above.';
    }
    draw();
  };

  const command = (value: string): HTMLElement => create('code', 'lsai-bridge-command', value);
  const fact = (label: string, value: string): HTMLElement => {
    const row = create('div', 'lsai-bridge-fact');
    row.append(create('span', 'lsai-bridge-fact-label', label), create('span', 'lsai-bridge-fact-value', value));
    return row;
  };
  const note = (text: string, className = 'lsai-hint'): HTMLElement => create('div', className, text);
  const setupCommand = (kind: 'install' | 'uninstall'): string | null => options.setup[kind];
  const probe = async (): Promise<BridgeProbe> => {
    try {
      return await options.probe();
    } catch {
      // This is a best-effort, unauthenticated convenience check. A failed probe must still
      // leave the recovery command available rather than strand the dialog in "Checking".
      return { state: 'offline', url: null };
    }
  };
  const setupCopyButton = (kind: 'install' | 'uninstall', label?: string): HTMLButtonElement | null => {
    const value = setupCommand(kind);
    if (!value) return null;
    const fallback = kind === 'install' ? 'Copy setup command' : 'Copy uninstall command';
    return button('lsai-btn2', label ?? fallback, `Copy the ${kind} command for ${options.setup.terminal}`, () => void copy(value, `${kind === 'install' ? 'Setup' : 'Uninstall'} command copied.`));
  };
  type SetupPurpose = 'setup' | 'repair' | 'autostart' | 'token';
  const setupCommands = (purpose: SetupPurpose | null): HTMLElement[] => {
    const rows: HTMLElement[] = [];
    const install = setupCommand('install');
    const uninstall = setupCommand('uninstall');
    const instructions: Record<SetupPurpose, string> = {
      setup: `Paste this into ${options.setup.terminal}. It finds the bundled Bridge, checks for Node 26+, installs a user-only runtime if needed, starts the Bridge, and sets it to start at login.`,
      repair: `Paste this into ${options.setup.terminal} to start the Bridge now and repair its start-at-login service. It keeps local chats, settings, and RAG data.`,
      autostart: `Paste this into ${options.setup.terminal} to make this running Bridge start at login. It also checks that the bundled Node runtime is usable.`,
      token: `Need the token again? Paste this into ${options.setup.terminal}. It repairs the existing service if needed and prints the token; it keeps local chats, settings, and RAG data.`,
    };
    if (purpose && install) {
      rows.push(note(instructions[purpose]), command(install));
    } else if (purpose && options.setup.reason) {
      rows.push(note(options.setup.reason, 'lsai-hint lsai-bad'));
    }
    if (uninstall) {
      rows.push(note('To stop the Bridge and remove its start-at-login registration (local chats, settings, and RAG data stay on this computer):'), command(uninstall));
    }
    return rows;
  };

  const drawOffline = (configured: boolean): void => {
    body.replaceChildren();
    body.append(
      create('div', 'lsai-bridge-summary', configured ? 'Bridge is configured but not reachable.' : 'Bridge is not running.'),
      note(
        configured
          ? 'Run the repair command below. It starts the Bridge now and repairs its start-at-login service.'
          : 'Run the setup command below. It starts the Bridge now and makes it start at login.',
      ),
      ...setupCommands(configured ? 'repair' : 'setup'),
    );
    if (!configured) {
      body.append(
        note('When setup finishes, it prints a Bridge token. Paste that token into this plugin’s settings, then reopen this panel.'),
      );
    }
    if (notice) body.append(note(notice, notice.startsWith('Could not') ? 'lsai-hint lsai-bad' : 'lsai-hint'));
    const controls = [setupCopyButton('install', configured ? 'Copy repair command' : 'Copy setup command'), setupCopyButton('uninstall')].filter((control): control is HTMLButtonElement => control !== null);
    controls.push(button('lsai-primary', 'Open plugin settings', 'Open Logseq plugin settings to paste the bridge token', openSettings));
    actions.replaceChildren(...controls);
  };

  const drawInvalidUrl = (): void => {
    body.replaceChildren(
      create('div', 'lsai-bridge-summary', 'Bridge connection is not configured yet.'),
      note('Set a local Bridge URL in plugin settings, then refresh this panel. The normal address is http://127.0.0.1:47615.'),
      ...setupCommands('setup'),
      ...(notice ? [note(notice, 'lsai-hint lsai-bad')] : []),
    );
    const controls = [setupCopyButton('install', 'Copy setup command'), setupCopyButton('uninstall')].filter((control): control is HTMLButtonElement => control !== null);
    controls.push(button('lsai-primary', 'Open plugin settings', 'Open Logseq plugin settings', openSettings));
    actions.replaceChildren(...controls);
  };

  const drawTokenRequired = (): void => {
    body.replaceChildren(
      create('div', 'lsai-bridge-summary', 'Bridge is already running, but this plugin is not connected to it yet.'),
      (() => {
        const facts = create('div', 'lsai-bridge-facts');
        facts.append(fact('Bridge', 'Running'), ...(probeState?.url ? [fact('Address', probeState.url)] : []));
        return facts;
      })(),
      note('Do not install it again. Open plugin settings and paste the Bridge token that setup printed.'),
      ...setupCommands('token'),
      ...(notice ? [note(notice, 'lsai-hint')] : []),
    );
    const controls = [setupCopyButton('install', 'Copy repair/token command'), setupCopyButton('uninstall')].filter((control): control is HTMLButtonElement => control !== null);
    controls.push(button('lsai-primary', 'Open plugin settings', 'Open Logseq plugin settings to paste the bridge token', openSettings));
    actions.replaceChildren(...controls);
  };

  const drawOnline = (agent: BridgeAgentStatus): void => {
    body.replaceChildren();
    const managed = agent.supported && agent.installed && agent.loaded && agent.bridgeHealthy;
    const service = agent.loaded ? (agent.state ? `Running · ${agent.state}` : 'Running') : agent.installed ? 'Installed, not running' : 'Manual session';
    body.append(
      create(
        'div',
        'lsai-bridge-summary',
        managed
          ? 'Bridge is running and will start at login.'
          : agent.supported && agent.installed
            ? 'Bridge is reachable, but its login service is not running.'
            : agent.supported
              ? 'Bridge is running manually; it will not start automatically at login yet.'
              : 'Bridge is running. Its login-service status is not available from this Bridge version on this operating system.',
      ),
      (() => {
        const facts = create('div', 'lsai-bridge-facts');
        facts.append(
          fact('Launch at login', agent.supported ? (agent.installed ? 'Installed' : 'Not installed') : 'Check with setup script'),
          fact('Service', service),
          ...(agent.pid === null ? [] : [fact('Process', String(agent.pid))]),
          ...(agent.lastExit === null ? [] : [fact('Last exit', agent.lastExit)]),
        );
        return facts;
      })(),
      ...(!managed ? setupCommands(agent.supported && !agent.installed ? 'autostart' : 'repair') : setupCommands(null)),
      ...(notice ? [note(notice, notice.startsWith('Could not') ? 'lsai-hint lsai-bad' : 'lsai-hint')] : []),
    );

    const controls: HTMLButtonElement[] = [
      button('lsai-btn2', 'Refresh', 'Check the bridge and launcher status again', () => void refresh()),
    ];
    const uninstall = setupCopyButton('uninstall');
    if (uninstall) controls.push(uninstall);
    if (agent.supported) {
      if (agent.loaded) controls.push(button('lsai-primary', 'Restart bridge', 'Restart the local bridge now', () => void runAction('restart')));
      else controls.push(button('lsai-primary', 'Install at login', 'Install the local launch-at-login bridge service', () => void runAction('install')));
    }
    const setup = setupCopyButton('install', agent.supported && !agent.installed ? 'Copy start-at-login command' : 'Copy repair command');
    if (!managed && setup) controls.push(setup);
    actions.replaceChildren(...controls);
  };

  const drawUnsupported = (): void => {
    body.replaceChildren(
      create('div', 'lsai-bridge-summary', 'Bridge is running, but this version cannot report in-chat service controls.'),
      note('No installation is needed to keep using it. Use the repair command only if you want to update or repair its start-at-login service.'),
      ...setupCommands('repair'),
      ...(notice ? [note(notice, 'lsai-hint')] : []),
    );
    const controls = [setupCopyButton('install', 'Copy repair command'), setupCopyButton('uninstall')].filter((control): control is HTMLButtonElement => control !== null);
    controls.push(button('lsai-primary', 'Open plugin settings', 'Open Logseq plugin settings', openSettings));
    actions.replaceChildren(...controls);
  };

  const draw = (): void => {
    if (closed) return;
    if (reachability === 'invalid-url') return drawInvalidUrl();
    if (reachability === 'offline') return drawOffline(bridge !== null);
    if (reachability === 'needs-token') return drawTokenRequired();
    if (reachability === 'unsupported') return drawUnsupported();
    if (reachability === 'checking') {
      body.replaceChildren(create('div', 'lsai-bridge-summary', 'Checking bridge status…'));
      actions.replaceChildren(
        button('lsai-btn2', 'Open plugin settings', 'Open Logseq plugin settings', openSettings),
      );
      return;
    }
    if (status) drawOnline(status);
  };

  const refresh = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    reachability = 'checking';
    notice = '';
    draw();
    try {
      if (!bridge) {
        probeState = await probe();
        reachability = probeState.state === 'online' ? 'needs-token' : probeState.state === 'invalid-url' ? 'invalid-url' : 'offline';
      } else {
        status = await bridge.agentStatus();
        reachability = 'online';
      }
    } catch (error) {
      status = null;
      const code = (error as { status?: unknown }).status;
      probeState = await probe();
      if (probeState.state !== 'online') {
        reachability = probeState.state === 'invalid-url' ? 'invalid-url' : 'offline';
        notice = `Could not reach the bridge: ${(error as Error).message}`;
      } else if (code === 404) {
        reachability = 'unsupported';
        notice = 'The running bridge does not have the control endpoint yet.';
      } else {
        reachability = 'needs-token';
        notice = code === 401 || code === 403 ? 'The saved Bridge token needs to be checked.' : 'The Bridge is running, but this plugin could not authenticate with it.';
      }
    } finally {
      busy = false;
      draw();
    }
  };

  const waitForReconnect = async (): Promise<void> => {
    if (!bridge) return;
    for (let attempt = 1; attempt <= 16 && !closed; attempt++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 600));
      try {
        await bridge.health();
        status = await bridge.agentStatus();
        reachability = 'online';
        notice = 'Bridge is back online.';
        options.onReconnected?.();
        return;
      } catch {
        notice = `Waiting for the bridge to reconnect… (${attempt}/16)`;
        draw();
      }
    }
    if (!closed) {
      reachability = 'offline';
      notice = 'Bridge is still starting. Use the install command below if it does not reconnect.';
    }
  };

  const runAction = async (action: 'install' | 'restart'): Promise<void> => {
    if (!bridge || busy) return;
    if (action === 'install') {
      const accepted = doc.defaultView?.confirm('Install Logseq AI’s local launch-at-login service? It starts only this bridge at login.') ?? false;
      if (!accepted) return;
    }
    busy = true;
    notice = action === 'install' ? 'Installing launch at login…' : 'Restarting bridge…';
    draw();
    try {
      const result = await bridge.agentAction(action, action === 'install');
      status = result.status;
      reachability = 'online';
      notice = result.message;
      draw();
      if (result.scheduled) await waitForReconnect();
    } catch (error) {
      notice = `Could not ${action === 'install' ? 'install launch at login' : 'restart the bridge'}: ${(error as Error).message}`;
    } finally {
      busy = false;
      draw();
    }
  };

  options.host.appendChild(wrapper);
  dialog.focus();
  draw();
  if (bridge) void refresh();
}
