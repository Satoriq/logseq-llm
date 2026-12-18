import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NativeHuggingFaceChat } from '../src/engine/native-huggingface-chat.ts';
import {
  NATIVE_CHAT_MAX_PROMPT_TOKENS,
  NATIVE_CHAT_MODEL,
  NATIVE_CHAT_MODELS,
} from '../src/engine/gpu/native-huggingface-runtime.ts';
import type { NativeChatMessage, NativeChatPrompt } from '../src/engine/gpu/native-huggingface-runtime.ts';
import type { GpuWorkerClient, NativeChatGenerationControls } from '../src/engine/gpu/gpu-worker-client.ts';

const tool = {
  type: 'function' as const,
  function: {
    name: 'search_pages',
    description: 'Search page titles.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
};

function request(text: string, overrides: Record<string, unknown> = {}) {
  return {
    model: NATIVE_CHAT_MODEL.id,
    messages: [
      { role: 'system' as const, content: 'Answer plainly.' },
      { role: 'user' as const, content: text },
    ],
    tools: [tool],
    contextTokens: 5632,
    signal: new AbortController().signal,
    ...overrides,
  };
}

/** One "token" per four characters, plus a small per-message template cost. */
function fakeCount(messages: readonly NativeChatMessage[]): number {
  return messages.reduce((total, message) => total + Math.ceil(message.content.length / 4) + 4, 0);
}

function fakeWorker(overrides: Partial<Record<keyof GpuWorkerClient, unknown>> = {}) {
  const generated: NativeChatMessage[][] = [];
  const worker = {
    prepareNativeChatModel: async () => undefined,
    countChatTokens: async (_model: string, { messages }: NativeChatPrompt) => fakeCount(messages),
    generateChat: async (_model: string, { messages }: NativeChatPrompt) => {
      generated.push([...messages]);
      return { text: 'Hello!', toolCalls: [] };
    },
    ...overrides,
  } as unknown as GpuWorkerClient;
  return { worker, generated };
}

test('native Qwen does not serialize tool schemas for a greeting', async () => {
  let attachedTools: unknown;
  const { worker } = fakeWorker({
    generateChat: async (_model: unknown, { tools }: NativeChatPrompt) => {
      attachedTools = tools;
      return { text: 'Hello!', toolCalls: [] };
    },
  });
  const chat = new NativeHuggingFaceChat({ worker: () => worker });

  const completion = await chat.completeToolRound(request('say hello'));

  assert.equal(completion.text, 'Hello!');
  assert.equal(attachedTools, undefined);
});

test('tools are picked by word forms in English and Ukrainian, and tagging gets the one bulk tool', async () => {
  const names = [
    'search_pages',
    'get_page',
    'append_blocks',
    'update_block',
    'create_page',
    'rename_page',
    'remove_blocks',
    'remove_pages',
    'move_blocks',
    'update_tags_and_properties',
  ];
  const tools = names.map((name) => ({ ...tool, function: { ...tool.function, name } }));
  const offered = async (text: string): Promise<string[]> => {
    let attached: NativeChatPrompt['tools'];
    const { worker } = fakeWorker({
      generateChat: async (_model: unknown, { tools: given }: NativeChatPrompt) => {
        attached = given;
        return { text: 'ok', toolCalls: [] };
      },
    });
    await new NativeHuggingFaceChat({ worker: () => worker }).completeToolRound(request(text, { tools }));
    return (attached ?? []).map((entry) => entry.function.name).sort();
  };
  const tagging = ['get_page', 'search_pages', 'update_tags_and_properties'];
  assert.deepEqual(
    await offered('Add tags #book to these pages'),
    tagging,
    '"tags" counts, and adding a tag is not new text',
  );
  assert.deepEqual(await offered('set the properties of these blocks'), tagging);
  assert.deepEqual(await offered('Додай тег #книга до цих сторінок'), tagging, 'Ukrainian');
  assert.deepEqual(await offered('зміни властивості цих блоків'), [
    'get_page',
    'search_pages',
    'update_block',
    'update_tags_and_properties',
  ]);
  assert.deepEqual(await offered('знайди нотатки про яблука'), ['get_page', 'search_pages']);
  assert.deepEqual(await offered('видали цей блок'), ['get_page', 'remove_blocks', 'remove_pages', 'search_pages']);
  assert.deepEqual(await offered('Перейменуй сторінку'), ['get_page', 'rename_page', 'search_pages']);
  assert.deepEqual(
    await offered('add a new block tagged #idea'),
    ['append_blocks', 'get_page', 'search_pages', 'update_tags_and_properties'],
    'something new keeps append',
  );
  assert.deepEqual(await offered('привіт'), [], 'a greeting gets no tools');
});

test('a model whose tool calls cannot be read back is offered no tools', async () => {
  const lfm2 = NATIVE_CHAT_MODELS.find((model) => model.id.includes('LFM2'));
  assert.ok(lfm2 && lfm2.tools === false);
  let attachedTools: unknown = 'unset';
  const { worker } = fakeWorker({
    generateChat: async (_model: unknown, { tools }: NativeChatPrompt) => {
      attachedTools = tools;
      return { text: 'Plain answer.', toolCalls: [] };
    },
  });
  const chat = new NativeHuggingFaceChat({ worker: () => worker });
  await chat.completeToolRound(request('search my notes for the plan', { model: lfm2.id }));
  assert.equal(attachedTools, undefined);
});

test('a WebGPU allocation failure resets the worker and permits a fresh retry', async () => {
  let prepares = 0;
  let calls = 0;
  let resets = 0;
  const { worker } = fakeWorker({
    prepareNativeChatModel: async () => {
      prepares += 1;
    },
    generateChat: async () => {
      calls += 1;
      if (calls === 1) throw new Error('WebGPU device error: Failed to allocate memory for buffer mapping');
      return { text: 'Recovered.', toolCalls: [] };
    },
  });
  const chat = new NativeHuggingFaceChat({
    worker: () => worker,
    resetWorker: () => {
      resets += 1;
    },
  });

  await assert.rejects(() => chat.completeToolRound(request('say hello')), /native worker was reset/);
  assert.equal(chat.status(), 'not-prepared');
  assert.equal(resets, 1);

  assert.equal((await chat.completeToolRound(request('say hello'))).text, 'Recovered.');
  assert.equal(prepares, 2);
});

test('the prompt is fitted with real token counts: note context goes first, then the oldest history', async () => {
  const { worker, generated } = fakeWorker();
  const passage = (label: string) => ({ uuid: label, label, text: `${label} `.repeat(400) });
  const chat = new NativeHuggingFaceChat({
    worker: () => worker,
    retrieve: async () => ({
      text: 'unused',
      sources: [],
      passages: [passage('best'), passage('second'), passage('third')],
    }),
  });
  const history = Array.from({ length: 6 }, (_, index) => ({
    role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
    content: `old turn ${index} `.repeat(120),
  }));
  await chat.complete({
    ...request('What did we decide about the launch?'),
    messages: [
      { role: 'system' as const, content: 'Answer plainly.' },
      ...history,
      { role: 'user' as const, content: 'What did we decide about the launch?' },
    ],
  });
  const sent = generated[0]!;
  assert.ok(fakeCount(sent) <= NATIVE_CHAT_MAX_PROMPT_TOKENS);
  assert.equal(sent[0]?.content, 'Answer plainly.', 'the system prompt is kept');
  const last = sent.at(-1)!;
  assert.ok(last.content.endsWith('What did we decide about the launch?'), 'the question is kept');
  assert.ok(!last.content.includes('third'), 'the least relevant passage went first');
  assert.equal(sent[1]?.role, 'user', 'remaining history stays user-led');
});

test('a long current-turn tool result is shortened, and an oversized question fails clearly', async () => {
  const { worker, generated } = fakeWorker();
  const chat = new NativeHuggingFaceChat({ worker: () => worker });
  await chat.completeToolRound({
    ...request('read my project page'),
    messages: [
      { role: 'system' as const, content: 'Answer plainly.' },
      { role: 'user' as const, content: 'read my project page' },
      {
        role: 'assistant' as const,
        content: '',
        toolCalls: [{ function: { name: 'get_page', arguments: { title: 'Project' } } }],
      },
      { role: 'tool' as const, toolName: 'get_page', content: 'line of the page '.repeat(800) },
    ],
  });
  const toolMessage = generated[0]!.find((message) => message.role === 'tool')!;
  assert.match(toolMessage.content, /shortened to fit the browser-local model/);
  assert.ok(fakeCount(generated[0]!) <= NATIVE_CHAT_MAX_PROMPT_TOKENS);

  await assert.rejects(() => chat.complete(request('x'.repeat(8_000))), /accept at most 1536/);
});

test('reply text streams to the turn listener, rounds are separated, and a cut-off reply says so', async () => {
  let round = 0;
  const { worker } = fakeWorker({
    generateChat: async (_model: unknown, _prompt: unknown, controls: NativeChatGenerationControls) => {
      round += 1;
      for (const piece of round === 1 ? ['\n Looking', ' it up.'] : ['Found', ' it.']) controls.onText?.(piece);
      return round === 1
        ? { text: 'Looking it up.', toolCalls: [] }
        : { text: 'Found it.', toolCalls: [], truncated: true };
    },
  });
  const chat = new NativeHuggingFaceChat({ worker: () => worker });
  const signal = new AbortController().signal;
  const streamed: string[] = [];
  const stop = chat.streamTo(signal, (text) => streamed.push(text));
  await chat.complete(request('say hello', { signal }));
  const second = await chat.complete(request('say hello', { signal }));
  stop();
  assert.equal(streamed.join(''), 'Looking it up.\n\nFound it.');
  assert.equal(second.doneReason, 'length');
  await chat.complete(request('say hello', { signal }));
  assert.equal(streamed.join(''), 'Looking it up.\n\nFound it.', 'nothing streams after unsubscribing');
});

test('attached images reach the token count and the generation of an image model, and a text-only model refuses them', async () => {
  const counted: unknown[] = [];
  const generated: unknown[] = [];
  const { worker } = fakeWorker({
    countChatTokens: async (_model: string, { messages, images }: NativeChatPrompt) => {
      counted.push(images);
      return fakeCount(messages) + 200;
    },
    generateChat: async (_model: unknown, { images }: NativeChatPrompt) => {
      generated.push(images);
      return { text: 'A red square.', toolCalls: [] };
    },
  });
  const chat = new NativeHuggingFaceChat({ worker: () => worker });
  const signal = new AbortController().signal;
  const image = { mediaType: 'image/png', data: 'iVBORw0KGgo=' };
  const detach = chat.attachImages(signal, [image]);
  assert.equal((await chat.complete(request('what is in this image?', { signal }))).text, 'A red square.');
  assert.deepEqual(counted, [[image]]);
  assert.deepEqual(generated, [[image]]);
  const textOnly = NATIVE_CHAT_MODELS.find((model) => !model.images)!;
  await assert.rejects(
    () => chat.complete(request('what is in this image?', { signal, model: textOnly.id })),
    /reads text only/,
  );
  detach();
  await chat.complete(request('and now?', { signal }));
  assert.equal(generated.at(-1), undefined, 'detached images are not sent again');
});

test('prompt preview leaves the local model idle and captures the first fitted input', async () => {
  const { worker, generated } = fakeWorker();
  const chat = new NativeHuggingFaceChat({ worker: () => worker });
  const input = request('hello');
  const preview = await chat.preview(input);
  assert.equal(generated.length, 0);
  assert.equal(chat.status(input.model), 'not-prepared');
  assert.equal(preview.sections.at(-1)?.text, 'hello');
  const receipts: string[] = [];
  chat.capture(input.signal, (view) => receipts.push(view.sections.at(-1)?.text ?? ''));
  await chat.completeToolRound(input);
  assert.deepEqual(receipts, ['hello']);
});
