import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ToolInputError } from '../src/engine/tool-runner/index.ts';
import { canSet, parseDateTime, parseDay, resolveProperty, typeLabel } from '../../core/src/graph/graph-properties.ts';
import type { PropertyInfo } from '../../core/src/graph/graph-entities.ts';

function property(overrides: Partial<PropertyInfo> = {}): PropertyInfo {
  return {
    id: 1,
    ident: 'user.property/project',
    title: 'Project',
    type: 'node',
    many: false,
    builtIn: false,
    choices: [],
    ...overrides,
  };
}

test('plugin engine shares browser-safe property semantics without a graph caller', () => {
  const user = property();
  const priority = property({
    id: 2,
    ident: 'logseq.property/priority',
    title: 'Priority',
    builtIn: true,
    type: 'default',
    choices: [{ id: 3, title: 'High' }],
  });
  const unknownBuiltIn = property({
    id: 4,
    ident: 'logseq.property/created-at',
    title: 'Created at',
    builtIn: true,
    type: 'datetime',
  });
  const properties = new Map([
    [user.ident, user],
    [priority.ident, priority],
    [unknownBuiltIn.ident, unknownBuiltIn],
  ]);

  assert.equal(canSet(user), true);
  assert.equal(canSet(priority), true);
  assert.equal(canSet(unknownBuiltIn), false);
  assert.equal(typeLabel(user), 'link to a page ([[Title]]) or block ((uuid))');
  assert.equal(typeLabel(priority), 'one of: High');
  assert.equal(resolveProperty(properties, ' project:: '), user);
  assert.equal(resolveProperty(properties, priority.ident), priority);
  assert.equal(parseDay('2026-11-05'), 20261105);
  assert.equal(parseDay('2026-02-30'), null);
  assert.equal(parseDateTime('2026-11-05T14:30'), new Date(2026, 10, 5, 14, 30).getTime());
});

test('shared property resolver keeps ambiguous user titles fail-closed', () => {
  const first = property({ ident: 'user.property/project-a' });
  const second = property({ id: 2, ident: 'user.property/project-b' });
  assert.throws(
    () =>
      resolveProperty(
        new Map([
          [first.ident, first],
          [second.ident, second],
        ]),
        'Project',
      ),
    ToolInputError,
  );
});
