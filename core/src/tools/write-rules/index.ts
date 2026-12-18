import type { PropertyInfo } from '../../graph/graph-entities.ts';
import { canSet, resolveProperty } from '../../graph/graph-properties.ts';
import { ToolInputError } from '../tool-contracts.ts';

const LINE_BREAK_WITH_PADDING = /\s*\n\s*/g;

export const MAX_PROPERTY_VALUE_CHARACTERS = 2_000;

const LEGACY_URL_SHAPE = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i;

export type PropertyWriteMessages = {
  missing(name: string): string;
  protected(property: PropertyInfo): string;
  unsupported(property: PropertyInfo): string;
};

export type RequireWritablePropertyOptions = {
  properties: ReadonlyMap<string, PropertyInfo>;
  name: string;
  isProtectedProperty(title: string): boolean;
  messages: PropertyWriteMessages;
};

/**
 * Finds a graph property and applies the shared safety boundary for model-written metadata.
 * Callers retain their runtime-specific wording and surrounding privacy behaviour.
 */
export function requireWritableProperty(options: RequireWritablePropertyOptions): PropertyInfo {
  const property = resolveProperty(options.properties, options.name);
  if (!property) throw new ToolInputError(options.messages.missing(options.name));
  if (options.isProtectedProperty(property.title)) throw new ToolInputError(options.messages.protected(property));
  if (!canSet(property)) throw new ToolInputError(options.messages.unsupported(property));

  return property;
}

/** Normalizes the legacy Bridge text-property grammar without changing its accepted input. */
export function normalizeTextPropertyValue(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;

  const text = String(value).replace(LINE_BREAK_WITH_PADDING, ' ').trim();
  return text === '' || text.length > MAX_PROPERTY_VALUE_CHARACTERS ? null : text;
}

/**
 * Legacy Bridge compatibility: any non-whitespace URI scheme followed by `//` is accepted.
 * Keep this separate from the strict browser rule until an approved behaviour change removes it.
 */
export function normalizeLegacyUrlPropertyValue(value: unknown): string | null {
  const text = normalizeTextPropertyValue(value);
  return text === null || !LEGACY_URL_SHAPE.test(text) ? null : text;
}

/** The browser-local writer accepts parsed HTTP(S) URLs only and stores their canonical href. */
export function normalizeHttpUrlPropertyValue(value: unknown): string | null {
  if (typeof value !== 'string') return null;

  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** A number or numeric text; null for anything else, including an empty string and infinity. */
export function parseNumberPropertyValue(value: unknown): number | null {
  const isText = typeof value === 'string' && value.trim() !== '';
  const number = isText ? Number(value.trim()) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : null;
}

/** true, false or their text; null for anything else. */
export function parseCheckboxPropertyValue(value: unknown): boolean | null {
  if (value === true || value === 'true') return true;

  return value === false || value === 'false' ? false : null;
}
