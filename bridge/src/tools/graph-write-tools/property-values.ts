import { formatDateTime, formatJournalDay } from '../../graph/graph-entities/index.ts';
import type { PropertyInfo } from '../../graph/graph-entities/index.ts';
import { ednString } from '../../graph/edn-serialization.ts';
import { isUuid } from '../../graph/graph-reader/index.ts';
import { MAX_QUOTED_TEXT_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { LEADING_HASH, PAGE_LINK_WRAPPER } from '../../../../core/src/shared/text-patterns.ts';
import {
  normalizeLegacyUrlPropertyValue,
  normalizeTextPropertyValue,
  parseCheckboxPropertyValue,
  parseNumberPropertyValue,
} from '../../../../core/src/tools/write-rules/index.ts';
import { parseDateTime, parseDay } from '../graph-properties.ts';
import { quoteText } from '../graph-write-text.ts';
import { ToolInputError } from '../tool-contracts/index.ts';
import { MAX_ECHOED_VALUE_CHARS, MAX_NUMBER_MAGNITUDE } from './graph-write-tools-constants.ts';
import type { VisibleNotes } from './visible-notes.ts';
import { addMissingWarnings, textWarnings } from './written-content.ts';

const BLOCK_REFERENCE = /^\(\(([^)]+)\)\)$/;

const ANY_TEXT = 'text';
const EXPECTED_VALUE = {
  boundedText: '1 to 2000 characters of text',
  url: 'a web address like https://example.com',
  number: 'a number',
  checkbox: 'true or false',
  dateTime: 'a date like 2026-11-05 or 2026-11-05 14:30',
  date: 'a date like 2026-11-05',
  node: 'a page title or ((block uuid))',
  supported: 'a value type the AI can set',
} as const;

/** A value for --update-properties, plus how the card shows it. */
export type PropertyValue = { edn: string; shown: string };

type ValueRequest = {
  property: PropertyInfo;
  value: unknown;
  notes: VisibleNotes;
  /** Collects what the card should say about links and new pages in text values. */
  warnings: string[];
};

function invalidValue({ property, value }: ValueRequest, expected: string): ToolInputError {
  return new ToolInputError(
    `"${property.title}" needs ${expected} (got ${JSON.stringify(value)?.slice(0, MAX_ECHOED_VALUE_CHARS)})`,
  );
}

/** A fixed choice is an existing entity: pass its id (numbers pass the number itself). */
function choiceValue(request: ValueRequest): PropertyValue {
  const { property, value } = request;
  const wantedTitle = typeof value === 'string' || typeof value === 'number' ? String(value).trim().toLowerCase() : '';
  const choice = property.choices.find((candidate) => candidate.title.toLowerCase() === wantedTitle);

  if (!choice) {
    throw invalidValue(request, `one of: ${property.choices.map((candidate) => candidate.title).join(', ')}`);
  }

  return {
    edn: property.type === 'number' ? String(Number(choice.title)) : String(choice.id),
    shown: choice.title,
  };
}

async function textValue(request: ValueRequest): Promise<PropertyValue> {
  const { property, value, notes, warnings } = request;
  if (typeof value !== 'string' && typeof value !== 'number') throw invalidValue(request, ANY_TEXT);

  const text = normalizeTextPropertyValue(value);
  if (text === null) throw invalidValue(request, EXPECTED_VALUE.boundedText);

  if (property.type === 'url' && normalizeLegacyUrlPropertyValue(text) === null) {
    throw invalidValue(request, EXPECTED_VALUE.url);
  }

  addMissingWarnings(warnings, await textWarnings(notes, text));
  return { edn: ednString(text), shown: text };
}

function numberValue(request: ValueRequest): PropertyValue {
  const number = parseNumberPropertyValue(request.value);

  if (number === null || Math.abs(number) > MAX_NUMBER_MAGNITUDE) {
    throw invalidValue(request, EXPECTED_VALUE.number);
  }

  return { edn: String(number), shown: String(number) };
}

function checkboxValue(request: ValueRequest): PropertyValue {
  const isChecked = parseCheckboxPropertyValue(request.value);
  if (isChecked === null) throw invalidValue(request, EXPECTED_VALUE.checkbox);

  return { edn: String(isChecked), shown: String(isChecked) };
}

function dateTimeValue(request: ValueRequest): PropertyValue {
  const milliseconds = typeof request.value === 'string' ? parseDateTime(request.value) : null;
  if (milliseconds === null) throw invalidValue(request, EXPECTED_VALUE.dateTime);

  return { edn: String(milliseconds), shown: formatDateTime(milliseconds) };
}

async function dateValue(request: ValueRequest): Promise<PropertyValue> {
  const { property, value, notes } = request;
  const day = typeof value === 'string' ? parseDay(value.trim().replace(PAGE_LINK_WRAPPER, '$1')) : null;
  if (day === null) throw invalidValue(request, EXPECTED_VALUE.date);

  const journal = await notes.reader.journalByDay(day);

  if (!journal || !notes.canSee(journal)) {
    throw new ToolInputError(
      `There's no journal page for ${formatJournalDay(day)} yet. "${property.title}" can only point at an existing journal day (the user can open that day in Logseq once).`,
    );
  }

  return { edn: String(journal.id), shown: formatJournalDay(day) };
}

async function nodeValue(request: ValueRequest): Promise<PropertyValue> {
  const { value, notes } = request;
  if (typeof value !== 'string') throw invalidValue(request, EXPECTED_VALUE.node);

  const text = value.trim();
  const blockReference = BLOCK_REFERENCE.exec(text)?.[1] ?? (isUuid(text) ? text : null);

  if (blockReference !== null) {
    const { node } = await notes.block(blockReference);
    return { edn: String(node.id), shown: `((${node.uuid})) ${quoteText(node.title, MAX_QUOTED_TEXT_CHARS)}` };
  }

  const title = text.replace(LEADING_HASH, '').replace(PAGE_LINK_WRAPPER, '$1').trim();
  if (title === '') throw invalidValue(request, EXPECTED_VALUE.node);

  const page = await notes.page(title);
  return { edn: String(page.id), shown: `[[${page.title}]]` };
}

const VALUE_CONVERTERS: ReadonlyMap<string | null, (request: ValueRequest) => PropertyValue | Promise<PropertyValue>> =
  new Map<string | null, (request: ValueRequest) => PropertyValue | Promise<PropertyValue>>([
    ['default', textValue],
    ['url', textValue],
    ['number', numberValue],
    ['checkbox', checkboxValue],
    ['datetime', dateTimeValue],
    ['date', dateValue],
    ['node', nodeValue],
  ]);

/** Checks one value against the property's type and choices. */
export async function convertPropertyValue(request: ValueRequest): Promise<PropertyValue> {
  if (request.property.choices.length > 0) return choiceValue(request);

  const convert = VALUE_CONVERTERS.get(request.property.type ?? '');
  if (!convert) throw invalidValue(request, EXPECTED_VALUE.supported);

  return convert(request);
}
