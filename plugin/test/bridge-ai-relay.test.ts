import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BridgeAiRelay } from '../src/app/bridge-ai-relay.ts';

const A = '00000000-0000-4000-8000-00000000000A';
const B = '00000000-0000-4000-8000-00000000000b';
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('only @ai blocks are reported, by id, once you have left them', async () => {
  const sent: string[][] = [];
  const texts: string[] = [];
  let editing: string | null = B;
  const relay = new BridgeAiRelay({
    send: async (notes) => {
      sent.push(notes.map((note) => note.uuid));
      texts.push(...notes.map((note) => note.text));
    },
    editingBlock: async () => editing,
    quietMs: 10,
  });
  relay.noteChanged([
    { uuid: A, text: '@ai what is due today?' },
    { uuid: B, text: 'still typing @ai wha' },
    { uuid: 'c', text: 'no mention, email@ai.com' },
  ]);
  await settle(30);
  assert.deepEqual(sent, [[A.toLowerCase()]], 'the block being edited waits');
  editing = null;
  await settle(30);
  assert.deepEqual(sent, [[A.toLowerCase()], [B.toLowerCase()]]);
  assert.deepEqual(
    texts,
    ['@ai what is due today?', 'still typing @ai wha'],
    "the text goes along for the panel's own note search",
  );
  relay.stop();
  relay.noteChanged([{ uuid: A, text: '@ai again' }]);
  await settle(30);
  assert.equal(sent.length, 2, 'nothing after stop');
});

test('a failed send is reported and does not stop later ones', async () => {
  const errors: unknown[] = [];
  let calls = 0;
  const relay = new BridgeAiRelay({
    send: async () => {
      calls += 1;
      if (calls === 1) throw new Error('Bridge offline');
    },
    editingBlock: async () => null,
    quietMs: 5,
    onError: (error) => errors.push(error),
  });
  relay.noteChanged([{ uuid: A, text: '@ai one' }]);
  await settle(20);
  relay.noteChanged([{ uuid: B, text: '@ai two' }]);
  await settle(20);
  assert.equal(calls, 2);
  assert.match(String(errors[0]), /offline/);
  relay.stop();
});
