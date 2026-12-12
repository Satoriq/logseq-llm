import type { ChatOptions, ImageAttachment } from '../contracts/plugin-contracts';
import { imageSrc } from './attachment-input';

const STEP_VERBS: Record<string, string> = { reading: 'Read', searching: 'Search', listing: 'List', finding: 'Find', asking: 'Ask', proposing: 'Propose', saving: 'Save', updating: 'Update', removing: 'Remove' };
const IMAGE_DATA = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** A change has its own card, so rendering a duplicate step would not add information. */
export function showsAsChange(name: string): boolean {
  return /^(insert|update|remove|create|remember|forget)/.test(name);
}

/** 'reading page "X"' becomes a verb and the subject it applies to. */
export function stepWords(label: string): { verb: string; rest: string } {
  const [firstWord = '', ...remainingWords] = label.split(' ');
  return { verb: STEP_VERBS[firstWord] ?? `${firstWord.charAt(0).toUpperCase()}${firstWord.slice(1)}`, rest: remainingWords.join(' ') };
}

/** Stored transcripts are data, not a reason to trust a corrupted image MIME type at render time. */
export function safeImageSrc(image: ImageAttachment): string | null {
  if (!['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(image.mediaType) || !IMAGE_DATA.test(image.data)) return null;
  return imageSrc(image);
}

export function formatElapsedTime(milliseconds: number): string {
  const elapsedSeconds = Math.max(1, Math.round(milliseconds / 1000));
  return elapsedSeconds < 60 ? `${elapsedSeconds}s` : `${Math.floor(elapsedSeconds / 60)}m ${elapsedSeconds % 60}s`;
}

export function formatTimeoutDuration(milliseconds: unknown, fallbackMinutes: number): string {
  const durationMilliseconds = typeof milliseconds === 'number' && Number.isFinite(milliseconds) ? milliseconds : fallbackMinutes * 60_000;
  if (durationMilliseconds < 60_000) return 'less than a minute';
  const minutes = Math.max(1, Math.ceil(durationMilliseconds / 60_000));
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

/** What travels with a message. Only Claude understands its provider-specific fallback settings. */
export function optionsForProvider({ web: _web, ...options }: ChatOptions, provider: string): Omit<ChatOptions, 'web'> | null {
  if (provider === 'claude') return options;
  return options.auto ? { auto: options.auto } : null;
}
