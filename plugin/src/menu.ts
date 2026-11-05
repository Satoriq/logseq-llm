import { icon } from './icons';
import type { IconName } from './icons';
import { shortLabel } from './pluginsettings';
import type { Effort, ModelInfo, ProviderInfo } from './types';

/**
 * The panel's lists. A <select> opens the system's own menu, which can't look like the panel. A
 * menu sits on the panel itself rather than next to its button, because a split pane would
 * cover it. Built with createElement/textContent only (see render.ts for the rules).
 */

export type MenuRow =
  | { kind: 'group'; label: string }
  | {
      kind: 'item';
      label: string;
      /** For finding this row. */
      value?: string;
      name?: IconName;
      /** The row in use gets a check mark. */
      on?: boolean;
      /** A switch instead of a check mark, and the menu stays open. */
      toggle?: boolean;
      disabled?: boolean;
      title?: string;
      pick: () => void;
    };

export const EFFORT_LABEL: Record<Effort, string> = {
  auto: 'Auto',
  off: 'Off',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

export type ModelChoice = { provider: string; model: string };

/** Every model, under its provider. */
export function modelRows(providers: ProviderInfo[], current: ModelChoice | null, choose: (c: ModelChoice) => void): MenuRow[] {
  return providers.flatMap((p): MenuRow[] => [
    { kind: 'group', label: `${shortLabel(p)} · ${p.locality}` },
    ...p.models.map((m): MenuRow => ({ kind: 'item', label: m.label, value: `${p.id}/${m.id}`, on: current?.provider === p.id && current.model === m.id, pick: () => choose({ provider: p.id, model: m.id }) })),
  ]);
}

export function effortRows(model: ModelInfo | undefined, current: Effort, choose: (e: Effort) => void): MenuRow[] {
  return [{ kind: 'group', label: 'Effort' }, ...(model?.efforts ?? ['auto' as const]).map((e): MenuRow => ({ kind: 'item', label: EFFORT_LABEL[e], value: e, on: e === current, pick: () => choose(e) }))];
}

/** Only one is open at a time. */
let closeOpen: (() => void) | null = null;

export function closeMenu(): void {
  closeOpen?.();
}

export function openMenu(anchor: HTMLElement, rows: MenuRow[]): void {
  const wasOpen = anchor.classList.contains('lsai-open');
  closeOpen?.();
  // A second click on the button closes it.
  if (wasOpen) return;
  const doc = anchor.ownerDocument;
  const host = anchor.closest<HTMLElement>('#lsai-panel');
  if (!host) return;
  const menu = doc.createElement('div');
  menu.className = 'lsai-pop';
  menu.setAttribute('role', 'menu');

  const close = (): void => {
    menu.remove();
    anchor.classList.remove('lsai-open');
    doc.removeEventListener('pointerdown', outside, true);
    closeOpen = null;
  };
  const outside = (e: Event): void => {
    const t = e.target as Node;
    if (!menu.contains(t) && !anchor.contains(t)) close();
  };

  for (const row of rows) {
    if (row.kind === 'group') {
      const g = doc.createElement('div');
      g.className = 'lsai-pop-group';
      g.textContent = row.label;
      menu.appendChild(g);
      continue;
    }
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = 'lsai-pop-item';
    b.disabled = row.disabled === true;
    if (row.value !== undefined) b.dataset.value = row.value;
    if (row.title) b.title = row.title;
    b.setAttribute('role', row.toggle ? 'menuitemcheckbox' : 'menuitem');
    if (row.name) b.appendChild(icon(doc, row.name));
    const label = doc.createElement('span');
    label.className = 'lsai-pop-label';
    label.textContent = row.label;
    b.appendChild(label);
    if (row.toggle) {
      const sw = doc.createElement('span');
      sw.className = 'lsai-switch';
      b.appendChild(sw);
      const show = (on: boolean): void => {
        sw.classList.toggle('lsai-on', on);
        b.setAttribute('aria-checked', String(on));
      };
      show(row.on === true);
      let on = row.on === true;
      b.addEventListener('click', () => {
        on = !on;
        show(on);
        row.pick();
      });
    } else {
      if (row.on) {
        const mark = doc.createElement('span');
        mark.className = 'lsai-pop-check';
        mark.textContent = '✓';
        b.appendChild(mark);
      }
      b.addEventListener('click', () => {
        close();
        row.pick();
      });
    }
    menu.appendChild(b);
  }

  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll<HTMLButtonElement>('.lsai-pop-item:not(:disabled)')];
    const at = items.indexOf(doc.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    } else if (e.key === 'Escape') {
      // Only the menu: a settings window under it stays open.
      e.preventDefault();
      e.stopPropagation();
      close();
      anchor.focus();
    } else if (e.key === 'Tab') {
      close();
    }
  });

  host.appendChild(menu);
  anchor.classList.add('lsai-open');
  const base = host.getBoundingClientRect();
  const a = anchor.getBoundingClientRect();
  const gap = 6;
  menu.style.maxHeight = `${Math.max(a.top - base.top, base.bottom - a.bottom) - gap * 2}px`;
  // Not getBoundingClientRect: it opens with an animation, and that would measure it mid-way.
  const size = { width: menu.offsetWidth, height: menu.offsetHeight };
  // Above its button, as there's more room there; below if it doesn't fit.
  const above = a.top - base.top - size.height - gap;
  const top = above >= gap ? above : a.bottom - base.top + gap;
  const left = Math.max(gap, Math.min(a.left - base.left, base.width - size.width - gap));
  menu.style.top = `${top}px`;
  menu.style.left = `${left}px`;
  closeOpen = close;
  // Next turn, or the press that opened it would count as outside.
  setTimeout(() => {
    if (closeOpen === close) doc.addEventListener('pointerdown', outside, true);
  }, 0);
  (menu.querySelector<HTMLButtonElement>('.lsai-pop-item:not(:disabled)') as HTMLElement | null)?.focus({ preventScroll: true });
}

export type Picker = { root: HTMLButtonElement; set: (label: string, value: string) => void };

/** A button that shows what's picked and opens a list of the rest. `prefix` stays in front of the label. */
export function picker(doc: Document, cls: string, title: string, rows: () => MenuRow[], prefix = ''): Picker {
  const root = doc.createElement('button');
  root.type = 'button';
  root.className = cls;
  root.title = title;
  root.setAttribute('aria-haspopup', 'menu');
  const text = doc.createElement('span');
  if (prefix) {
    const key = doc.createElement('span');
    key.className = 'lsai-pick-key';
    key.textContent = prefix;
    root.appendChild(key);
  }
  root.append(text, icon(doc, 'chevron', 14));
  root.addEventListener('click', (e) => {
    e.preventDefault();
    openMenu(root, rows());
  });
  return {
    root,
    set: (label, value) => {
      text.textContent = label;
      root.dataset.value = value;
    },
  };
}
