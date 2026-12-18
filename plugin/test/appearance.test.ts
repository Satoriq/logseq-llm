import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appearanceSettings, cleanAppearance, DEFAULT_APPEARANCE } from '../src/settings/appearance-settings/index.ts';

test('appearance values accept a font stack, sensible sizes and hexadecimal colours', () => {
  const value = cleanAppearance({
    fontFamily: 'Inter, "IBM Plex Sans", sans-serif',
    fontSize: '16.5',
    lightBackground: '#f8fafc',
    lightText: '#171717',
    darkBackground: '#111827',
    darkText: '#f8fafc',
  });
  assert.deepEqual(value, {
    fontFamily: 'Inter, "IBM Plex Sans", sans-serif',
    fontSize: 16.5,
    lightBackground: '#f8fafc',
    lightText: '#171717',
    darkBackground: '#111827',
    darkText: '#f8fafc',
  });
  assert.deepEqual(appearanceSettings(value), {
    appearanceFont: 'Inter, "IBM Plex Sans", sans-serif',
    appearanceSize: '16.5',
    appearanceLightBackground: '#f8fafc',
    appearanceLightText: '#171717',
    appearanceDarkBackground: '#111827',
    appearanceDarkText: '#f8fafc',
  });
});

test('unsafe or unusable appearance input returns to the default without stylesheet injection', () => {
  assert.deepEqual(
    cleanAppearance({ fontFamily: 'Inter; color:red', fontSize: '100', lightBackground: 'red', darkText: '#oops' }),
    DEFAULT_APPEARANCE,
  );
});
