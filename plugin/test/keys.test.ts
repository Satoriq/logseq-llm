import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionFor, cleanKeys, DEFAULT_KEYS, keyName, parseKeyText } from '../src/settings/keyboard-shortcuts/index.ts';

const press = (code: string, mods: Partial<KeyboardEvent> = {}) => ({
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  code,
  ...mods,
});

test('Q goes left, E right, W closes', () => {
  assert.equal(actionFor(press('KeyQ', { metaKey: true }), DEFAULT_KEYS), 'prevTab');
  assert.equal(actionFor(press('KeyE', { metaKey: true }), DEFAULT_KEYS), 'nextTab');
  assert.equal(actionFor(press('KeyW', { metaKey: true }), DEFAULT_KEYS), 'closeTab');
});

test('a key alone is typing, and so is Shift with a key', () => {
  assert.equal(keyName(press('KeyQ')), null);
  assert.equal(keyName(press('KeyQ', { shiftKey: true })), null);
  assert.equal(actionFor(press('KeyQ'), DEFAULT_KEYS), null);
});

test('modifiers alone, Enter and Escape are not shortcuts', () => {
  for (const code of ['MetaLeft', 'ShiftLeft', 'Enter', 'Escape', 'Tab']) {
    assert.equal(keyName(press(code, { metaKey: true })), null);
  }
});

test('a shortcut can be written the way you would say it', () => {
  assert.equal(parseKeyText('Cmd+Q'), 'Mod+KeyQ');
  assert.equal(parseKeyText(' command + shift + j '), 'Mod+Shift+KeyJ');
  assert.equal(parseKeyText('⌘⇧J'), null, 'a plus between keys, please');
  assert.equal(parseKeyText('Alt+1'), 'Alt+Digit1');
  assert.equal(parseKeyText('Option+Left'), 'Alt+ArrowLeft');
  assert.equal(parseKeyText('Shift+Cmd+['), 'Mod+Shift+BracketLeft');
});

test('what would take over typing is refused', () => {
  for (const bad of ['Q', 'Shift+Q', '', 'Cmd+', 'Cmd+Enter', 'Hyper+Q']) assert.equal(parseKeyText(bad), null, bad);
});

test('it matches what the key press gives', () => {
  assert.equal(parseKeyText('Cmd+Shift+J'), keyName(press('KeyJ', { metaKey: true, shiftKey: true })));
});

test('a key with extra modifiers is a different shortcut', () => {
  assert.equal(actionFor(press('KeyQ', { metaKey: true, shiftKey: true }), DEFAULT_KEYS), null);
});

test('what is on the page wins, and anything else falls back', () => {
  assert.deepEqual(cleanKeys({ prevTab: 'Cmd+J' }), { ...DEFAULT_KEYS, prevTab: 'Mod+KeyJ' });
  assert.deepEqual(cleanKeys({ prevTab: 'J', nextTab: 7 }), DEFAULT_KEYS);
  assert.deepEqual(cleanKeys(undefined), DEFAULT_KEYS);
});

test('microphone defaults to Cmd/Ctrl+M and follows a changed binding', () => {
  for (const key of [{ ctrlKey: true }, { metaKey: true }])
    assert.equal(actionFor(press('KeyM', key), DEFAULT_KEYS), 'microphone');
  const custom = cleanKeys({ microphone: 'Ctrl+Shift+J' });
  assert.equal(actionFor(press('KeyM', { metaKey: true }), custom), null);
  assert.equal(actionFor(press('KeyJ', { ctrlKey: true, shiftKey: true }), custom), 'microphone');
});
