import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SpeechModelSession } from '../src/engine/speech/speech-model-session.ts';
import type { SpeechTimers, SpeechWorker } from '../src/engine/speech/speech-model-session.ts';

const PARAKEET = 'parakeet-id';
const NANO = 'nano-id';

class FakeSpeechWorker implements SpeechWorker {
  readonly calls: string[] = [];
  async prepareSpeechModel(model: string): Promise<void> {
    this.calls.push(`prepare:${model}`);
  }
  async transcribeSpeech(model: string, samples: Float32Array): Promise<string> {
    this.calls.push(`transcribe:${model}:${samples.length}`);
    return 'hello';
  }
  async releaseSpeechModel(): Promise<boolean> {
    this.calls.push('release');
    return true;
  }
}

const model = () => PARAKEET;

class ManualTimers implements SpeechTimers {
  pending = new Map<number, { callback: () => void; delayMs: number }>();
  #nextHandle = 1;
  set(callback: () => void, delayMs: number): unknown {
    const handle = this.#nextHandle++;
    this.pending.set(handle, { callback, delayMs });
    return handle;
  }
  clear(handle: unknown): void {
    this.pending.delete(handle as number);
  }
  fireAll(): void {
    const due = [...this.pending.values()];
    this.pending.clear();
    for (const timer of due) timer.callback();
  }
}

test('a dictation loads the model, and it is released only after the idle delay', async () => {
  const worker = new FakeSpeechWorker();
  const timers = new ManualTimers();
  const session = new SpeechModelSession({ worker: () => worker, model, timers, releaseDelayMs: () => 5000 });
  await session.prepare();
  assert.equal(timers.pending.size, 0, 'no release is scheduled while recording');
  assert.equal(await session.transcribe(new Float32Array(8000)), 'hello');
  assert.deepEqual(
    [...timers.pending.values()].map((timer) => timer.delayMs),
    [5000],
  );
  timers.fireAll();
  await Promise.resolve();
  assert.deepEqual(worker.calls, [`prepare:${PARAKEET}`, `transcribe:${PARAKEET}:8000`, 'release']);
});

test('another dictation before the delay keeps the model loaded', async () => {
  const worker = new FakeSpeechWorker();
  const timers = new ManualTimers();
  const session = new SpeechModelSession({ worker: () => worker, model, timers });
  await session.transcribe(new Float32Array(8000));
  await session.prepare();
  assert.equal(timers.pending.size, 0);
  assert.ok(!worker.calls.includes('release'));
});

test('a restarted worker is not asked to release a model it never loaded', async () => {
  let worker = new FakeSpeechWorker();
  const first = worker;
  const session = new SpeechModelSession({ worker: () => worker, model, timers: new ManualTimers() });
  await session.prepare();
  worker = new FakeSpeechWorker();
  await session.release();
  assert.deepEqual(first.calls, [`prepare:${PARAKEET}`]);
  assert.deepEqual(worker.calls, []);
});

test('release errors are reported, not thrown', async () => {
  const worker = new FakeSpeechWorker();
  worker.releaseSpeechModel = async () => {
    throw new Error('worker gone');
  };
  const errors: unknown[] = [];
  const session = new SpeechModelSession({
    worker: () => worker,
    model,
    timers: new ManualTimers(),
    onReleaseError: (error) => errors.push(error),
  });
  await session.prepare();
  await session.release();
  assert.equal(errors.length, 1);
});

test('each dictation uses the voice model the settings name at that moment', async () => {
  const worker = new FakeSpeechWorker();
  let chosen = PARAKEET;
  const session = new SpeechModelSession({ worker: () => worker, model: () => chosen, timers: new ManualTimers() });
  await session.prepare();
  chosen = NANO;
  await session.transcribe(new Float32Array(8000));
  assert.deepEqual(worker.calls, [`prepare:${PARAKEET}`, `transcribe:${NANO}:8000`]);
});

test('a delay of 0 releases right after the dictation, and null keeps the model loaded', async () => {
  const worker = new FakeSpeechWorker();
  const timers = new ManualTimers();
  let delayMs: number | null = 0;
  const session = new SpeechModelSession({ worker: () => worker, model, timers, releaseDelayMs: () => delayMs });
  await session.transcribe(new Float32Array(8000));
  assert.deepEqual(
    [...timers.pending.values()].map((timer) => timer.delayMs),
    [0],
  );
  timers.fireAll();
  delayMs = null;
  await session.transcribe(new Float32Array(8000));
  assert.equal(timers.pending.size, 0, 'nothing is scheduled while the setting keeps the model');
});

test('a release that leaves the worker empty is reported, so the worker can be ended', async () => {
  const worker = new FakeSpeechWorker();
  const emptied: SpeechWorker[] = [];
  const session = new SpeechModelSession({
    worker: () => worker,
    model,
    timers: new ManualTimers(),
    onWorkerEmpty: (empty) => emptied.push(empty),
  });
  await session.prepare();
  await session.release();
  assert.deepEqual(emptied, [worker]);
  worker.releaseSpeechModel = async () => false;
  await session.prepare();
  await session.release();
  assert.equal(emptied.length, 1, 'a worker that still holds another model is kept');
});
