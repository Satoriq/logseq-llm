import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PropertyInfo } from '../src/graph/graph-entities.ts';
import { ToolInputError } from '../src/tools/tool-contracts.ts';
import {
  normalizeHttpUrlPropertyValue,
  normalizeLegacyUrlPropertyValue,
  requireWritableProperty,
} from '../src/tools/write-rules/index.ts';
import type { PropertyWriteMessages } from '../src/tools/write-rules/index.ts';

const WEBSITE_TITLE = 'Website';

const website: PropertyInfo = {
  id: 1,
  ident: 'user.property/website',
  title: WEBSITE_TITLE,
  type: 'url',
  many: false,
  builtIn: false,
  choices: [],
};

const messages: PropertyWriteMessages = {
  missing: (name) => `missing ${name}`,
  protected: (property) => `protected ${property.title}`,
  unsupported: (property) => `unsupported ${property.title}`,
};

test('URL write rules preserve the documented legacy and strict policies', () => {
  const javascriptUrl = 'javascript://example.test/action';
  assert.equal(normalizeLegacyUrlPropertyValue(javascriptUrl), javascriptUrl);
  assert.equal(normalizeHttpUrlPropertyValue(javascriptUrl), null);
  assert.equal(normalizeHttpUrlPropertyValue('https://example.test/action'), 'https://example.test/action');
  assert.equal(normalizeLegacyUrlPropertyValue('not a URL'), null);
});

test('writable property lookup applies missing, protected, and settable checks centrally', () => {
  const properties = new Map([[website.ident, website]]);
  const options = { properties, isProtectedProperty: (title: string) => title === 'Private', messages };

  assert.equal(requireWritableProperty({ ...options, name: 'website' }), website);
  assert.throws(() => requireWritableProperty({ ...options, name: 'missing' }), ToolInputError);
  assert.throws(
    () => requireWritableProperty({ ...options, name: 'website', isProtectedProperty: () => true }),
    /protected Website/,
  );
});
