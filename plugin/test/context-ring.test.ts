import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextFraction, contextRedness } from '../src/shared/context-ring/index.ts';

test('the ring fills with the share of the window used, and nothing when the window is unknown', () => {
  assert.equal(contextFraction({ used: 5063, window: 32768 }), 5063 / 32768);
  assert.equal(contextFraction({ used: 9840, window: 1_000_000 }), 0.00984);
  assert.equal(contextFraction({ used: 50_000, window: 32768 }), 1);
  assert.equal(contextFraction({ used: 10, window: 0 }), 0);
  assert.equal(contextFraction(null), 0);
});

test('the ring stays neutral up to half full, then reddens, fully red from 90%', () => {
  assert.equal(contextRedness(0.15), 0);
  assert.equal(contextRedness(0.5), 0);
  assert.ok(Math.abs(contextRedness(0.7) - 0.5) < 1e-9);
  assert.equal(contextRedness(0.9), 1);
  assert.equal(contextRedness(1), 1);
});
