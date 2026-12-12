import { icon } from '../icon-library/index.ts';
import { shortLabel } from '../../settings/plugin-settings-schema/index.ts';
import type { Effort, ModelInfo, ProviderInfo } from '../../contracts/plugin-contracts';
import type { MenuRow, ModelChoice, Picker } from './types';

export type { MenuRow, ModelChoice, Picker } from './types';

/**
 * The panel's lists. A <select> opens the system's own menu, which can't look like the panel. A
 * menu sits on the panel itself rather than next to its button, because a split pane would
 * cover it. Built with createElement/textContent only (see markdown-renderer.ts for the rules).
 */

export const EFFORT_LABEL: Record<Effort, string> = {
  auto: 'Auto',
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
};

/** The source is a group label only; model choices stay in one picker. */
function modelSourceLabel(provider: ProviderInfo): string {
  if (provider.id === 'native-huggingface') return 'Browser-local · Hugging Face';
  if (provider.id === 'ollama') return 'Bridge · Ollama';
  if (/^(?:claude|codex)$/iu.test(provider.id)) return `Bridge CLI · ${shortLabel(provider)}`;
  return `Bridge · ${shortLabel(provider)}`;
}

/** Every model, under the runtime that can serve it. With no local model installed, the way to install one. */
export function modelRows(providers: ProviderInfo[], current: ModelChoice | null, choose: (choice: ModelChoice) => void, installLocal?: () => void): MenuRow[] {
  return providers.flatMap((provider): MenuRow[] => [
    { kind: 'group', label: modelSourceLabel(provider) },
    ...(provider.id === 'native-huggingface' && provider.models.length === 0 && installLocal
      ? [{ kind: 'item', label: 'Install your first local model in Settings…', value: 'install-local', name: 'settings', title: 'Opens plugin settings → Chat models on this Mac', pick: installLocal } satisfies MenuRow]
      : []),
    ...provider.models.map((model): MenuRow => ({ kind: 'item', label: model.label, value: `${provider.id}/${model.id}`, on: current?.provider === provider.id && current.model === model.id, pick: () => choose({ provider: provider.id, model: model.id }) })),
  ]);
}

export function effortRows(model: ModelInfo | undefined, current: Effort, choose: (effort: Effort) => void): MenuRow[] {
  return [{ kind: 'group', label: 'Effort' }, ...(model?.efforts ?? ['auto' as const]).map((effort): MenuRow => ({ kind: 'item', label: EFFORT_LABEL[effort], value: effort, on: effort === current, pick: () => choose(effort) }))];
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
  const outside = (event: Event): void => {
    const eventTarget = event.target as Node;
    if (!menu.contains(eventTarget) && !anchor.contains(eventTarget)) close();
  };

  for (const row of rows) {
    if (row.kind === 'group') {
      const group = doc.createElement('div');
      group.className = 'lsai-pop-group';
      group.textContent = row.label;
      menu.appendChild(group);
      continue;
    }
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'lsai-pop-item';
    button.disabled = row.disabled === true;
    if (row.value !== undefined) button.dataset.value = row.value;
    if (row.title) button.title = row.title;
    button.setAttribute('role', row.toggle ? 'menuitemcheckbox' : 'menuitem');
    if (row.name) button.appendChild(icon(doc, row.name));
    const label = doc.createElement('span');
    label.className = 'lsai-pop-label';
    label.textContent = row.label;
    button.appendChild(label);
    if (row.toggle) {
      const sw = doc.createElement('span');
      sw.className = 'lsai-switch';
      button.appendChild(sw);
      const show = (isOn: boolean): void => {
        sw.classList.toggle('lsai-on', isOn);
        button.setAttribute('aria-checked', String(isOn));
      };
      show(row.on === true);
      let isOn = row.on === true;
      button.addEventListener('click', () => {
        isOn = !isOn;
        show(isOn);
        row.pick();
      });
    } else {
      if (row.on) {
        const mark = doc.createElement('span');
        mark.className = 'lsai-pop-check';
        mark.textContent = '✓';
        button.appendChild(mark);
      }
      button.addEventListener('click', () => {
        close();
        row.pick();
      });
    }
    menu.appendChild(button);
  }

  menu.addEventListener('keydown', (event) => {
    const items = [...menu.querySelectorAll<HTMLButtonElement>('.lsai-pop-item:not(:disabled)')];
    const activeIndex = items.indexOf(doc.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      items[(activeIndex + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    } else if (event.key === 'Escape') {
      // Only the menu: a settings window under it stays open.
      event.preventDefault();
      event.stopPropagation();
      close();
      anchor.focus();
    } else if (event.key === 'Tab') {
      close();
    }
  });

  host.appendChild(menu);
  anchor.classList.add('lsai-open');
  const base = host.getBoundingClientRect();
  const anchorBounds = anchor.getBoundingClientRect();
  const gap = 6;
  menu.style.maxHeight = `${Math.max(anchorBounds.top - base.top, base.bottom - anchorBounds.bottom) - gap * 2}px`;
  // Not getBoundingClientRect: it opens with an animation, and that would measure it mid-way.
  const size = { width: menu.offsetWidth, height: menu.offsetHeight };
  // Above its button, as there's more room there; below if it doesn't fit.
  const spaceAbove = anchorBounds.top - base.top - size.height - gap;
  const top = spaceAbove >= gap ? spaceAbove : anchorBounds.bottom - base.top + gap;
  const left = Math.max(gap, Math.min(anchorBounds.left - base.left, base.width - size.width - gap));
  menu.style.top = `${top}px`;
  menu.style.left = `${left}px`;
  closeOpen = close;
  // Next turn, or the press that opened it would count as outside.
  setTimeout(() => {
    if (closeOpen === close) doc.addEventListener('pointerdown', outside, true);
  }, 0);
  (menu.querySelector<HTMLButtonElement>('.lsai-pop-item:not(:disabled)') as HTMLElement | null)?.focus({ preventScroll: true });
}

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
  root.addEventListener('click', (event) => {
    event.preventDefault();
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
