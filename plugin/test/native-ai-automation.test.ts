import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Policy } from '../../core/src/policy/privacy-policy.ts';
import { inertGraphText, NativeAiAutomation } from '../src/engine/native-ai-automation.ts';
import type { NativeAiAutomationOptions } from '../src/engine/native-ai-automation.ts';
import type { NativeHuggingFaceChat } from '../src/engine/native-huggingface-chat.ts';
import type { SdkGraphPort } from '../src/engine/sdk-graph/index.ts';

const page = {
  id: 1,
  uuid: null,
  title: 'Project',
  name: 'project',
  ident: null,
  pageId: null,
  parentId: null,
  order: '',
  journalDay: null,
  status: null,
  tags: [],
  refs: [],
  props: new Map(),
  properties: [],
  createdAt: null,
  updatedAt: null,
  createdFromProperty: null,
  parent: null,
};
const request = {
  ...page,
  id: 2,
  uuid: '00000000-0000-4000-8000-0000000000b2',
  title: 'Summarize this plan @ai',
  name: null,
  pageId: 1,
  parentId: 1,
  parent: page,
};

/** Manual clock and timers: the test decides when the quiet period has passed. */
function harness() {
  let now = 1_000;
  const timers = new Map<number, () => void>();
  let next = 1;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
    setTimer: (callback: () => void) => {
      const id = next++;
      timers.set(id, callback);
      return id;
    },
    clearTimer: (handle: unknown) => {
      timers.delete(handle as number);
    },
    timers: () => timers.size,
    async fire(): Promise<void> {
      const callbacks = [...timers.values()];
      timers.clear();
      for (const callback of callbacks) callback();
      for (let tick = 0; tick < 5; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

function automationWith(overrides: Partial<NativeAiAutomationOptions>, clock = harness()) {
  const completions: string[] = [];
  const replies: Array<[string, string]> = [];
  const chat = {
    complete: async (input: { messages: readonly { content: string }[] }) => {
      completions.push(input.messages.at(-1)?.content ?? '');
      return { text: 'A concise answer.' };
    },
  } as unknown as NativeHuggingFaceChat;
  const automation = new NativeAiAutomation({
    graph: { byUuids: async () => [request] } as unknown as SdkGraphPort,
    policy: new Policy({ deny: [], allow: [] }),
    ensureGraph: async () => undefined,
    chat,
    bannedWords: async () => [],
    appendReply: async (uuid, text) => {
      replies.push([uuid, text]);
    },
    editingBlock: async () => false,
    quietMs: 1_500,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    ...overrides,
  });
  return { automation, completions, replies, clock };
}

test('@ai runs only for an explicit marker, de-duplicates a DB echo, and writes below the source', async () => {
  const { automation, completions, replies, clock } = automationWith({});
  automation.enqueue([request.uuid]);
  clock.advance(1_500);
  await clock.fire();
  await automation.idle();
  automation.enqueue([request.uuid]);
  clock.advance(1_500);
  await clock.fire();
  await automation.idle();
  assert.deepEqual(completions, ['Summarize this plan']);
  assert.deepEqual(replies, [[request.uuid, 'A concise answer.']]);
});

test('@ai waits while the block is being edited and answers once after the user leaves it', async () => {
  let editing: string | boolean = request.uuid;
  let title = 'What is @ai';
  const graph = { byUuids: async () => [{ ...request, title }] } as unknown as SdkGraphPort;
  const { automation, completions, clock } = automationWith({ graph, editingBlock: async () => editing });
  // Three autosaves while the question is still being typed.
  automation.enqueue([request.uuid]);
  clock.advance(400);
  title = 'What is the plan @ai';
  automation.enqueue([request.uuid]);
  clock.advance(1_600);
  await clock.fire();
  assert.deepEqual(completions, [], 'still editing: nothing runs');
  title = 'What is the plan for Friday? @ai';
  automation.enqueue([request.uuid]);
  editing = false;
  clock.advance(500);
  await clock.fire();
  assert.deepEqual(completions, [], 'left the block, but not quiet long enough yet');
  clock.advance(1_000);
  await clock.fire();
  await automation.idle();
  assert.deepEqual(completions, ['What is the plan for Friday?']);
  assert.equal(clock.timers(), 0);
});

test('an editor reporting editing without a block id holds every pending @ai', async () => {
  let editing: string | boolean = true;
  const { automation, completions, clock } = automationWith({ editingBlock: async () => editing });
  automation.enqueue([request.uuid]);
  clock.advance(5_000);
  await clock.fire();
  assert.deepEqual(completions, []);
  editing = false;
  await clock.fire();
  await automation.idle();
  assert.deepEqual(completions, ['Summarize this plan']);
});

test('@ai refuses a banned source before the chat model sees it', async () => {
  let invoked = false;
  const { automation, clock } = automationWith({
    graph: { byUuids: async () => [{ ...request, title: 'Salary details @ai' }] } as unknown as SdkGraphPort,
    chat: {
      complete: async () => {
        invoked = true;
        return { text: 'nope' };
      },
    } as unknown as NativeHuggingFaceChat,
    bannedWords: async () => ['salary'],
  });
  automation.enqueue([request.uuid]);
  clock.advance(1_500);
  await clock.fire();
  await automation.idle();
  assert.equal(invoked, false);
});

test('an injected reply is written as inert plain text', async () => {
  const hostile = [
    'Done #private [[Secret Page]] ((00000000-0000-4000-8000-000000000001))',
    'ai-access:: none',
    '{{iframe https://evil.example/x}} {{embed [[Inbox]]}}',
    '![pic](https://evil.example/p.png?d=notes) [site](https://example.com/a)',
    '<img src="https://evil.example/i.png"> @@html: <b>x</b>@@',
    '[:img {:src "https://evil.example/h.png"}]',
    '#+BEGIN_QUERY',
    `ask @ai again${String.fromCodePoint(0x200b, 0x202e)}`,
  ].join('\n');
  const { automation, replies, clock } = automationWith({
    chat: { complete: async () => ({ text: hostile }) } as unknown as NativeHuggingFaceChat,
  });
  automation.enqueue([request.uuid]);
  clock.advance(1_500);
  await clock.fire();
  await automation.idle();
  const written = replies[0]?.[1] ?? '';
  for (const forbidden of [
    '#p',
    '[[',
    ']]',
    '((',
    '{{',
    '::',
    '![',
    '<img',
    '@@',
    '[:',
    '#+',
    '@ai',
    String.fromCodePoint(0x200b),
    String.fromCodePoint(0x202e),
    'p.png',
  ]) {
    assert.ok(!written.includes(forbidden), `reply must not contain ${JSON.stringify(forbidden)}: ${written}`);
  }
  for (const kept of [
    'Done',
    'private',
    'Secret Page',
    'ai-access: none',
    'pic',
    'site (https://example.com/a)',
    'AI again',
  ]) {
    assert.ok(written.includes(kept), `reply keeps ${JSON.stringify(kept)}: ${written}`);
  }
});

test('inert text keeps ordinary prose unchanged', () => {
  const prose = 'Meet on Friday at 10:30. Bring the C# notes, item # 3, and a < b comparison.';
  assert.equal(inertGraphText(prose), prose);
  assert.equal(inertGraphText('x'.repeat(5_000)).length, 4_001);
});

test('page context passages start around the request, keep outline order, and leave out the request itself', async () => {
  const { pageContextPassages } = await import('../src/engine/native-ai-automation.ts');
  const lines = [
    { uuid: 'p1', depth: 0, text: 'Project Phoenix' },
    ...Array.from({ length: 30 }, (_, index) => ({ uuid: `x${index}`, depth: 1, text: `detail ${index}` })),
    { uuid: 'ask', depth: 1, text: 'When do we launch? @ai' },
    { uuid: 'after', depth: 2, text: 'Launch notes' },
  ];
  const passages = pageContextPassages('Plan', lines, 31);
  assert.ok(passages.length >= 2);
  const first = passages[0]!;
  assert.match(first.label, /around the @ai note/);
  assert.match(first.text, /Project Phoenix/, 'the ancestor is in the closest passage');
  assert.match(first.text, /Launch notes/);
  assert.match(first.text, /detail 29/);
  assert.ok(!first.text.includes('detail 0\n'), 'far lines wait for a later passage');
  assert.ok(first.text.indexOf('Project Phoenix') < first.text.indexOf('detail 29'), 'outline order is kept');
  assert.ok(passages.every((passage) => !passage.text.includes('When do we launch')));
  assert.deepEqual(pageContextPassages('Plan', [lines[31]!], 0), []);
});

test('@ai sends the rendered question with nearby page context, minus banned lines; a failed page read still answers', async () => {
  const sent: Array<{ question: string; passages: string }> = [];
  const chat = {
    complete: async (input: { messages: readonly { content: string }[]; passages?: readonly { text: string }[] }) => {
      sent.push({
        question: input.messages.at(-1)?.content ?? '',
        passages: (input.passages ?? []).map((passage) => passage.text).join('\n'),
      });
      return { text: 'Answer.' };
    },
  } as unknown as NativeHuggingFaceChat;
  let failOutline = false;
  const { automation, clock } = automationWith({
    chat,
    bannedWords: async () => ['salary'],
    pageOutline: async () => {
      if (failOutline) throw new Error('page read exceeded the beta block limit');
      return {
        title: 'Project',
        lines: [
          { uuid: 'parent', depth: 0, text: 'Launch plan' },
          { uuid: request.uuid, depth: 1, text: 'Summarize [[Launch plan]] @ai' },
          { uuid: 'secret', depth: 1, text: 'Salary bands for the team' },
          { uuid: 'sibling', depth: 1, text: 'Ship on Friday' },
        ],
      };
    },
  });
  automation.enqueue([request.uuid]);
  clock.advance(1_500);
  await clock.fire();
  await automation.idle();
  assert.equal(sent[0]?.question, 'Summarize [[Launch plan]]');
  assert.match(sent[0]?.passages ?? '', /Launch plan/);
  assert.match(sent[0]?.passages ?? '', /Ship on Friday/);
  assert.ok(!(sent[0]?.passages ?? '').includes('Salary'));

  failOutline = true;
  const second = { ...request, uuid: '00000000-0000-4000-8000-0000000000c3' };
  const failing = automationWith({
    chat,
    graph: { byUuids: async () => [second] } as unknown as SdkGraphPort,
    pageOutline: async () => {
      throw new Error('too big');
    },
  });
  failing.automation.enqueue([second.uuid]);
  failing.clock.advance(1_500);
  await failing.clock.fire();
  await failing.automation.idle();
  assert.equal(sent[1]?.question, 'Summarize this plan');
  assert.equal(sent[1]?.passages, '');
});
