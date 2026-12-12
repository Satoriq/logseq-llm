import { closeMenu, picker } from '../shared/popup-menu/index';
import type { MenuRow } from '../shared/popup-menu/index';
import { effectiveAuto, toggleChatAuto } from '../settings/approval-preferences';
import type { AutoApprove, ChatOptions, ModelInfo } from '../contracts/plugin-contracts';

/**
 * The settings of one chat, beyond what's next to the box already: its own Auto-approve boxes, and
 * for Claude the options of Claude Code. Claude's tools and permissions aren't among them, so
 * they aren't offered here. The bridge checks all of it again.
 * Built with createElement/textContent only (see shared/markdown-renderer.ts for the rules).
 */

const COMPACT = [
  { value: '', label: 'Auto' },
  { value: '200k', label: '200k tokens' },
  { value: '500k', label: '500k tokens' },
  { value: '1M', label: '1M tokens' },
] as const;
const MAX_INSTRUCTIONS = 4000;

export function openChatConfig(options: { doc: Document; host: HTMLElement; claude: boolean; models: ModelInfo[]; model: string; value: ChatOptions; globalAuto: AutoApprove; apply: (chatOptions: ChatOptions) => void; makeDefault: (chatOptions: ChatOptions) => void }): void {
  const { doc } = options;
  const createElement = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const opener = doc.activeElement as HTMLElement | null;
  // A modal is a draft: closing it must not mutate the tab's nested auto object.
  const draftOptions: ChatOptions = { ...options.value, ...(options.value.auto ? { auto: { ...options.value.auto } } : {}) };

  const wrapper = createElement('div', 'lsai-modal-wrap');
  const dialog = createElement('div', 'lsai-modal');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', 'Chat settings');
  dialog.tabIndex = -1;
  const close = (): void => {
    closeMenu();
    wrapper.remove();
    opener?.focus();
  };
  const title = createElement('strong', undefined, 'Chat settings');
  const header = createElement('div', 'lsai-modal-head');
  const closeButton = createElement('button', 'lsai-icon', '×');
  closeButton.type = 'button';
  closeButton.title = 'Close';
  closeButton.addEventListener('click', close);
  header.append(title, closeButton);
  const body = createElement('div', 'lsai-modal-body');

  const field = (label: string, hint: string, control: HTMLElement): HTMLElement => {
    const row = createElement('div', 'lsai-field');
    const fieldText = createElement('div', 'lsai-field-text');
    fieldText.appendChild(createElement('div', 'lsai-setting-title', label));
    if (hint) fieldText.appendChild(createElement('div', 'lsai-hint', hint));
    row.append(fieldText, control);
    return row;
  };

  const choiceField = (label: string, hint: string, shown: string, value: string, rows: () => MenuRow[]): HTMLElement => {
    const pickerControl = picker(doc, 'lsai-field-pick', label, rows);
    pickerControl.set(shown, value);
    return field(label, hint, pickerControl.root);
  };

  const toggle = (label: string, hint: string, enabled: boolean, toggleValue: () => void): HTMLElement => {
    const button = createElement('button', 'lsai-switch-btn');
    button.type = 'button';
    button.title = label;
    button.setAttribute('role', 'switch');
    button.setAttribute('aria-checked', String(enabled));
    button.appendChild(createElement('span', `lsai-switch${enabled ? ' lsai-on' : ''}`));
    button.addEventListener('click', () => {
      toggleValue();
      draw();
    });
    return field(label, hint, button);
  };

  /** Always show the effective rules. Editing a switch creates a chat-specific override. */
  const changes = (): HTMLElement[] => {
    const effectiveRules = effectiveAuto(draftOptions.auto, options.globalAuto);
    const inherited = draftOptions.auto === undefined;
    const autoRule = (key: keyof AutoApprove, label: string, hint: string): HTMLElement =>
      toggle(label, hint, effectiveRules[key], () => {
        const nextRules = toggleChatAuto(draftOptions.auto, options.globalAuto, key);
        if (nextRules) draftOptions.auto = nextRules;
        else delete draftOptions.auto;
      });
    const rows: HTMLElement[] = [
      createElement('div', 'lsai-hint', inherited ? 'Plugin defaults are shown below. Changing a switch applies only to this chat.' : 'These rules apply only to this chat.'),
      autoRule('writes', 'Approve all writes', 'New blocks, tasks and pages'),
      autoRule('edits', 'Approve all edits', 'Changes to existing blocks'),
      autoRule('deletes', 'Approve all deletes', 'Removing blocks and pages'),
    ];
    if (!inherited) {
      const reset = createElement('button', 'lsai-linkbtn', 'Use plugin defaults');
      reset.type = 'button';
      reset.title = 'Remove this chat’s change-approval override';
      reset.addEventListener('click', () => {
        delete draftOptions.auto;
        draw();
      });
      rows.push(reset);
    }
    return rows;
  };

  const draw = (): void => {
    if (!options.claude) return body.replaceChildren(...changes());
    const otherModels = options.models.filter((model) => model.id !== options.model);
    const backupModel = otherModels.find((model) => model.id === draftOptions.fallback);
    const instructionsInput = createElement('textarea', 'lsai-input lsai-chat-instructions');
    instructionsInput.rows = 3;
    instructionsInput.maxLength = MAX_INSTRUCTIONS;
    instructionsInput.placeholder = 'For example: answer in Ukrainian.';
    instructionsInput.value = draftOptions.instructions ?? '';
    instructionsInput.addEventListener('input', () => {
      const instructions = instructionsInput.value.trim();
      if (instructions === '') delete draftOptions.instructions;
      else draftOptions.instructions = instructions;
    });
    const instructionsField = createElement('div', 'lsai-field lsai-field-stack');
    instructionsField.append(createElement('div', 'lsai-setting-title', 'Instructions for this chat'), instructionsInput);
    body.replaceChildren(
      ...changes(),
      choiceField('Backup model', 'Answers when the model you picked is overloaded.', backupModel?.label ?? 'None', backupModel ? draftOptions.fallback ?? '' : '', () => [
        {
          kind: 'item',
          label: 'None',
          value: '',
          on: !backupModel,
          pick: () => {
            delete draftOptions.fallback;
            draw();
          },
        },
        ...otherModels.map((model): MenuRow => ({
          kind: 'item',
          label: model.label,
          value: model.id,
          on: model.id === draftOptions.fallback,
          pick: () => {
            draftOptions.fallback = model.id;
            draw();
          },
        })),
      ]),
      choiceField('Compact the chat at', 'How long it gets before Claude summarizes the older part.', COMPACT.find((compactOption) => compactOption.value === (draftOptions.compact ?? ''))?.label ?? 'Auto', draftOptions.compact ?? '', () =>
        COMPACT.map((compactOption): MenuRow => ({
          kind: 'item',
          label: compactOption.label,
          value: compactOption.value,
          on: compactOption.value === (draftOptions.compact ?? ''),
          pick: () => {
            if (compactOption.value === '') delete draftOptions.compact;
            else draftOptions.compact = compactOption.value;
            draw();
          },
        })),
      ),
      instructionsField,
      createElement('div', 'lsai-hint', 'Tools and permissions stay fixed: Claude can only reach your notes through the bridge.'),
    );
  };

  const actions = createElement('div', 'lsai-actions lsai-modal-actions');
  const actionButton = (className: string, text: string, hint: string, run: () => void): HTMLButtonElement => {
    const button = createElement('button', className, text);
    button.type = 'button';
    button.title = hint;
    button.addEventListener('click', () => {
      run();
      close();
    });
    return button;
  };
  if (options.claude) actions.appendChild(actionButton('lsai-btn2', 'Make default', "Use Claude's options here and in every new chat", () => options.makeDefault(draftOptions)));
  actions.appendChild(actionButton('lsai-primary', 'Apply to this chat', 'Use these in this chat only', () => options.apply(draftOptions)));

  draw();
  dialog.append(header, body, actions);
  wrapper.appendChild(dialog);
  wrapper.addEventListener('pointerdown', (event) => {
    if (event.target === wrapper) close();
  });
  wrapper.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  });
  options.host.appendChild(wrapper);
  dialog.focus();
}
