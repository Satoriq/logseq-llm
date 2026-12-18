import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Approvals } from '../src/approvals/approval-queue/index.ts';
import type { ApprovalRequest, ApprovalView, Decision } from '../src/approvals/approval-queue/index.ts';
import { ContentReview } from '../src/approvals/content-review/index.ts';
import { ChatStore } from '../src/chats/chat-store/index.ts';
import { EventLog } from '../src/chats/chat-event-log/index.ts';
import { TurnRunner } from '../src/chats/turn-runner/index.ts';
import { AuditLog } from '../src/observability/audit-log/index.ts';
import { matchedTerms, parseBannedTerm, REMOVED_MARK, splitTextUnits } from '../src/policy/banned-words/index.ts';
import { EchoProvider } from '../src/providers/echo-provider.ts';
import type { NoteContext } from '../src/rag/note-sources.ts';
import { ToolRunner } from '../src/tools/tool-runner/index.ts';
import type { ToolDef } from '../src/tools/tool-contracts/index.ts';

type Answer = (request: ApprovalRequest) => Decision;

/** A review whose cards are answered by `answer`; it records cards, cancels and notices. */
function reviewWith(words: string[], answer?: Answer) {
  const cards: ApprovalRequest[] = [];
  const outcomes: string[] = [];
  const cancelled: string[] = [];
  const review = new ContentReview({
    words: async () => words,
    ...(answer
      ? {
          request: async (chatId: string, turnId: string, request: ApprovalRequest) => {
            cards.push(request);
            const view: ApprovalView = { ...request, id: `card-${cards.length}`, chatId, turnId, createdAt: 0 };
            return { view, decision: answer(request) };
          },
        }
      : {}),
    resolved: (_view, outcome, detail) => outcomes.push(`${outcome}: ${detail}`),
    cancel: (chatId) => cancelled.push(chatId),
  });
  return { review, cards, outcomes, cancelled };
}

const place = { chatId: 'chat', turnId: 'turn', what: 'the result of get_page' };

function itemIds(request: ApprovalRequest): string[] {
  return request.body.kind === 'banned' ? request.body.items.map((item) => item.id) : [];
}

test('plain entries are whole words in any script and case; /regex/ matches anywhere', () => {
  const bank = parseBannedTerm('bank');
  assert.deepEqual(matchedTerms('My BANK account', [bank]), ['bank']);
  assert.deepEqual(matchedTerms('bankruptcy filing', [bank]), [], 'a word inside a longer word does not match');
  const passport = parseBannedTerm('паспорт');
  assert.deepEqual(matchedTerms('мій Паспорт тут', [passport]), ['паспорт'], 'Ukrainian words have real boundaries');
  assert.deepEqual(matchedTerms('паспортний стіл', [passport]), []);
  assert.deepEqual(
    matchedTerms('the account   number is', [parseBannedTerm('account number')]),
    ['account number'],
    'a phrase tolerates extra spaces',
  );
  assert.deepEqual(
    matchedTerms('bankruptcy', [parseBannedTerm('/bank/')]),
    ['/bank/'],
    'a regex matches parts of words',
  );
  assert.deepEqual(
    matchedTerms('Паспорт 1234', [parseBannedTerm('/паспорт\\s*\\d+/')]),
    ['/паспорт\\s*\\d+/'],
    'a regex is case-insensitive',
  );
  assert.throws(() => parseBannedTerm('/(unclosed/'), /isn't a valid regular expression/);
});

test('text splits into blocks: bullets with their property lines, RAG sources, and plain lines', () => {
  const outline = ['Page "Money"', '- Accounts', '  - Bank: 1234', '    pin:: 9999', '  - Groceries'].join('\n');
  assert.deepEqual(
    splitTextUnits(outline).map((unit) => unit.lines),
    [['Page "Money"'], ['- Accounts'], ['  - Bank: 1234', '    pin:: 9999'], ['  - Groceries']],
  );
  const retrieved = [
    '<retrieved_notes>',
    '[1] Money',
    'Page: Money',
    '',
    'Block: bank 1234',
    '',
    '[2] Trips',
    'Block: Kyiv',
    '</retrieved_notes>',
  ].join('\n');
  assert.deepEqual(
    splitTextUnits(retrieved).map((unit) => unit.kind),
    ['line', 'source', 'source', 'line'],
  );
});

test('Deny removes a block, Accept keeps one, and the answers hold for the rest of the chat', async () => {
  const text = ['- my bank is Mono', '  - card pin 1234', '  - groceries'].join('\n');
  const { review, cards, outcomes } = reviewWith(['bank', 'pin'], (request) => ({
    decision: 'apply',
    reason: 'user',
    accepted: [itemIds(request)[1] as string],
  }));
  const first = await review.reviewText(text, place);
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.alwaysAsk, true, 'Apply all never covers a banned-words card');
  assert.equal(first.text, [`- ${REMOVED_MARK}`, '  - card pin 1234', '  - groceries'].join('\n'));
  assert.deepEqual(outcomes, ['applied: 1 accepted, 1 denied']);

  // Same blocks later in the chat: no new card, same result.
  const again = await review.reviewText(text, place);
  assert.equal(cards.length, 1);
  assert.equal(again.text, first.text);

  // An accepted block that now matches another banned word is asked about again.
  const { review: wider, cards: widerCards } = reviewWith(['bank', 'pin', 'card'], () => ({
    decision: 'apply',
    reason: 'user',
    accepted: [],
  }));
  await wider.reviewText(text, place);
  await wider.reviewText(text, place);
  assert.equal(widerCards.length, 1, 'only the first review asks; answers are remembered');
  assert.equal(
    await review.reviewText(text, { ...place, chatId: 'another chat' }).then(() => cards.length),
    2,
    'another chat asks again',
  );
});

test('Abort stops the question and sends nothing; no panel or a timeout denies without remembering', async () => {
  const text = '- my bank is Mono';
  const aborting = reviewWith(['bank'], () => ({ decision: 'reject', reason: 'aborted' }));
  const stopped = await aborting.review.reviewText(text, place);
  assert.equal(stopped.aborted, true);
  assert.equal(stopped.text, '');
  assert.deepEqual(aborting.cancelled, ['chat']);

  const app = reviewWith(['bank'], () => ({ decision: 'reject', reason: 'aborted' }));
  await app.review.reviewText(text, { ...place, client: 'claude-desktop' });
  assert.deepEqual(app.cancelled, [], 'an app question cannot be stopped from here; its result is withheld');

  const noPanel = reviewWith(['bank']);
  assert.equal((await noPanel.review.reviewText(text, place)).text, `- ${REMOVED_MARK}`, 'nobody can answer: denied');

  const timeout = reviewWith(['bank'], () => ({ decision: 'reject', reason: 'timeout' }));
  await timeout.review.reviewText(text, place);
  await timeout.review.reviewText(text, place);
  assert.equal(timeout.cards.length, 2, 'a timeout is not an answer, so it asks again');

  const nothing = reviewWith([], () => assert.fail('no list, no card'));
  assert.equal((await nothing.review.reviewText(text, place)).text, text);
});

test('a banned-words card takes per-block answers and Abort while waiting, but never Apply all', async () => {
  const approvals = new Approvals({ events: () => new EventLog('banned-test'), requireUi: false });
  const request: ApprovalRequest = {
    tool: 'banned_words',
    title: 'Review 2 blocks',
    target: 'x',
    body: {
      kind: 'banned',
      items: [
        { id: '0', text: 'a', matches: ['a'] },
        { id: '1', text: 'b', matches: ['b'] },
      ],
    },
    warnings: [],
    alwaysAsk: true,
  };
  const pending = approvals.request('chat', 'turn', request);
  const [waiting] = approvals.pending('chat');
  assert.equal(approvals.decide(waiting?.id as string, 'apply-all'), false);
  assert.equal(approvals.decide(waiting?.id as string, 'apply', { accepted: ['1', 'invented'] }), true);
  assert.deepEqual((await pending).decision.accepted, ['1'], 'unknown ids are dropped');

  const second = approvals.request('chat', 'turn', request);
  assert.equal(approvals.decide(approvals.pending('chat')[0]?.id as string, 'abort'), true);
  assert.deepEqual((await second).decision, { decision: 'reject', reason: 'aborted' });
});

test('every read result passes the review; Abort returns nothing and stops the question', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lsai-banned-'));
  const read: ToolDef = {
    name: 'get_page',
    kind: 'read',
    description: 'test',
    inputSchema: { type: 'object' },
    label: () => 'reading',
    run: async () => ({ text: ['- my bank is Mono', '- groceries'].join('\n'), sentUuids: [], hiddenCount: 0 }),
  };
  const events = new EventLog('banned-test');
  const denying = reviewWith(['bank'], () => ({ decision: 'apply', reason: 'user', accepted: [] }));
  const runner = new ToolRunner({
    tools: [read],
    audit: new AuditLog(join(dir, 'audit.jsonl')),
    events: () => events,
    review: denying.review,
  });
  const result = await runner.call('get_page', {}, { locality: 'cloud', chatId: 'chat', turnId: 'turn' });
  assert.equal(result.isError, false);
  assert.doesNotMatch(result.text, /bank/);
  assert.match(result.text, /\[removed\]/);
  assert.match(result.text, /groceries/);

  const aborting = reviewWith(['bank'], () => ({ decision: 'reject', reason: 'aborted' }));
  const stopped = new ToolRunner({
    tools: [read],
    audit: new AuditLog(join(dir, 'audit.jsonl')),
    events: () => events,
    review: aborting.review,
  });
  const aborted = await stopped.call('get_page', {}, { locality: 'cloud', chatId: 'chat', turnId: 'turn' });
  assert.equal(aborted.isError, true);
  assert.doesNotMatch(aborted.text, /bank|groceries/);
  assert.deepEqual(aborting.cancelled, ['chat']);
});

test('Abort on retrieved notes ends the turn before the model is called', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lsai-banned-turn-'));
  const store = new ChatStore(dir);
  const chat = await store.create('Banned words');
  const notes = {
    render: async (): Promise<NoteContext> => ({
      text: '<retrieved_notes>\n[1] Money\nBlock: my bank is Mono\n</retrieved_notes>',
      sources: [],
      sentUuidsBySource: [['11111111-1111-4111-8111-111111111111']],
      sentUuids: ['11111111-1111-4111-8111-111111111111'],
    }),
  };
  let turns: TurnRunner | undefined;
  const cards: ApprovalRequest[] = [];
  const stopping = new ContentReview({
    words: async () => ['bank'],
    request: async (chatId, turnId, request) => {
      cards.push(request);
      return {
        view: { ...request, id: 'card', chatId, turnId, createdAt: 0 },
        decision: { decision: 'reject', reason: 'aborted' },
      };
    },
    cancel: (chatId) => void turns?.cancel(chatId),
  });
  turns = new TurnRunner({
    store,
    providers: [new EchoProvider()],
    audit: new AuditLog(join(dir, 'audit.jsonl')),
    epoch: 'banned-test',
    notes,
    review: stopping,
  });
  const started = await turns.start(chat.id, {
    text: 'what is my bank?',
    providerId: 'echo',
    model: 'echo',
    effort: 'auto',
    contextUuids: [],
    retrieved: [{ uuid: '11111111-1111-4111-8111-111111111111', ordinal: 0 }],
  });
  await started.done;
  assert.equal(cards.length, 1);
  const messages = await store.messages(chat.id);
  assert.deepEqual(
    messages.map((message) => message.role),
    ['user'],
    'the model never answered, so it was never called',
  );
  const end = turns
    .eventLog(chat.id)
    .since(0)
    .events.find((event) => event.type === 'turn.end');
  assert.equal(end?.data.stopReason, 'cancelled');
});
