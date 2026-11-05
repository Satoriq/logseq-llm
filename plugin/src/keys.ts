/** The panel's keyboard shortcuts. They work while the focus is in the panel, and can be changed on the plugin's settings page. */

export type KeyAction = 'prevTab' | 'nextTab' | 'closeTab';
export type KeyMap = Record<KeyAction, string>;

export const DEFAULT_KEYS: KeyMap = { prevTab: 'Mod+KeyQ', nextTab: 'Mod+KeyE', closeTab: 'Mod+KeyW' };

type KeyPress = Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'code'>;

/** By the key's place, not its letter, so ⌘Q is still ⌘Q on a Ukrainian layout. Null if it can't be a shortcut. */
export function keyName(e: KeyPress): string | null {
  if (!/^(Key[A-Z]|Digit[0-9]|Arrow(Left|Right|Up|Down)|Bracket(Left|Right)|Comma|Period|Slash|Semicolon|Quote|Backquote|Minus|Equal)$/.test(e.code)) return null;
  // Without one of these it would take over ordinary typing.
  if (!e.metaKey && !e.ctrlKey && !e.altKey) return null;
  return [e.metaKey || e.ctrlKey ? 'Mod' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : '', e.code].filter(Boolean).join('+');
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
  const mods = new Set(words.map((w) => MODIFIERS[w]));
  if (mods.has(undefined) || (!mods.has('Mod') && !mods.has('Alt'))) return null;
  const code = /^[a-z]$/.test(last) ? `Key${last.toUpperCase()}` : /^[0-9]$/.test(last) ? `Digit${last}` : NAMED[last];
  return code ? ['Mod', 'Alt', 'Shift'].filter((m) => mods.has(m)).concat(code).join('+') : null;
}

export function actionFor(e: KeyPress, keys: KeyMap): KeyAction | null {
  const name = keyName(e);
  return name === null ? null : ((Object.keys(keys) as KeyAction[]).find((a) => keys[a] === name) ?? null);
}

/** What's on the settings page. Anything that isn't a shortcut keeps its default. */
export function cleanKeys(raw: Partial<Record<KeyAction, unknown>> | undefined): KeyMap {
  const out = { ...DEFAULT_KEYS };
  for (const a of Object.keys(out) as KeyAction[]) {
    const text = raw?.[a];
    const key = typeof text === 'string' ? parseKeyText(text) : null;
    if (key) out[a] = key;
  }
  return out;
}
