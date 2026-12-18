import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseChatContext } from '../src/http/chat-request-parsers.ts';

const FIRST = '00000000-0000-4000-8000-000000000001';
const SECOND = '00000000-0000-4000-8000-000000000002';

test('new context items preserve metadata-only choices and merge duplicate UUIDs', () => {
  const parsed = parseChatContext({
    context: {
      items: [
        { uuid: FIRST.toUpperCase(), metadata: true, text: false },
        { uuid: FIRST, metadata: false, text: true },
        { uuid: SECOND, metadata: true, text: false },
      ],
    },
  });
  assert.deepEqual(parsed, {
    uuids: [FIRST, SECOND],
    items: [
      { uuid: FIRST, metadata: true, text: true },
      { uuid: SECOND, metadata: true, text: false },
    ],
  });
});

test('legacy page and block context remains a full attachment', () => {
  assert.deepEqual(parseChatContext({ context: { pageUuid: FIRST, blockUuids: [SECOND] } }), {
    uuids: [FIRST, SECOND],
    items: [
      { uuid: FIRST, metadata: true, text: true },
      { uuid: SECOND, metadata: true, text: true },
    ],
  });
});

test('context items require explicit boolean metadata and text flags', () => {
  assert.throws(
    () => parseChatContext({ context: { items: [{ uuid: FIRST, metadata: true }] } }),
    /needs boolean metadata and text/,
  );
  assert.equal(
    parseChatContext({
      context: { items: Array.from({ length: 21 }, () => ({ uuid: FIRST, metadata: true, text: false })) },
    }).items.length,
    1,
  );
});
