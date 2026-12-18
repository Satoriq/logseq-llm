import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, appendFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { shutdown } from '../src/http/bridge-http-server/index.ts';
import { removeStaleRunArtifacts } from '../src/runtime/turn-artifacts.ts';
import { INBOX_CHAT_ID } from '../src/automation/graph-request-worker/index.ts';
import { FakeOllama } from './fixtures/fake-ollama.ts';
import { writeRuntime } from './fixtures/worker-runtime.ts';
import type { WriteRuntime } from './fixtures/worker-runtime.ts';

const ollama = new FakeOllama();
let w: WriteRuntime;
let sessions: string;

before(async () => {
  // Claude Code's folder, in a place the test owns.
  process.env.CLAUDE_CONFIG_DIR = await mkdtemp(join(tmpdir(), 'lsai-home-'));
  process.env.CODEX_HOME = join(process.env.CLAUDE_CONFIG_DIR, 'codex');
  w = await writeRuntime(await ollama.start());
  sessions = join(
    process.env.CLAUDE_CONFIG_DIR,
    'projects',
    (await realpath(w.paths.claudeCwd)).replace(/[^a-zA-Z0-9]/g, '-'),
  );
  await mkdir(sessions, { recursive: true });
});

after(async () => {
  await rm(process.env.CLAUDE_CONFIG_DIR as string, { recursive: true, force: true });
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
  await shutdown(w.rt.server);
  await ollama.stop();
});

const exists = (p: string): Promise<boolean> =>
  access(p).then(
    () => true,
    () => false,
  );
const chatFiles = async (id: string): Promise<string[]> =>
  (await readdir(w.paths.chats)).filter((f) => f.startsWith(id));
const del = (id: string, token?: string) => w.api('POST', `/v1/chats/${id}/delete`, {}, token);
const say = async (chatId: string, text: string): Promise<void> => {
  const { done } = await w.rt.turns.start(chatId, {
    text,
    providerId: 'claude',
    model: 'sonnet',
    effort: 'auto',
    contextUuids: [],
  });
  await done;
};

test('a restart removes only known crash-left run artifacts', async () => {
  const turn = randomUUID();
  const files = [
    `mcp-${turn}.json`,
    `system-${turn}.md`,
    `image-${turn}-0.png`,
    `blocks-${turn}-${randomUUID()}.md`,
    `blocks-${randomUUID()}.md`, // the format used before turn-scoped cleanup
  ];
  await Promise.all(files.map((name) => writeFile(join(w.paths.run, name), 'temporary')));
  await writeFile(join(w.paths.run, 'keep.txt'), 'not a bridge artifact');
  await removeStaleRunArtifacts(w.paths.run);
  for (const name of files) assert.equal(await exists(join(w.paths.run, name)), false, name);
  assert.equal(await readFile(join(w.paths.run, 'keep.txt'), 'utf8'), 'not a bridge artifact');
});

test('a Claude session is on record before claude starts, even if the turn fails', async () => {
  const chat = await w.rt.store.create('fails');
  await say(chat.id, 'FAKE:error');
  const meta = await w.rt.store.get(chat.id);
  assert.equal(meta?.claudeSessionId, undefined, 'a failed first turn leaves no session to resume');
  assert.equal(meta?.claudeSessions?.length, 1, 'but its file is still known');
});

test('deleting a chat leaves nothing of it on this Mac', async () => {
  const chat = await w.rt.store.create('secret plans');
  await say(chat.id, 'hello');
  const meta = await w.rt.store.get(chat.id);
  const id = meta?.claudeSessionId as string;
  assert.ok(id);
  const old = randomUUID();
  await w.rt.store.update(chat.id, { claudeSessions: [...(meta?.claudeSessions ?? []), old] });
  await writeFile(join(sessions, `${id}.jsonl`), 'the transcript');
  await writeFile(join(sessions, `${old}.jsonl`), 'an older one');
  await mkdir(join(sessions, id));
  await writeFile(join(sessions, id, 'tool-result.txt'), 'a tool result');
  const turnId = (await w.rt.store.messages(chat.id))[0]?.meta?.turnId as string;
  assert.ok(turnId);
  // These simulate a crash after a provider/write tool made a temporary file. Their names are
  // bridge-generated and tied to the turn, so deletion can remove only this chat's artifacts.
  const runFiles = [
    join(w.paths.run, `mcp-${turnId}.json`),
    join(w.paths.run, `system-${turnId}.md`),
    join(w.paths.run, `image-${turnId}-0.png`),
    join(w.paths.run, `blocks-${turnId}-${randomUUID()}.md`),
  ];
  await Promise.all(runFiles.map((file) => writeFile(file, 'temporary secret')));
  await appendFile(w.paths.audit, `torn audit record ${chat.id} secret\n`);
  await writeFile(join(w.paths.logs, 'bridge.log'), `old diagnostic for ${chat.id}: secret\nother chat stays\n`);
  assert.ok((await readFile(w.paths.audit, 'utf8')).includes(chat.id));
  assert.ok((await w.rt.store.activities(chat.id)).some((event) => event.type === 'turn.start'));
  assert.equal((await chatFiles(chat.id)).length, 3);

  const r = await del(chat.id);
  assert.equal(r.status, 200);
  assert.deepEqual(await chatFiles(chat.id), []);
  for (const name of [`${id}.jsonl`, `${old}.jsonl`, id]) assert.equal(await exists(join(sessions, name)), false, name);
  for (const file of runFiles) assert.equal(await exists(file), false, file);
  assert.ok(!(await readFile(w.paths.audit, 'utf8')).includes(chat.id), 'the audit log keeps no trace of it');
  assert.ok(
    !(await readFile(join(w.paths.logs, 'bridge.log'), 'utf8')).includes(chat.id),
    'old launchd log lines are scrubbed too',
  );
  assert.equal((await w.api('GET', `/v1/chats/${chat.id}`)).status, 404);
  assert.ok(!(await w.api('GET', '/v1/chats')).json.chats.some((c: { id: string }) => c.id === chat.id));
});

test('other chats keep their sessions, and files no chat points at go', async () => {
  const keep = await w.rt.store.create('keep');
  await say(keep.id, 'hello');
  const kept = (await w.rt.store.get(keep.id))?.claudeSessionId as string;
  const orphan = randomUUID();
  await writeFile(join(sessions, `${kept}.jsonl`), 'keep me');
  await writeFile(join(sessions, `${orphan}.jsonl`), 'nobody points at me');
  await writeFile(join(sessions, 'notes.txt'), 'not a session');

  const gone = await w.rt.store.create('gone');
  await del(gone.id);
  assert.equal(await readFile(join(sessions, `${kept}.jsonl`), 'utf8'), 'keep me');
  assert.equal(await exists(join(sessions, `${orphan}.jsonl`)), false);
  assert.equal(await exists(join(sessions, 'notes.txt')), true, 'only session files are touched');
  assert.equal((await chatFiles(keep.id)).length, 3);
});

test('a chat with a reply running is stopped first, and nothing comes back', async () => {
  const chat = await w.rt.store.create('busy');
  const seen: string[] = [];
  w.rt.turns.eventLog(chat.id).subscribe((e) => seen.push(e.type));
  const { done } = await w.rt.turns.start(chat.id, {
    text: 'FAKE:hangtext',
    providerId: 'claude',
    model: 'sonnet',
    effort: 'auto',
    contextUuids: [],
  });
  for (let i = 0; i < 100 && !seen.includes('text.delta'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(seen.includes('text.delta'), 'it has part of a reply, which a stopping turn stores');
  assert.equal((await del(chat.id)).status, 200);
  await done;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(w.rt.turns.isBusy(chat.id), false);
  assert.deepEqual(await chatFiles(chat.id), [], 'the stopping reply did not write the chat back');
});

test('its @ai request and draft go too', async () => {
  const chat = await w.rt.store.create('job');
  const before_ = (await w.api('GET', '/v1/inbox')).json.jobs.length;
  const job = {
    id: randomUUID(),
    block: randomUUID(),
    page: 'p',
    text: 'the private question',
    state: 'draft',
    chatId: chat.id,
    reply: 'the private answer',
    createdAt: 0,
    updatedAt: 0,
  };
  const other = { ...job, id: randomUUID(), chatId: randomUUID(), text: 'another', reply: 'stays' };
  await writeFile(w.paths.jobs, JSON.stringify([job, other]));
  const fresh = await writeRuntime('http://127.0.0.1:9', w.paths.root);
  try {
    assert.equal((await fresh.api('GET', '/v1/inbox')).json.jobs.length, before_ + 2);
    assert.equal((await fresh.api('POST', `/v1/chats/${chat.id}/delete`, {})).status, 200);
    const left = await readFile(w.paths.jobs, 'utf8');
    assert.ok(!left.includes('the private question') && !left.includes('the private answer'));
    assert.ok(left.includes('another'), 'other requests stay');
  } finally {
    await shutdown(fresh.rt.server);
  }
});

test("only the panel can delete, and the hidden chats can't be", async () => {
  const chat = await w.rt.store.create('mine');
  assert.equal((await del(chat.id, 'x'.repeat(43))).status, 401);
  assert.ok(await w.rt.store.get(chat.id));
  assert.equal((await del(INBOX_CHAT_ID)).status, 400);
  assert.equal((await del('00000000-0000-4000-8000-0000000000a1')).status, 400);
  assert.equal((await del(randomUUID())).status, 404);
});

test("deleting says which saved page stays, because that's a note of yours", async () => {
  const chat = await w.rt.store.create('saved');
  await w.rt.store.update(chat.id, { saved: { page: 'AI Chat 1', upTo: 2 } });
  assert.equal((await del(chat.id)).json.savedPage, 'AI Chat 1');
});

test("if a session can't be removed the chat stays, so you can try again", async () => {
  const chat = await w.rt.store.create('stuck');
  const home = process.env.CLAUDE_CONFIG_DIR as string;
  const blocked = join(home, 'blocked');
  await writeFile(blocked, '');
  process.env.CLAUDE_CONFIG_DIR = blocked; // "projects" under a file: reading it fails with ENOTDIR
  try {
    assert.equal((await del(chat.id)).status, 500);
  } finally {
    process.env.CLAUDE_CONFIG_DIR = home;
  }
  assert.ok(await w.rt.store.get(chat.id));
  assert.equal((await del(chat.id)).status, 200);
});
