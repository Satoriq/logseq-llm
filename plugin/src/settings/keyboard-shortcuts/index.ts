/** The panel's keyboard shortcuts. They work while the focus is in the panel, and can be changed on the plugin's settings page. */

import type { KeyAction } from '../../contracts/plugin-contracts';
import type { KeyMap, KeyPress } from './types';

export type { KeyAction } from '../../contracts/plugin-contracts';
export type { KeyMap } from './types';

export const DEFAULT_KEYS: KeyMap = { newChat: 'Mod+KeyT', prevTab: 'Mod+KeyQ', nextTab: 'Mod+KeyE', closeTab: 'Mod+KeyW' };

/** By the key's place, not its letter, so ⌘Q is still ⌘Q on a Ukrainian layout. Null if it can't be a shortcut. */
export function keyName(keyPress: KeyPress): string | null {
  if (!/^(Key[A-Z]|Digit[0-9]|Arrow(Left|Right|Up|Down)|Bracket(Left|Right)|Comma|Period|Slash|Semicolon|Quote|Backquote|Minus|Equal)$/.test(keyPress.code)) return null;
  // Without one of these it would take over ordinary typing.
  if (!keyPress.metaKey && !keyPress.ctrlKey && !keyPress.altKey) return null;
  return [keyPress.metaKey || keyPress.ctrlKey ? 'Mod' : '', keyPress.altKey ? 'Alt' : '', keyPress.shiftKey ? 'Shift' : '', keyPress.code].filter(Boolean).join('+');
}

const MODIFIERS: Record<string, string> = { cmd: 'Mod', command: 'Mod', '⌘': 'Mod', mod: 'Mod', ctrl: 'Mod', control: 'Mod', alt: 'Alt', option: 'Alt', opt: 'Alt', '⌥': 'Alt', shift: 'Shift', '⇧': 'Shift' };
const NAMED: Record<string, string> = {
  left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown',
  '[': 'BracketLeft', ']': 'BracketRight', ',': 'Comma', '.': 'Period', '/': 'Slash', ';': 'Semicolon', "'": 'Quote', '`': 'Backquote', '-': 'Minus', '=': 'Equal',
};

/** "Cmd+Shift+J", as written on the settings page. Null if that can't be a shortcut. */
export function parseKeyText(text: string): string | null {
  const words = text.trim().toLowerCase().split(/\s*\+\s*/).filter(Boolean);
  const last = words.pop();
  if (!last) return null;
  const modifiers = new Set(words.map((word) => MODIFIERS[word]));
  if (modifiers.has(undefined) || (!modifiers.has('Mod') && !modifiers.has('Alt'))) return null;
  const code = /^[a-z]$/.test(last) ? `Key${last.toUpperCase()}` : /^[0-9]$/.test(last) ? `Digit${last}` : NAMED[last];
  return code ? ['Mod', 'Alt', 'Shift'].filter((modifier) => modifiers.has(modifier)).concat(code).join('+') : null;
}

export function actionFor(keyPress: KeyPress, keys: KeyMap): KeyAction | null {
  const keyNameValue = keyName(keyPress);
  return keyNameValue === null ? null : ((Object.keys(keys) as KeyAction[]).find((action) => keys[action] === keyNameValue) ?? null);
}

/** What's on the settings page. Anything that isn't a shortcut keeps its default. */
export function cleanKeys(raw: Partial<Record<KeyAction, unknown>> | undefined): KeyMap {
  const keyMap = { ...DEFAULT_KEYS };
  for (const action of Object.keys(keyMap) as KeyAction[]) {
    const text = raw?.[action];
    const key = typeof text === 'string' ? parseKeyText(text) : null;
    if (key) keyMap[action] = key;
  }
  return keyMap;
}
