import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AuditLog } from '../src/observability/audit-log/index.ts';
import { ChatStore } from '../src/chats/chat-store/index.ts';
import { TurnRunner } from '../src/chats/turn-runner/index.ts';
import { HttpError } from '../src/http/http-error.ts';
import { MAX_CLIENT_RETRIEVED_SOURCES, parseClientRetrieved } from '../src/http/chat-request-parsers.ts';
import type { Provider } from '../src/providers/provider-types.ts';
import type { NoteSources } from '../src/rag/note-sources.ts';

const UUID_A = '00000000-0000-4000-8000-0000000000a1';

test('the panel may send only bounded block references as retrieved sources', () => {
  assert.equal(parseClientRetrieved({}), undefined);
  assert.deepEqual(parseClientRetrieved({ retrieved: [] }), []);
  assert.deepEqual(parseClientRetrieved({ retrieved: [{ uuid: UUID_A.toUpperCase(), ordinal: 2 }] }), [
    { uuid: UUID_A, ordinal: 2 },
  ]);
  for (const retrieved of [
    'not a list',
    [{ uuid: 'not-a-uuid', ordinal: 0 }],
    [{ uuid: UUID_A, ordinal: -1 }],
    [{ uuid: UUID_A, ordinal: 1.5 }],
    [{ uuid: UUID_A, text: 'note text is never accepted here' }],
    Array.from({ length: MAX_CLIENT_RETRIEVED_SOURCES + 1 }, () => ({ uuid: UUID_A, ordinal: 0 })),
  ]) {
    assert.throws(() => parseClientRetrieved({ retrieved }), HttpError);
  }
});

test("a turn renders only the sources the panel found, in the model's own privacy view", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lsai-client-retrieval-'));
  const store = new ChatStore(dir);
  const chat = await store.create('native index');
  let mainContext = '';
  const rendered: Array<{ refs: { uuid: string; ordinal: number }[]; locality: string }> = [];
  const provider: Provider = {
    id: 'claude',
    label: 'Claude',
    locality: 'cloud',
    models: async () => [{ id: 'haiku', label: 'Haiku', efforts: ['auto'] }],
    runTurn: async (request) => {
      mainContext = request.retrievalContext ?? '';
      request.emit({ type: 'text.delta', text: 'Answer.' });
      return { stopReason: 'end' };
    },
  };
  const notes: Pick<NoteSources, 'render'> = {
    render: async (refs, locality) => {
      rendered.push({ refs: [...refs], locality });
      return {
        text: '<retrieved_notes>LIVE NOTE RENDERED BY THE BRIDGE</retrieved_notes>',
        sources: [{ uuid: UUID_A, label: 'Project' }],
        sentUuidsBySource: [[UUID_A]],
        sentUuids: [UUID_A],
      };
    },
  };
  const turns = new TurnRunner({
    store,
    providers: [provider],
    audit: new AuditLog(join(dir, 'audit.jsonl')),
    epoch: 'client-retrieval',
    notes,
  });
  const started = await turns.start(chat.id, {
    text: 'When is the launch?',
    providerId: 'claude',
    model: 'haiku',
    effort: 'auto',
    contextUuids: [],
    retrieved: [{ uuid: UUID_A, ordinal: 1 }],
  });
  await started.done;
  assert.deepEqual(rendered, [{ refs: [{ uuid: UUID_A, ordinal: 1 }], locality: 'cloud' }]);
  assert.equal(mainContext, '<retrieved_notes>LIVE NOTE RENDERED BY THE BRIDGE</retrieved_notes>');
  const stored = await store.messages(chat.id);
  assert.deepEqual(stored.at(-2)?.meta?.ragSources, [{ uuid: UUID_A, label: 'Project' }]);
});
