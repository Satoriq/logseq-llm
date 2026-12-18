import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NativeRagRefreshScheduler } from '../src/engine/native-rag.ts';

function manualTimers() {
  const timers = new Map<number, () => void>();
  let next = 1;
  return {
    setTimer: (callback: () => void) => {
      const id = next++;
      timers.set(id, callback);
      return id;
    },
    clearTimer: (handle: unknown) => {
      timers.delete(handle as number);
    },
    pending: () => timers.size,
    async fire(): Promise<void> {
      const callbacks = [...timers.values()];
      timers.clear();
      for (const callback of callbacks) callback();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

const A = '00000000-0000-4000-8000-0000000000a1';
const B = '00000000-0000-4000-8000-0000000000b2';

test('DB changes never rebuild: without a refresh port they only report the missing blocks', async () => {
  const reported: number[] = [];
  const timers = manualTimers();
  const scheduler = new NativeRagRefreshScheduler({
    hasIndex: async () => true,
    onPending: (count) => reported.push(count),
    ...timers,
  });
  await scheduler.noteChanged([A, A, B, '', 7]);
  await scheduler.noteChanged([A]);
  assert.deepEqual(reported, [2, 2]);
  assert.equal(scheduler.pendingCount, 2);
  assert.equal(timers.pending(), 0, 'report-only mode schedules no work');
});

test('changes are ignored until an index was explicitly built', async () => {
  const reported: number[] = [];
  const scheduler = new NativeRagRefreshScheduler({
    hasIndex: async () => false,
    onPending: (count) => reported.push(count),
    refresh: async () => assert.fail('no refresh without an index'),
  });
  await scheduler.noteChanged([A]);
  assert.deepEqual(reported, []);
  assert.equal(scheduler.pendingCount, 0);
});

test('an incremental refresh gets exactly the changed blocks, after the user is quiet and not editing', async () => {
  const timers = manualTimers();
  const refreshed: string[][] = [];
  let editing = true;
  const reported: number[] = [];
  const scheduler = new NativeRagRefreshScheduler({
    hasIndex: async () => true,
    refresh: async (uuids) => {
      refreshed.push([...uuids]);
    },
    isEditing: async () => editing,
    onPending: (count) => reported.push(count),
    ...timers,
  });
  await scheduler.noteChanged([A]);
  await scheduler.noteChanged([B]);
  assert.equal(timers.pending(), 1, 'a new change restarts the single quiet timer');
  await timers.fire();
  assert.deepEqual(refreshed, [], 'still editing: wait again');
  assert.equal(timers.pending(), 1);
  editing = false;
  await timers.fire();
  assert.deepEqual(refreshed, [[A, B]]);
  assert.equal(scheduler.pendingCount, 0);
  assert.equal(reported.at(-1), 0);
});

test('a failed refresh keeps its blocks and waits for the next change instead of looping', async () => {
  const timers = manualTimers();
  const errors: unknown[] = [];
  const scheduler = new NativeRagRefreshScheduler({
    hasIndex: async () => true,
    refresh: async () => {
      throw new Error('WebGPU ran out of memory');
    },
    onError: (error) => errors.push(error),
    ...timers,
  });
  await scheduler.noteChanged([A]);
  await timers.fire();
  assert.equal(errors.length, 1);
  assert.equal(scheduler.pendingCount, 1);
  assert.equal(timers.pending(), 0, 'no automatic retry loop');
});

test('stop and clear drop pending work', async () => {
  const timers = manualTimers();
  const scheduler = new NativeRagRefreshScheduler({
    hasIndex: async () => true,
    refresh: async () => assert.fail('stopped'),
    ...timers,
  });
  await scheduler.noteChanged([A]);
  scheduler.clear();
  assert.equal(scheduler.pendingCount, 0);
  assert.equal(timers.pending(), 0);
  await scheduler.noteChanged([B]);
  scheduler.stop();
  await timers.fire();
  await scheduler.noteChanged([A]);
  assert.equal(scheduler.pendingCount, 0);
});
