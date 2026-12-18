import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BridgeClient } from '../src/transport/bridge-client/index.ts';
import type { SendInput } from '../src/transport/bridge-client/index.ts';

test('the panel client sends what prepareSend returns (native-index references added last)', async () => {
  let body: Record<string, unknown> | null = null;
  const client = new BridgeClient({
    baseUrl: 'http://127.0.0.1:47615',
    token: 'test-token',
    fetchImpl: (async (_url: string, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ turnId: 't1', queued: false, queuePosition: 0 }), {
        status: 202,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch,
    prepareSend: async (input: SendInput) => ({
      ...input,
      retrieved: [{ uuid: '00000000-0000-4000-8000-0000000000a1', ordinal: 0 }],
    }),
  });
  const input: SendInput = {
    text: 'When is the launch?',
    provider: 'claude',
    model: 'haiku',
    effort: 'auto',
    context: {},
  };
  assert.deepEqual(await client.send('00000000-0000-4000-8000-000000000001', input), {
    turnId: 't1',
    queued: false,
    queuePosition: 0,
  });
  assert.deepEqual((body as Record<string, unknown> | null)?.retrieved, [
    { uuid: '00000000-0000-4000-8000-0000000000a1', ordinal: 0 },
  ]);
  assert.equal((body as Record<string, unknown> | null)?.text, 'When is the launch?');
});
