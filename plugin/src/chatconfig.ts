import { closeMenu, picker } from './menu';
import type { MenuRow } from './menu';
import type { AutoApprove, ChatOptions, ModelInfo } from './types';

/**
 * The settings of one chat, beyond what's next to the box already: its own Auto-approve boxes, and
 * for Claude the options of Claude Code. Claude's tools and permissions aren't among them, so
 * they aren't offered here. The bridge checks all of it again.
 * Built with createElement/textContent only (see render.ts for the rules).
 */

const COMPACT = [
  { value: '', label: 'Auto' },
  { value: '200k', label: '200k tokens' },
  { value: '500k', label: '500k tokens' },
  { value: '1M', label: '1M tokens' },
] as const;
const MAX_INSTRUCTIONS = 4000;

export function openChatConfig(o: { doc: Document; host: HTMLElement; claude: boolean; models: ModelInfo[]; model: string; value: ChatOptions; globalAuto: AutoApprove; apply: (c: ChatOptions) => void; makeDefault: (c: ChatOptions) => void }): void {
  const { doc } = o;
  const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const opener = doc.activeElement as HTMLElement | null;
  const c: ChatOptions = { ...o.value };

  const wrap = h('div', 'lsai-modal-wrap');
  const box = h('div', 'lsai-modal');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', 'Chat settings');
  box.tabIndex = -1;
  const close = (): void => {
    closeMenu();
    wrap.remove();
    opener?.focus();
  };
  const title = h('strong', undefined, 'Chat settings');
  const head = h('div', 'lsai-modal-head');
  const x = h('button', 'lsai-icon', '×');
  x.type = 'button';
  x.title = 'Close';
  x.addEventListener('click', close);
  head.append(title, x);
  const body = h('div', 'lsai-modal-body');

  const field = (label: string, hint: string, control: HTMLElement): HTMLElement => {
    const row = h('div', 'lsai-field');
    const text = h('div', 'lsai-field-text');
    text.appendChild(h('div', 'lsai-setting-title', label));
    if (hint) text.appendChild(h('div', 'lsai-hint', hint));
    row.append(text, control);
    return row;
  };

  const choiceField = (label: string, hint: string, shown: string, value: string, rows: () => MenuRow[]): HTMLElement => {
    const p = picker(doc, 'lsai-field-pick', label, rows);
    p.set(shown, value);
    return field(label, hint, p.root);
  };

  const toggle = (label: string, hint: string, on: boolean, flip: () => void): HTMLElement => {
    const b = h('button', 'lsai-switch-btn');
    b.type = 'button';
    b.title = label;
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-checked', String(on));
    b.appendChild(h('span', `lsai-switch${on ? ' lsai-on' : ''}`));
    b.addEventListener('click', () => {
      flip();
      draw();
    });
    return field(label, hint, b);
  };

  /** Off follows the plugin settings; on gives this chat boxes of its own. */
  const changes = (): HTMLElement[] => {
    const own = c.auto;
    const rows = [
      toggle('Own rules for changes', 'Otherwise this chat follows the plugin settings.', own !== undefined, () => {
        if (own) delete c.auto;
        else c.auto = { ...o.globalAuto };
      }),
    ];
    if (!own) return rows;
    const box = (key: keyof AutoApprove, label: string, hint: string): HTMLElement => toggle(label, hint, own[key], () => (own[key] = !own[key]));
    return [...rows, box('writes', 'Approve all writes', 'New blocks, tasks and pages'), box('edits', 'Approve all edits', 'Changes to existing blocks'), box('deletes', 'Approve all deletes', 'Removing blocks')];
  };

  const draw = (): void => {
    if (!o.claude) return body.replaceChildren(...changes());
    const others = o.models.filter((x) => x.id !== o.model);
    const backup = others.find((x) => x.id === c.fallback);
    const text = h('textarea', 'lsai-input lsai-chat-instructions');
    text.rows = 3;
    text.maxLength = MAX_INSTRUCTIONS;
    text.placeholder = 'For example: answer in Ukrainian.';
    text.value = c.instructions ?? '';
    text.addEventListener('input', () => {
      const v = text.value.trim();
      if (v === '') delete c.instructions;
      else c.instructions = v;
    });
    const stack = h('div', 'lsai-field lsai-field-stack');
    stack.append(h('div', 'lsai-setting-title', 'Instructions for this chat'), text);
    body.replaceChildren(
      ...changes(),
      choiceField('Backup model', 'Answers when the model you picked is overloaded.', backup?.label ?? 'None', backup ? c.fallback ?? '' : '', () => [
        {
          kind: 'item',
          label: 'None',
          value: '',
          on: !backup,
          pick: () => {
            delete c.fallback;
            draw();
          },
        },
        ...others.map((x): MenuRow => ({
          kind: 'item',
          label: x.label,
          value: x.id,
          on: x.id === c.fallback,
          pick: () => {
            c.fallback = x.id;
            draw();
          },
        })),
      ]),
      choiceField('Compact the chat at', 'How long it gets before Claude summarizes the older part.', COMPACT.find((s) => s.value === (c.compact ?? ''))?.label ?? 'Auto', c.compact ?? '', () =>
        COMPACT.map((s): MenuRow => ({
          kind: 'item',
          label: s.label,
          value: s.value,
          on: s.value === (c.compact ?? ''),
          pick: () => {
            if (s.value === '') delete c.compact;
            else c.compact = s.value;
            draw();
          },
        })),
      ),
      stack,
      h('div', 'lsai-hint', 'Tools and permissions stay fixed: Claude can only reach your notes through the bridge.'),
    );
  };

  const actions = h('div', 'lsai-actions lsai-modal-actions');
  const button = (cls: string, text: string, hint: string, run: () => void): HTMLButtonElement => {
    const b = h('button', cls, text);
    b.type = 'button';
    b.title = hint;
    b.addEventListener('click', () => {
      run();
      close();
    });
    return b;
  };
  if (o.claude) actions.appendChild(button('lsai-btn2', 'Make default', "Use Claude's options here and in every new chat", () => o.makeDefault(c)));
  actions.appendChild(button('lsai-primary', 'Apply to this chat', 'Use these in this chat only', () => o.apply(c)));

  draw();
  box.append(head, body, actions);
  wrap.appendChild(box);
  wrap.addEventListener('pointerdown', (e) => {
    if (e.target === wrap) close();
  });
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });
  o.host.appendChild(wrap);
  box.focus();
}
