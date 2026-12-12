import { icon } from '../shared/icon-library/index.ts';
import { addPill, PRIVACY_KEY, PRIVACY_LEVELS, privateIsOff } from './plugin-settings-schema/index.ts';
import type { PrivacyLevel } from '../contracts/plugin-contracts.ts';
import type { PluginPrivacySnapshot, PluginPrivacySnapshotUpdater } from '../engine/privacy-store/index.ts';

const SETTINGS_PAGE = 'cp__plugins-settings-inner';

export type NativePrivacySettingsOptions = {
  activeGraph: () => Promise<string | null>;
  loadPolicy: (graph: string) => Promise<PluginPrivacySnapshot>;
  updatePolicy: (graph: string, update: PluginPrivacySnapshotUpdater) => Promise<PluginPrivacySnapshot>;
};

function createNativePrivacySettingsEditor(doc: Document, graph: string, options: NativePrivacySettingsOptions): HTMLElement {
  const createElement = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
    const element = doc.createElement(tag);
    element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const root = createElement('div', 'desc-item lsai-privacy');
  root.dataset.graph = graph;
  const status = createElement('div', 'lsai-privacy-hint', `Saved for the graph ${graph} in this plugin's storage on this Mac, not in your notes. Models never see these rules or banned words.`);
  const select = createElement('select', 'form-select lsai-privacy-level') as HTMLSelectElement;
  select.setAttribute('aria-label', 'Privacy level');
  const hint = createElement('div', 'lsai-privacy-hint');
  const ruleList = createElement('div', 'lsai-pills');
  const ruleInput = createElement('input', 'lsai-pill-input') as HTMLInputElement;
  ruleInput.placeholder = '#tag, page, property:: value or /regex/, then Enter';
  ruleInput.setAttribute('aria-label', 'Add a privacy rule');
  ruleInput.spellcheck = false;
  ruleList.append(ruleInput);
  const privacyNotice = createElement('div', 'lsai-privacy-hint');
  const bannedSection = createElement('div', 'lsai-writes lsai-banned');
  const bannedList = createElement('div', 'lsai-pills lsai-advanced-pills');
  const bannedInput = createElement('input', 'lsai-pill-input') as HTMLInputElement;
  bannedInput.placeholder = 'word, phrase or /regex/, then Enter';
  bannedInput.setAttribute('aria-label', 'Add a banned word, phrase or regular expression');
  bannedInput.spellcheck = false;
  bannedList.append(bannedInput);
  bannedSection.append(
    createElement('div', 'lsai-privacy-label', 'Banned words'),
    createElement('div', 'lsai-privacy-hint', 'Checked in every note result before it reaches a model. A matching result must be reviewed in chat.'),
    bannedList,
  );
  const staticSection = createElement('div', 'lsai-writes');
  const denyRules = createElement('textarea', 'form-control') as HTMLTextAreaElement;
  denyRules.rows = 3;
  denyRules.placeholder = 'One deny rule per line';
  denyRules.setAttribute('aria-label', 'Static deny rules');
  const allowRules = createElement('textarea', 'form-control') as HTMLTextAreaElement;
  allowRules.rows = 3;
  allowRules.placeholder = 'One allow rule per line';
  allowRules.setAttribute('aria-label', 'Static allow rules');
  const saveStatic = createElement('button', 'lsai-write-btn', 'Save static rules') as HTMLButtonElement;
  saveStatic.type = 'button';
  staticSection.append(
    createElement('div', 'lsai-privacy-label', 'Static rules'),
    createElement('div', 'lsai-privacy-hint', 'One rule per line. Deny rules always hide matching notes; allow rules only restore notes denied by static rules.'),
    denyRules,
    allowRules,
    saveStatic,
  );
  const errorMessage = createElement('div', 'lsai-privacy-error');
  errorMessage.setAttribute('role', 'alert');
  root.append(status, select, hint, ruleList, privacyNotice, bannedSection, staticSection, errorMessage);

  let snapshot: PluginPrivacySnapshot | null = null;
  let selected: PrivacyLevel = 'local';
  let saving = false;

  const createPill = (text: string, remove: () => void): HTMLElement => {
    const pill = createElement('span', 'lsai-pill', text);
    const button = createElement('button', 'lsai-pill-x');
    button.type = 'button';
    button.title = `Remove ${text}`;
    button.setAttribute('aria-label', `Remove ${text}`);
    button.append(icon(doc, 'close', 12));
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      remove();
    });
    pill.append(button);
    return pill;
  };

  const render = (): void => {
    const current = snapshot;
    if (!current) return;
    select.replaceChildren(...PRIVACY_LEVELS.map((level) => {
      const option = createElement('option', '', `${level.label} · ${current.pills[level.id].length}`);
      option.value = level.id;
      return option;
    }));
    select.value = selected;
    hint.textContent = PRIVACY_LEVELS.find((level) => level.id === selected)?.hint ?? '';
    for (const pill of ruleList.querySelectorAll('.lsai-pill')) pill.remove();
    for (const rule of current.pills[selected]) {
      ruleInput.before(createPill(rule, () => void save((latest) => ({
        staticRules: latest.staticRules,
        pills: { ...latest.pills, [selected]: latest.pills[selected].filter((candidate) => candidate !== rule) },
        bannedWords: latest.bannedWords,
      }))));
    }
    for (const pill of bannedList.querySelectorAll('.lsai-pill')) pill.remove();
    for (const word of current.bannedWords) {
      bannedInput.before(createPill(word, () => void save((latest) => ({
        staticRules: latest.staticRules,
        pills: latest.pills,
        bannedWords: latest.bannedWords.filter((candidate) => candidate !== word),
      }))));
    }
    const privateTagIsOpen = privateIsOff(current.pills);
    privacyNotice.classList.toggle('lsai-privacy-warn', privateTagIsOpen);
    privacyNotice.textContent = privateTagIsOpen ? '#private is off, so notes with that tag are available to local models.' : '#private stays local by default.';
    privacyNotice.hidden = false;
    if (doc.activeElement !== denyRules) denyRules.value = current.staticRules.deny.join('\n');
    if (doc.activeElement !== allowRules) allowRules.value = current.staticRules.allow.join('\n');
    const disabled = saving;
    select.disabled = disabled;
    ruleInput.disabled = disabled;
    bannedInput.disabled = disabled;
    denyRules.disabled = disabled;
    allowRules.disabled = disabled;
    saveStatic.disabled = disabled;
  };

  const save = async (update: PluginPrivacySnapshotUpdater): Promise<boolean> => {
    if (saving || !snapshot) return false;
    saving = true;
    render();
    try {
      const currentGraph = await options.activeGraph();
      if (currentGraph !== graph) throw new Error('The active graph changed. Reopen Settings before changing its privacy policy.');
      snapshot = await options.updatePolicy(graph, update);
      errorMessage.textContent = '';
      return true;
    } catch (error) {
      errorMessage.textContent = error instanceof Error && error.message.trim() !== '' ? error.message : 'Could not save the DB privacy policy.';
      return false;
    } finally {
      saving = false;
      render();
    }
  };

  select.addEventListener('change', () => {
    selected = select.value as PrivacyLevel;
    errorMessage.textContent = '';
    render();
  });
  ruleList.addEventListener('click', () => ruleInput.focus());
  ruleInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || !snapshot) return;
    event.preventDefault();
    const text = ruleInput.value;
    void save((current) => ({
      staticRules: current.staticRules,
      pills: { ...current.pills, [selected]: addPill(current.pills[selected], text) },
      bannedWords: current.bannedWords,
    })).then((saved) => {
      if (saved) ruleInput.value = '';
    });
  });
  bannedList.addEventListener('click', () => bannedInput.focus());
  bannedInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || !snapshot) return;
    event.preventDefault();
    const text = bannedInput.value.trim();
    if (text === '') return;
    void save((current) => ({
      staticRules: current.staticRules,
      pills: current.pills,
      bannedWords: current.bannedWords.some((word) => word.toLocaleLowerCase() === text.toLocaleLowerCase()) ? current.bannedWords : [...current.bannedWords, text],
    })).then((saved) => {
      if (saved) bannedInput.value = '';
    });
  });
  saveStatic.addEventListener('click', () => {
    const lines = (input: HTMLTextAreaElement): string[] => input.value.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');
    void save((current) => ({
      staticRules: { deny: lines(denyRules), allow: lines(allowRules) },
      pills: current.pills,
      bannedWords: current.bannedWords,
    }));
  });

  void options.loadPolicy(graph).then((current) => {
    snapshot = current;
    render();
  }).catch((error) => {
    errorMessage.textContent = error instanceof Error && error.message.trim() !== '' ? error.message : 'Could not load the DB privacy policy.';
  });
  return root;
}

/** Mounts direct DB-policy controls below the native privacy heading. */
export function watchNativePrivacy(doc: Document, options: NativePrivacySettingsOptions): () => void {
  let refresh = 0;
  const mount = (): void => {
    const request = ++refresh;
    void options.activeGraph().then((graph) => {
      if (request !== refresh) return;
      const heading = doc.querySelector(`.${SETTINGS_PAGE} [data-key="${PRIVACY_KEY}"]`);
      const mounted = doc.querySelector<HTMLElement>('.lsai-privacy');
      if (!heading || !graph) {
        mounted?.remove();
        return;
      }
      if (mounted?.dataset.graph === graph && mounted === heading.nextElementSibling) return;
      mounted?.remove();
      heading.after(createNativePrivacySettingsEditor(doc, graph, options));
    }).catch(() => {
      doc.querySelector('.lsai-privacy')?.remove();
    });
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
    doc.querySelector('.lsai-privacy')?.remove();
  };
}

/** Forces a graph-scoped remount; the watcher resolves the new graph identity. */
export function refreshNativePrivacy(doc: Document): void {
  doc.querySelector('.lsai-privacy')?.remove();
}
