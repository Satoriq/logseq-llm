import type { Appearance } from '../../contracts/plugin-contracts';
import type { AppearanceInput } from './types';

/** Empty colour and font strings mean "use the carefully tuned built-in theme". */
export const DEFAULT_APPEARANCE: Appearance = {
  fontFamily: '',
  fontSize: 14,
  lightBackground: '',
  lightText: '',
  darkBackground: '',
  darkText: '',
};

export const APPEARANCE_KEYS = ['appearanceFont', 'appearanceSize', 'appearanceLightBackground', 'appearanceLightText', 'appearanceDarkBackground', 'appearanceDarkText'] as const;

function font(value: unknown): string {
  if (typeof value !== 'string') return '';
  const name = value.trim();
  // This is passed through CSSStyleDeclaration, never injected into a stylesheet. Keep it a font
  // family or stack nevertheless, so a pasted declaration cannot affect other panel styles.
  return name.length <= 160 && !/[;{}<>]/.test(name) ? name : '';
}

function size(value: unknown): number {
  const parsedSize = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN;
  return Number.isFinite(parsedSize) && parsedSize >= 10 && parsedSize <= 32 ? Math.round(parsedSize * 10) / 10 : DEFAULT_APPEARANCE.fontSize;
}

function color(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmedValue = value.trim();
  return /^#[0-9a-f]{3,8}$/i.test(trimmedValue) ? trimmedValue : '';
}

/** Normalizes settings input so an invalid colour or size safely falls back to the theme. */
export function cleanAppearance(raw: AppearanceInput): Appearance {
  return {
    fontFamily: font(raw.fontFamily),
    fontSize: size(raw.fontSize),
    lightBackground: color(raw.lightBackground),
    lightText: color(raw.lightText),
    darkBackground: color(raw.darkBackground),
    darkText: color(raw.darkText),
  };
}

/** The strings Logseq's settings form reads and writes. */
export function appearanceSettings(value: Appearance): Record<(typeof APPEARANCE_KEYS)[number], string> {
  return {
    appearanceFont: value.fontFamily,
    appearanceSize: String(value.fontSize),
    appearanceLightBackground: value.lightBackground,
    appearanceLightText: value.lightText,
    appearanceDarkBackground: value.darkBackground,
    appearanceDarkText: value.darkText,
  };
}

/** Apply appearance to one mounted panel without touching Logseq outside it. */
export function applyAppearance(root: HTMLElement, value: Appearance): void {
  const prop = (name: string, next: string): void => {
    if (next) root.style.setProperty(name, next);
    else root.style.removeProperty(name);
  };
  prop('--lsai-user-font', value.fontFamily);
  root.style.setProperty('--lsai-user-size', `${value.fontSize}px`);
  prop('--lsai-user-light-bg', value.lightBackground);
  prop('--lsai-user-light-fg', value.lightText);
  prop('--lsai-user-dark-bg', value.darkBackground);
  prop('--lsai-user-dark-fg', value.darkText);
  root.toggleAttribute('data-lsai-light-bg', value.lightBackground !== '');
  root.toggleAttribute('data-lsai-light-fg', value.lightText !== '');
  root.toggleAttribute('data-lsai-dark-bg', value.darkBackground !== '');
  root.toggleAttribute('data-lsai-dark-fg', value.darkText !== '');
}
