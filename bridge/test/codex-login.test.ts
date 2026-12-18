import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCodexLogin } from '../src/providers/codex-cli-provider/codex-process.ts';

test('Codex login reports only confirmed sign-in states', () => {
  assert.equal(parseCodexLogin('warning\nLogged in using ChatGPT\r\n', true), 'chatgpt');
  assert.equal(parseCodexLogin('Logged in with an API key - redacted', true), 'api-key');
  assert.equal(parseCodexLogin('Not logged in\n', false), 'signed-out');
  assert.equal(parseCodexLogin('Logged in using ChatGPT', false), 'unknown');
  assert.equal(parseCodexLogin('unrecognized command', false), 'unknown');
});
