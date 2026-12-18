import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WarningLog, WARNING_FILE } from '../src/shared/warning-log/index.ts';
import { warningLine } from '../src/shared/warning-log/details.ts';

test('support data includes the failing selection, measurements and stack locations without private text', () => {
  const error = new Error('PRIVATE');
  error.stack = 'Error: PRIVATE\n at send (/Users/PRIVATE/index.js:34:56)';
  const line = warningLine(
    'Could not send: unknown model "PRIVATE" HTTP 429 after 1200 ms. Authorization: Bearer PRIVATE https://PRIVATE',
    { source: 'send', error, provider: 'codex', model: 'gpt-6.2-sol', status: 429 },
    { settings: { bridgeToken: 'PRIVATE', apiToolRounds: 0, graph: 'PRIVATE' }, bridge: '1.2.3' },
  );
  const data = JSON.parse(line);
  assert.equal(data.model, 'gpt-6.2-sol');
  assert.equal(data.limits.apiToolRounds, 0);
  assert.equal(data.status, 429);
  assert.match(data.message, /unknown model/i);
  assert.deepEqual(data.measurements, ['1200 ms']);
  assert.deepEqual(data.frames, ['index.js:34:56']);
  assert.doesNotMatch(line, /PRIVATE|Bearer|Users|Authorization|https:/);
});

test('simultaneous warnings preserve order, survive restart and recover after a storage error', async () => {
  let text = '';
  let failures = 0;
  let fail = true;
  const storage = {
    hasItem: async () => Boolean(text),
    getItem: async () => text,
    setItem: async (key: string, value: string) => {
      assert.equal(key, WARNING_FILE);
      if (fail) throw new Error('full');
      text = value;
    },
  };
  const log = new WarningLog(storage, () => failures++);
  await log.record('1');
  await log.record('2');
  assert.equal(failures, 1);
  fail = false;
  await Promise.all([log.record('3'), log.record('4')]);
  await new WarningLog(storage, () => assert.fail()).record('5');
  assert.equal(text, '3\n4\n5\n');
});

import { showLimitPopup } from '../src/chat/chat-view/limit-popup.ts';

test('graph failures stay in the transcript even when translated wording contains limit keywords', () => {
  const context = { source: 'chat', code: 'context.graph_read' } as const;
  showLimitPopup({} as Document, 'Context limit exceeded, notes omitted', { context });
  assert.equal(JSON.parse(warningLine('PRIVATE', context, { settings: {} })).code, context.code);
});

import { errorDocumentPath } from '../src/app/bridge-service/desktop-api.ts';

test('Open Error logs uses the fixed local Bridge path on each desktop platform', () => {
  const host = (dotConfigRoot: string) => ({ LSPluginCore: { options: { dotConfigRoot } } });
  assert.equal(
    errorDocumentPath(host('/Users/test/.logseq'), 'macos'),
    '/Users/test/Library/Application Support/logseq-ai/logs/Errors.md',
  );
  assert.equal(
    errorDocumentPath(host('/home/test/.logseq'), 'linux'),
    '/home/test/.local/share/logseq-ai/logs/Errors.md',
  );
  assert.equal(
    errorDocumentPath(host('C:\\Users\\Test User\\.logseq'), 'windows'),
    'C:/Users/Test User/.local/share/logseq-ai/logs/Errors.md',
  );
  assert.equal(errorDocumentPath({}, 'linux'), null);
});

import { onChatNotification } from '../src/chat/chat-view/limit-popup.ts';
test('Claude notification reaches Logseq without triggering a limit warning', () => {
  const messages: string[] = [];
  onChatNotification((message) => messages.push(message));
  showLimitPopup({} as Document, 'Context limit check complete', {
    context: { source: 'chat', code: 'chat.notification' },
  });
  assert.deepEqual(messages, ['Context limit check complete']);
});
