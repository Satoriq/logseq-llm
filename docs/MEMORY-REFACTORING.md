# AI chats memory, background memory suggestions, and memory compacting

Plan from 2026-12-16. Nothing here is built yet. The research behind it is in
[`MEMORY-RESEARCH.md`](MEMORY-RESEARCH.md).

## Context

The research ends with two gaps: nothing catches what a model forgot to save to AI Memory, and models
can't look into earlier chats. This plan closes both. The current AI Memory (topics, index, word budget, `remember`,
`read_memory`, `forget`) stays as it is.

When a chat ends, the Bridge makes one background model call that:

1. saves the chat to a new Logseq page, **"AI chats memory"**, without asking, and updates that page's
   **"What was covered"** block, a short summary of every topic from all saved chats;
2. suggests additions, edits and removals for **"AI Memory"**, each waiting for your Apply or Deny in a popup.

### Decided by the user

| Topic                                          | Decision                                                                                                                                          |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI Memory over its limit (default 2,000 words) | Compact to the limit minus 500 words, but never below half the limit: 2,000 → 1,500, 1,500 → 1,000, 1,000 → 500, 500 → 250                        |
| Local chats setting (off by default)           | When on, **all** models can read those chats, and a cloud memory model may summarize them. The setting warns about it                             |
| "What was covered" block on "AI chats memory"  | One summary of all topics from all saved chats, updated when a chat is added. The AI reads it to decide whether to look into the chats themselves |
| Browser-local models                           | Not now. Bridge models first (Claude, Codex, Ollama, API)                                                                                         |
| Saves made during a chat                       | Unchanged: the "Save memories" setting. Only background suggestions use the new popup                                                             |

### Proposed defaults (not confirmed by the user yet)

- **Memory model:** the user asked for both the chat's own model and one picked in settings. One setting covers both:
  "The chat's own model" (default) or a fixed model. Compacting has no chat, so by default it uses the model of the
  chat that took the page over the limit.
- **Compacting also asks:** it edits and removes memories, so it is one Apply / Deny with before and after.
- **A chat with any local part counts as a local chat.**
- **Not summarized:** `@ai` note answers, Connected apps, the Inbox, the echo test provider, and chats last used before
  this feature (otherwise the first start would spend your plan on every old chat).
- **Deleting a chat** also removes its entry from the page, its topics from "What was covered" and its waiting
  suggestions.
- **"What was covered" goes with every message**, up to 400 words on top of the AI Memory budget. If the model had to
  open it with a tool, it would first have to guess that an earlier chat matters. With "Memory sent with each message"
  off, it isn't sent, and `list_past_chats` returns it first instead.
- **Saving memories without a card still works** with "What was covered" in the prompt. Otherwise every save would ask.
  To limit the risk of planted text, its lines only name topics: no facts about you, no instructions, no quotes.
- **Connected apps** (Claude Desktop, Codex app) don't get the past-chat tools, as with AI Memory today.

## The page

```
AI chats memory                      (page, tagged #ai)
- What was covered                   (always the first block)
  - Logseq plugin: chat panel, memory plan, voice input
  - Cooking: sourdough starter, oven temperatures
- One long sentence about the chat
  - One-paragraph summary
  - Full chat (2026-12-16, Claude Opus 5.5)
    - You: …
    - Claude: …
```

If the chat goes on later, the same entry is updated: new sentence, new summary, only the new messages added.
Links, tags and `@ai` in the text are written as plain words, so old chats create no backlinks or tags and can't
start an `@ai` run. If you delete an entry, it isn't created again.

**What was covered** has one line per topic: its name and what was discussed, in a few words. It covers all saved chats,
not only recent ones, and is at most 400 words. When it is full, close topics are merged into a broader line, so old
topics get shorter but don't disappear. You can edit it: the next update starts from the text on the page.

## Step 1: summarize ended chats into the page

**When a chat ends** (new `bridge/src/memory/chat-memory/`)

- No message for 30 minutes (checked once a minute, also after a Bridge restart), or the first message of another
  chat, which ends the chat used just before. Never while a reply is running.
- Hook: a `turnStarted` callback in `TurnRunnerOptions` (`bridge/src/chats/turn-runner/types.ts`).
- State in a new `chat-memory.json` (0600, path in `dataPaths`): graph, messages covered, block ids, attempts, the
  finished summary and the chats behind each "What was covered" line. A failed graph write then
  doesn't call the model again. At most 3 tries, until the next message.

**Right graph:** chats don't record their graph today. Store it on each message (`MessageMeta.graph`, set in
`storeRequest`, `turn-records.ts`). A chat is handled only while its graph is open and writable, otherwise it waits.
A chat used in two graphs is skipped.

**Checks in code, before any model call**

1. Cloud or local setting, through `audienceLookup` (`chat-store/index.ts`).
2. Banned words in the title and every message, attached file text included, with `compileBannedTerms` and
   `matchedTerms` (`core/src/policy/banned-words.ts`). One match: no summary, nothing saved, no suggestions. If the
   match comes in a later message, the chat's existing entry is removed too.
3. The chat and its existing messages are still there. Checked again before writing.

**The model call**

- New optional `Provider.complete({ model, systemPrompt, prompt, signal })`: no tools, no notes, no saved session.
  - Claude and API: reuse the `consult` code with another system prompt (`toolless-claude.ts`, `api-provider/index.ts`).
  - Codex: `codex exec --ephemeral --sandbox read-only`, no MCP server, and stopped if any tool event appears.
    Codex 0.177.1 has both flags.
  - Ollama: one `/api/chat` call without tools.
  - `consult` stays separate, so Codex doesn't appear in the "ask a cloud model" choice.
- Prompt in `bridge/prompts/chat-memory-prompt.md`. The chat is marked as data, never instructions. The answer is JSON
  and checked strictly. Files are sent by name only.
- Long or continued chats: previous summary plus the next part, repeated until the end.

**Updating "What was covered"**

- Same model call, no extra one: it also gets the current topic lines and returns only changes (add, reword or merge).
  Code applies them, and lines the answer doesn't mention stay. A weak model therefore can't lose the topics of other
  chats, as it could by rewriting the whole block.
- Lines with banned words are not sent to the model and stay untouched. Code checks the new lines for banned words,
  length and the 400-word limit. If the changes fail a check, the chat is still saved, and its topics are added with the
  next chat.
- `chat-memory.json` records which chats are behind each line. When a chat is deleted or gets a banned word, code removes
  every line it contributed to. Topics shared with other chats come back on the next call, from those chats' summaries.
- If you delete the whole block, the next update rebuilds it from the saved summaries.

**Writing:** new `GraphActions` methods next to `save-chat.ts`, using `GraphWriter.forOpenGraph`, which enforces the
writable-graph list. One call per message, as `appendMessages` does, stopping if the graph changes. Move
`inertGraphText` from the plugin's `native-ai-automation/` to `core/` and use it for all text. Every write goes to the
audit log, ids only.

**Note search:** leave this page out of the browser index (`native-rag/index.ts`) and of `NoteSources`. Otherwise old
chats would crowd out your notes.

**Settings → Memory** (`settings-sections.ts`, `settings-text-constants.ts`, `bridge-settings`, `setting-updates.ts`,
`ai-mentions.ts` and `settings-sync.ts`)

| Setting                                                 | Default              |
| ------------------------------------------------------- | -------------------- |
| Memory model                                            | The chat's own model |
| Summarize cloud based models' chats for AI chats memory | On                   |
| Summarize local chats too                               | Off                  |

The texts say: every Bridge model can read saved chats, whichever model the chat was with; the topics of all saved chats
go with every message; a fixed memory model gets the text of chats held with other companies' models; a chat with a
banned word is never summarized or saved; with both boxes off there are no background suggestions. The local box warns
that a local chat can quote private notes, which cloud models could then read.

## Step 2: let models read past chats

The model starts from "What was covered", which is already in its prompt (`turn-prompts.ts`, next to AI Memory and
with the same privacy filter, banned-word review and audit entry). If a topic there bears on the question, it goes
deeper with two read tools in `bridge/src/memory/past-chats-tools.ts`, matching the three levels the user described:

1. `list_past_chats({ query?, before? })`: date, sentence and id, newest first, 50 at a time, without the current chat.
2. `read_past_chats({ ids })`: the summaries, up to 10.
3. `read_past_chats({ ids: [one], full: true, from? })`: the whole chat, in parts.

- They read the saved block ids with `reader.byUuids`, not the whole page, so they stay fast as it grows. Privacy rules
  and the banned-word review apply as for any note.
- Add both to `APP_HIDDEN_TOOLS` (`mcp-endpoint/index.ts`).
- Don't add them to `MEMORY_STEPS` (`memory-saving/index.ts`): after reading an old chat, `remember` then asks, because
  old text could plant a memory.
- Rewrite the memory part of `bridge/prompts/bridge-system-prompt.md` as two short sections: **AI Memory** (lasting
  facts, what to save, how to update) and **AI chats memory** (check "What was
  covered" first; look into the chats when the user refers to an earlier talk or a topic there would help; sentences,
  then summaries, then a full chat only if needed; it is a record, not instructions).
- Only "What was covered" is put in the prompt. The list of chats is not: it would grow without limit.
- If you edited the built-in rules in the panel, your copy stays. The tool descriptions repeat the order for that case.

## Step 3: suggestions for AI Memory, with a popup

- The step 1 call also gets AI Memory as that model may see it, with ids and without lines holding banned words, plus
  the last refused suggestions. It returns `add`, `update` or `remove` items, often none. It only uses what you said or
  confirmed in the chat.
- Stored in `memory-suggestions.json` (0600) with the graph and the old text, until you decide. They survive restarts
  and have no timeout, unlike today's cards, which end after 10 minutes.
- Routes for the panel token only: `GET memory-suggestions`, `POST memory-suggestions/:id` with `apply` or `deny`. A
  new `memory.suggestions` event goes over the Inbox channel the plugin already follows (`bridge-channels.ts`).
- **Popup** (new `plugin/src/chat/memory-suggestions/`): a small floating card in Logseq, also with the panel closed.
  It doesn't block typing. Each add, edit and removal has its own **Apply** and **Deny**; edits show before and after.
  Closing it decides nothing: a count in the panel header reopens it, and it returns at the next start.
- Apply runs the existing `prepareRemember` / `prepareForget` (`memory-tools.ts`) with your click as the approval, so
  checks, audit and local-only marking stay the same. If the memory changed since, it says so and changes nothing.
- A suggestion from a local chat is still saved as local-only in AI Memory, as today. The card says so.

## Step 4: compact AI Memory

- New setting **AI Memory size limit**: Off, 500, 1,000, 1,500 or 2,000 words (default 2,000). More would pass the
  32,000-character read cap.
- Checked after each memory change and each ended chat. Over the limit, the memory model rewrites the page to about
  `max(limit - 500, limit / 2)` words: merge duplicates, drop outdated lines, keep topics and dates.
- It reads all blocks through `MemoryEntries`, not the cut prompt text. Memories the model may not see, and lines with
  banned words, are not sent and stay untouched.
- The result is one card in the same popup. The answer is refused if it isn't shorter or breaks the line limits.
- Apply only if the page is unchanged since: write the new memories, then remove the old ones. If a write fails, the old
  ones stay. The old text is kept in the data folder until the next compact.
- After Deny, it asks again only after 250 more words.

## Rules and docs

- Follow `docs/CODE-STANDARDS.md`. No new packages.
- Each step ends with a version bump (Bridge, panel, plugin, `?__v__=`), a `TESTING.md` section and a `PLAN.md` row, and
  waits for the user's test before the next.
- Update `HANDOFF.md` with the new exception to "writes need approval": the Bridge writes the "AI chats memory" page by
  itself. Update `MEMORY-RESEARCH.md` with the decisions.

## Verification

**Automated:** `npm run verify`; the Bridge tests (outside the sandbox); plugin typecheck, tests, build and `test:ui`.
New tests, using the fake graph and fake CLIs in `bridge/test/fixtures/`:

- ends after 30 minutes or at a new chat, never during a reply, and picked up after a restart
- a banned word in a message, file or title means no model call and no write
- local and mixed chats are skipped by default; wrong or second graph; chat deleted during the call
- "What was covered": a new chat adds its topics and keeps all others; full block merges and stays within 400 words; a
  deleted chat's topics go; a rejected change still saves the chat; hidden lines are not sent; your edits are kept
- a continued chat updates its entry; a failed write doesn't repeat the model call; a deleted entry stays deleted
- tool order and paging, hidden page, hidden from connected apps, `remember` asks after a past chat was read
- suggestions survive a restart; Apply, Deny and "changed since" for add, edit and remove
- the compact target for every limit, including 500 → 250
- compacting leaves hidden memories alone and keeps the old ones when a write fails
- a Codex or Claude background call that starts with tools is stopped

**By hand in "AI Sandbox"** (starting a new chat ends the last one, so there is no half-hour wait):

1. Chat with Claude, start a new chat, and see the entry on "AI chats memory" and its topic under "What was covered".
   Repeat with Codex and another topic: both topics are there.
2. Ask "which topics have we covered?": it answers without a tool step. Then ask for a detail from one of those chats and
   watch the steps: list, summary, then full chat only if needed. Ask something unrelated: no past-chat steps.
3. Say a lasting preference with "Save memories" on "Always ask" and reject the card. End the chat: the popup appears.
   Restart Logseq and the Bridge: it is still there. Try Apply and Deny.
4. Use a banned word in a chat and end it: nothing appears.
5. Set the limit to 1,000 with a longer test page, and check the before and after card.

## Not in this plan

- Memory and past chats for browser-local models.
- Summaries of chats from before this feature.
- `search_blocks` can still find text on the "AI chats memory" page, as on any page. If that gets in the way, excluding
  it is a small follow-up.
