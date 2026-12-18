import { canSet, parseDateTime, parseDay } from '../../../../core/src/graph/graph-properties.ts';
import type { PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { Locality } from '../../../../core/src/policy/privacy-policy.ts';
import { PAGE_LINK_WRAPPER, TRAILING_PROPERTY_MARKER } from '../../../../core/src/shared/text-patterns.ts';
import {
  normalizeHttpUrlPropertyValue,
  parseNumberPropertyValue,
} from '../../../../core/src/tools/write-rules/index.ts';
import type { ReviewedWritePorts, VisibleNotes } from '../reviewed-write/index.ts';
import { ToolInputError } from '../tool-runner/index.ts';

const CHOICE_WORD_SEPARATORS = /[\s_-]+/gu;
const BOOLEAN_TEXT = /^(?:true|false)$/iu;
const GRAPH_REFERENCE_MARKUP = /\[\[|\(\(|(?:^|\s)#\S/u;
const MAX_PROPERTY_VALUE_CHARS = 2_000;

/** What Logseq stores, and how the approval card shows it. */
type TypedValue = { value: string | number | boolean; shown: string };
export type PropertySet = TypedValue & { info: PropertyInfo };

function choiceKey(title: string): string {
  return title.toLowerCase().replace(CHOICE_WORD_SEPARATORS, '');
}

/** A wrong choice title would silently clear the old value. */
function choiceValue(info: PropertyInfo, raw: unknown): TypedValue {
  const choice =
    typeof raw === 'string'
      ? info.choices.find((candidate) => choiceKey(candidate.title) === choiceKey(raw))
      : undefined;

  if (!choice) {
    const choices = info.choices.map((candidate) => candidate.title).join(', ');
    throw new ToolInputError(`"${info.title}" takes one of: ${choices}.`);
  }

  return { value: choice.title, shown: choice.title };
}

function checkboxValue(info: PropertyInfo, raw: unknown): TypedValue {
  if (typeof raw === 'boolean') return { value: raw, shown: String(raw) };

  const text = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!BOOLEAN_TEXT.test(text)) throw new ToolInputError(`"${info.title}" is a checkbox: use true or false.`);

  return { value: text === 'true', shown: text };
}

function numberValue(info: PropertyInfo, raw: unknown): TypedValue {
  const value = parseNumberPropertyValue(raw);
  if (value === null) throw new ToolInputError(`"${info.title}" is a number.`);

  return { value, shown: String(value) };
}

function urlValue(info: PropertyInfo, raw: unknown): TypedValue {
  const url = normalizeHttpUrlPropertyValue(raw);
  if (url === null) throw new ToolInputError(`"${info.title}" needs a full http(s) URL.`);

  return { value: url, shown: url };
}

function dateTimeValue(info: PropertyInfo, raw: unknown): TypedValue {
  const isTimestamp = typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0;
  const parsedText = typeof raw === 'string' ? parseDateTime(raw) : null;
  const milliseconds = isTimestamp ? raw : parsedText;

  if (milliseconds === null) {
    throw new ToolInputError(`"${info.title}" is a date and time: use YYYY-MM-DD or YYYY-MM-DD HH:MM.`);
  }

  return { value: milliseconds, shown: new Date(milliseconds).toISOString() };
}

function textValue(info: PropertyInfo, raw: unknown): TypedValue {
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > MAX_PROPERTY_VALUE_CHARS) {
    throw new ToolInputError(`"${info.title}" must be non-empty text of at most 2,000 characters.`);
  }

  // Text values are blocks: links, tags or references in them would create pages or tags.
  if (GRAPH_REFERENCE_MARKUP.test(raw)) {
    throw new ToolInputError('Text property values cannot contain links, tags or block references.');
  }

  return { value: raw.trim(), shown: raw.trim() };
}

/** Types whose value needs no graph lookup. Anything not listed is stored as text. */
const VALUE_READERS = new Map<string, (info: PropertyInfo, raw: unknown) => TypedValue>([
  ['checkbox', checkboxValue],
  ['number', numberValue],
  ['url', urlValue],
  ['datetime', dateTimeValue],
]);

/**
 * Finds the properties a change names and converts its values to what Logseq
 * DB stores for each type (verified live on 2.0.2).
 */
export class PropertyChanges {
  readonly #options: Pick<ReviewedWritePorts, 'reader' | 'policy'>;
  readonly #notes: VisibleNotes;

  constructor(options: Pick<ReviewedWritePorts, 'reader' | 'policy'>, notes: VisibleNotes) {
    this.#options = options;
    this.#notes = notes;
  }

  async toSet(values: readonly [name: string, value: unknown][], locality: Locality): Promise<PropertySet[]> {
    const sets: PropertySet[] = [];

    for (const [name, raw] of values) {
      const info = await this.#find(name);
      sets.push({ info, ...(await this.#typedValue(info, raw, locality)) });
    }

    return sets;
  }

  async toRemove(names: readonly string[]): Promise<PropertyInfo[]> {
    return Promise.all(names.map((name) => this.#find(name)));
  }

  async #find(raw: string): Promise<PropertyInfo> {
    const requested = raw.trim().replace(TRAILING_PROPERTY_MARKER, '').trim().toLowerCase();
    const info = [...(await this.#options.reader.properties()).values()].find(
      (candidate) => candidate.ident.toLowerCase() === requested || candidate.title.toLowerCase() === requested,
    );
    if (!info) throw new ToolInputError(`There is no property "${raw}". Only existing properties can be changed.`);

    if (this.#options.policy.isProtectedProperty(info.title)) {
      throw new ToolInputError(`"${info.title}" is a privacy property and only the user may change it.`);
    }

    if (!canSet(info)) throw new ToolInputError(`"${info.title}" is not a property the AI may change.`);

    return info;
  }

  async #typedValue(info: PropertyInfo, raw: unknown, locality: Locality): Promise<TypedValue> {
    if (info.choices.length > 0) return choiceValue(info, raw);
    if (info.type === 'date') return this.#dateValue(info, raw, locality);
    if (info.type === 'node') return this.#pageValue(info, raw, locality);

    return (VALUE_READERS.get(info.type ?? '') ?? textValue)(info, raw);
  }

  /** A date points to that day's journal page, which must exist. */
  async #dateValue(info: PropertyInfo, raw: unknown, locality: Locality): Promise<TypedValue> {
    const day = typeof raw === 'string' ? parseDay(raw) : null;
    if (day === null) throw new ToolInputError(`"${info.title}" is a date: use YYYY-MM-DD.`);

    const journal = await this.#options.reader.journalByDay(day);

    if (!journal || !this.#notes.canSee(journal, locality)) {
      throw new ToolInputError(
        `There is no journal page for ${String(raw).trim()} yet, so "${info.title}" cannot point to it.`,
      );
    }

    return { value: journal.id, shown: journal.title };
  }

  /**
   * A page value goes by db id: a title makes Logseq create a second page with
   * that title (probed 2026-12-08).
   */
  async #pageValue(info: PropertyInfo, raw: unknown, locality: Locality): Promise<TypedValue> {
    const title = typeof raw === 'string' ? raw.trim().replace(PAGE_LINK_WRAPPER, '$1').trim() : '';
    const page = title === '' ? null : await this.#notes.page(title, locality);

    if (!page) {
      throw new ToolInputError(`"${info.title}" points to a page, and "${title}" is not an existing page you can see.`);
    }

    return { value: page.id, shown: `[[${page.title}]]` };
  }
}
