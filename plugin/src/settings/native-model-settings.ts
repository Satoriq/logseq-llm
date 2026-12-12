const SETTINGS_PAGE = 'cp__plugins-settings-inner';
const NATIVE_MODELS_KEY = 'headingNativeQwen';

export type NativeModelState = 'idle' | 'working' | 'ready' | 'error';
export type NativeModelPhase = 'download' | 'prepare' | 'index' | 'ready';
export type NativeModelTaskStatus = { state: NativeModelState; phase: NativeModelPhase; detail: string };
export type NativeModelStatus = { chat: NativeModelTaskStatus; rag: NativeModelTaskStatus };

/** One chat model in the install list. */
export type LocalModelInfo = { id: string; label: string; note: string; bytes: number };
/** Where a model is: not on this Mac, fully downloaded, or on its way in or out. */
export type LocalModelState =
  | { state: 'missing' | 'installed' | 'removing' }
  | { state: 'partial'; bytes: number }
  | { state: 'installing'; bytes: number }
  | { state: 'error'; detail: string };

export type NativeModelSettingsOptions = {
  subscribe: (listener: (status: NativeModelStatus) => void) => () => void;
  buildRag: () => Promise<void>;
  reinstallRag: () => Promise<void>;
  models: readonly LocalModelInfo[];
  subscribeModels: (listener: (states: ReadonlyMap<string, LocalModelState>) => void) => () => void;
  install: (id: string) => void;
  cancel: (id: string) => void;
  remove: (id: string) => void;
};

function createElement<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tag);
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function buttonLabel(task: NativeModelTaskStatus): string {
  if (task.state === 'working') {
    if (task.phase === 'download') return 'Loading embedding…';
    if (task.phase === 'prepare') return 'Preparing embedding…';
    return 'Building the index…';
  }
  if (task.state === 'ready') return 'Rebuild the index';
  if (task.state === 'error') return 'Retry';
  return 'Download & build the index';
}

function modelCard(doc: Document, title: string, run: () => Promise<void>, reinstall: () => Promise<void>, about?: string): { root: HTMLElement; render: (task: NativeModelTaskStatus) => void } {
  const root = createElement(doc, 'section', 'lsai-native-model-card');
  const label = createElement(doc, 'div', 'lsai-privacy-label', title);
  const explanation = about ? createElement(doc, 'p', 'lsai-native-model-about', about) : null;
  const steps = createElement(doc, 'div', 'lsai-native-model-steps');
  const phases: NativeModelPhase[] = ['download', 'prepare', 'index'];
  const labels: Record<NativeModelPhase, string> = { download: 'Load', prepare: 'Prepare', index: 'Build index', ready: 'Ready' };
  const stepElements = phases.map((phase, index) => createElement(doc, 'span', 'lsai-native-model-step', `${index + 1}. ${labels[phase]}`));
  steps.append(...stepElements);
  const status = createElement(doc, 'div', 'lsai-native-model-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  // Keep this node permanently mounted. `textContent = …` replaces its child
  // node on each download tick, which makes the surrounding Logseq settings
  // observer see a child-list mutation and visibly repaint the whole card.
  const statusText = doc.createTextNode('');
  status.append(statusText);
  const action = createElement(doc, 'button', 'lsai-write-btn lsai-write-yes') as HTMLButtonElement;
  action.type = 'button';
  action.addEventListener('click', () => { void run(); });
  const reinstallAction = createElement(doc, 'button', 'lsai-write-btn') as HTMLButtonElement;
  reinstallAction.type = 'button';
  reinstallAction.textContent = 'Reinstall & rebuild';
  reinstallAction.title = 'Remove this plugin’s cached embedding files, download them again, then rebuild this graph’s search index.';
  reinstallAction.addEventListener('click', () => { void reinstall(); });
  const actions = createElement(doc, 'div', 'lsai-native-model-actions');
  actions.append(action, reinstallAction);
  root.append(label, ...(explanation ? [explanation] : []), steps, status, actions);
  let previous: NativeModelTaskStatus | null = null;
  return {
    root,
    render: (task) => {
      if (previous?.detail !== task.detail) statusText.data = task.detail;
      if (previous?.state !== task.state) status.dataset.state = task.state;
      if (previous?.state !== task.state || previous?.phase !== task.phase) {
        for (let index = 0; index < stepElements.length; index += 1) {
          const step = stepElements[index]!;
          const phase = phases[index]!;
          step.classList.toggle('is-active', task.state === 'working' && task.phase === phase);
          step.classList.toggle('is-complete', task.state === 'ready' || phases.indexOf(task.phase) > index);
        }
      }
      const label = buttonLabel(task);
      if (action.textContent !== label) action.textContent = label;
      if (action.disabled !== (task.state === 'working')) action.disabled = task.state === 'working';
      if (reinstallAction.disabled !== (task.state === 'working')) reinstallAction.disabled = task.state === 'working';
      previous = task;
    },
  };
}

export function formatBytes(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

/**
 * The chat models as a checklist: ticking one downloads it (each file checked
 * against its pinned SHA-256), unticking one asks, then deletes its files.
 * Only ticked models appear in the chat Model menu.
 */
function modelChecklist(doc: Document, options: NativeModelSettingsOptions): { root: HTMLElement; render: (states: ReadonlyMap<string, LocalModelState>) => void } {
  const root = createElement(doc, 'section', 'lsai-native-model-card lsai-local-models');
  root.append(
    createElement(doc, 'div', 'lsai-privacy-label', 'Chat models on this Mac'),
    createElement(doc, 'div', 'lsai-native-model-hint', 'Tick the models you want in the chat Model menu. Each downloads once from Hugging Face, is checked against its pinned fingerprint, and then works offline. Untick one to delete its files.'),
  );
  const rows = options.models.map((model) => {
    const row = createElement(doc, 'div', 'lsai-local-model');
    const box = createElement(doc, 'input', 'lsai-local-model-box') as HTMLInputElement;
    box.type = 'checkbox';
    box.id = `lsai-local-model-${model.id.replace(/[^a-z0-9]+/giu, '-')}`;
    const label = createElement(doc, 'label', 'lsai-local-model-name', model.label);
    label.htmlFor = box.id;
    const meta = createElement(doc, 'span', 'lsai-local-model-meta', `${formatBytes(model.bytes)} · ${model.note}`);
    const status = createElement(doc, 'span', 'lsai-local-model-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const statusText = doc.createTextNode('');
    status.append(statusText);
    const actions = createElement(doc, 'span', 'lsai-local-model-actions');
    const button = (text: string, className: string, run: () => void): HTMLButtonElement => {
      const element = createElement(doc, 'button', className, text) as HTMLButtonElement;
      element.type = 'button';
      element.addEventListener('click', run);
      return element;
    };
    let confirming = false;
    let current: LocalModelState = { state: 'missing' };
    const cancel = button('Cancel', 'lsai-write-btn', () => options.cancel(model.id));
    const confirmRemove = button(`Delete ${formatBytes(model.bytes)}`, 'lsai-write-btn lsai-write-no', () => {
      confirming = false;
      options.remove(model.id);
    });
    const keep = button('Keep', 'lsai-write-btn', () => {
      confirming = false;
      paint(current);
    });
    box.addEventListener('change', () => {
      if (box.checked) {
        options.install(model.id);
        return;
      }
      // Deleting is a download to redo, so it asks first.
      box.checked = true;
      confirming = true;
      paint(current);
    });
    const paint = (state: LocalModelState): void => {
      current = state;
      const busy = state.state === 'installing' || state.state === 'removing';
      box.checked = state.state === 'installed' || state.state === 'installing' || confirming;
      box.disabled = busy || confirming;
      status.dataset.state = state.state;
      const text = state.state === 'installing'
        ? `Downloading… ${Math.floor((state.bytes / Math.max(1, model.bytes)) * 100)}% of ${formatBytes(model.bytes)}`
        : state.state === 'removing'
          ? 'Deleting…'
          : state.state === 'installed'
            ? (confirming ? 'Delete its files? You can download it again later.' : 'Installed')
            : state.state === 'partial'
              ? `Partly downloaded (${formatBytes(state.bytes)}). Tick to finish.`
              : state.state === 'error'
                ? state.detail
                : '';
      if (statusText.data !== text) statusText.data = text;
      actions.replaceChildren(...(state.state === 'installing' ? [cancel] : confirming ? [confirmRemove, keep] : []));
    };
    row.append(box, label, meta, status, actions);
    return { id: model.id, row, paint };
  });
  root.append(...rows.map((entry) => entry.row));
  return {
    root,
    render: (states) => {
      for (const entry of rows) entry.paint(states.get(entry.id) ?? { state: 'missing' });
    },
  };
}

function createNativeModelSettings(doc: Document, options: NativeModelSettingsOptions): HTMLElement {
  const root = createElement(doc, 'div', 'desc-item lsai-native-models');
  const chat = modelChecklist(doc, options);
  const rag = modelCard(
    doc,
    'Note search · Qwen3-Embedding-0.6B',
    options.buildRag,
    options.reinstallRag,
    'Search by meaning (RAG). A small embedding model runs on this Mac and turns each block into a vector: a list of numbers where similar meanings sit close together, so "burnout" also finds "exhausted at work". The vectors form a vector database that Logseq keeps in its plugin storage on this Mac (~/.logseq/storages/logseq-ai-panel), one per graph. It is not in your notes and holds no note text: each hit is re-read from the graph and checked against your privacy rules before a model sees it. Every chat model, Claude and Codex included, searches it with search_knowledge.',
  );
  root.append(chat.root, rag.root);
  const stopModels = options.subscribeModels((states) => chat.render(states));
  const stopStatus = options.subscribe((current) => rag.render(current.rag));
  // Text updates remove/replace child nodes too. DOMNodeRemoved bubbles from
  // those edits, so using it here unsubscribed the card while it was visible.
  nativeModelSettingCleanup.set(root, () => {
    stopModels();
    stopStatus();
  });
  return root;
}

const nativeModelSettingCleanup = new WeakMap<HTMLElement, () => void>();

function removeNativeModelSettings(doc: Document): void {
  const mounted = doc.querySelector<HTMLElement>('.lsai-native-models');
  if (!mounted) return;
  nativeModelSettingCleanup.get(mounted)?.();
  nativeModelSettingCleanup.delete(mounted);
  mounted.remove();
}

/** Mounts active native-model actions below their static Logseq settings heading. */
export function watchNativeModelSettings(doc: Document, options: NativeModelSettingsOptions): () => void {
  const mount = (): void => {
    const heading = doc.querySelector(`.${SETTINGS_PAGE} [data-key="${NATIVE_MODELS_KEY}"]`);
    const mounted = doc.querySelector<HTMLElement>('.lsai-native-models');
    if (!heading) {
      removeNativeModelSettings(doc);
      return;
    }
    if (mounted === heading.nextElementSibling) return;
    removeNativeModelSettings(doc);
    heading.after(createNativeModelSettings(doc, options));
  };
  let scheduled = false;
  const win = doc.defaultView ?? window;
  const observer = new MutationObserver(() => {
    if (scheduled || doc.getElementsByClassName(SETTINGS_PAGE).length === 0) return;
    scheduled = true;
    win.requestAnimationFrame(() => {
      scheduled = false;
      mount();
    });
  });
  observer.observe(doc.body, { childList: true, subtree: true });
  mount();
  return () => {
    observer.disconnect();
    removeNativeModelSettings(doc);
  };
}
