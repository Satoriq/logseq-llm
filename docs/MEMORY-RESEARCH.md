# Memory: research and starting point for our version

Research from 2026-12-16 into how Claude Code, Codex and Hermes Agent remember things, what the Bridge has today,
and what to build next. Sources are named per section. "Proposal" marks what is not decided or built.

In every one of these systems the model itself learns nothing. Memory is text kept outside the model and put into
later prompts. They differ in who writes it, when, and how much of it goes into each prompt.

The plan that follows from this, with the user's decisions, is in [`MEMORY-REFACTORING.md`](MEMORY-REFACTORING.md).

## Recommendation

1. Keep one memory for every Bridge engine: the **AI Memory** page. Don't turn on Claude Code's or Codex's own memory
   in Bridge chats, and don't build a separate memory folder for Claude.
2. First confirm what exists with real Claude and Codex models (see "Not verified yet").
3. Then add an optional **background check** that catches what the model forgot to save. Both Claude Code and Hermes
   have one; we don't.
4. Consider searching old chats later. It is useful, but a chat with a local model can hold text that no cloud model
   may see.

## What we have: AI Memory

Source: this repository. Bridge 0.28.113 added topics and saving without a card.

- **Storage:** the Logseq page "AI Memory" (config `memoryPage`). A top-level block with children is a topic, and the
  children are its memories. A top-level block alone is a general memory.
- **In the prompt:** the memory section is added to the system prompt on every turn, cut to the "Memory sent with each
  message" budget (0, 250, 500, 1000 or 2000 words; default 1000). Over the budget, the prompt gets every topic name
  and opens the topics that fit. Changes reach the next message.
- **Tools:** `read_memory` (opens a topic, gives ids), `remember` (with `replaces` to update), `forget`.
- **Saving without a card** (`memoryAuto`, on by default): only while the whole chat holds typed text. Notes, files,
  found notes, web results or any other tool step make every later memory in that chat ask, because outside text could
  plant a false memory. Such a save shows "Remembered: …" with Undo. `forget` always asks.
- **Privacy:** memory goes through the same filter as any page. A local model's memories are marked local-only, so no
  cloud model reads them.
- **Not available** to browser-local models or connected apps.

| Part                                   | Where                                                         |
| -------------------------------------- | ------------------------------------------------------------- |
| Page view, word budget, prompt section | `core/src/memory/memory-page.ts`                              |
| Topics and index                       | `core/src/memory/memory-outline.ts`                           |
| When saving needs no card              | `bridge/src/memory/memory-saving/index.ts`                    |
| `read_memory`                          | `bridge/src/memory/read-memory-tool.ts`                       |
| `remember`, `forget`                   | `bridge/src/tools/graph-write-tools/memory-tools.ts`          |
| Memory in the system prompt            | `bridge/src/application/bridge-runtime/turn-prompts.ts`       |
| What the model is told to save         | `bridge/prompts/bridge-system-prompt.md`                      |
| Claude call without tools or a session | `bridge/src/providers/claude-cli-provider/toolless-claude.ts` |
| Which messages a provider may see      | `transcriptFor` in `bridge/src/chats/chat-store/index.ts`     |
| Tests                                  | `bridge/test/memory.test.ts`, `memory-topics.test.ts`         |

## Claude Code

Sources: the JavaScript inside the installed program (2.1.317, names shortened) and
[the documentation](https://code.claude.com/docs/en/memory).

- **Storage:** `~/.claude/projects/<project>/memory/`, with one file per fact and an index, `MEMORY.md`. Files have a
  type: `user`, `feedback`, `project` or `reference`.
- **In the prompt:** the first 200 lines or 25 KB of the index at session start. Claude opens other files on demand.
- **Saving during a chat:** Claude writes the files itself with its file tools. It is told to check for an existing
  file first, and to skip what the code or CLAUDE.md already says.
- **Background saving:** a helper gets the recent messages and the list of existing memory files. It may only use what
  those messages say, has a small turn budget, can write only in the memory folder, and answers "Nothing to save."
  when there is nothing. It skips a range in which Claude already wrote to memory.
- **Background cleanup** ("auto-dream"): merges memories; the values seen were at least 24 hours and 3 sessions.
- **On or off:** `autoMemoryEnabled` is on by default. Background saving and cleanup depend on switches that Anthropic
  sets from its servers: `tengu_passport_quail`, also `tengu_slate_thimble` for `claude -p`, and `tengu_onyx_plover`
  for cleanup. All three were off on the account tested. A second path, named "laptop extract" in the code, was not
  traced.
- **In Bridge chats:** off. The code turns memory off when `--restricted` is set, and the Bridge gives Claude no file
  tools. Replacing the system prompt is not the cause.

`claude` and `claude -p` are the same program with the same plan limits. One `claude -p --resume` per message keeps the
whole conversation; keeping the process open would save about 0.25 s per message (measured against a local fake model)
and cost about 230 MB while idle. It wouldn't change the answers.

## Codex

Sources: the public code for the installed version,
[`codex-rs/memories` at 0.177.1](https://github.com/openai/codex/tree/rust-v0.177.1/codex-rs/memories) and
`codex-rs/ext/memories`, and [the documentation](https://developers.openai.com/codex/memories).

- **Saving is a background job, not the chat's model.** It starts when a new session starts.
  1. Phase 1 takes recent chats that have been idle for at least 6 hours (up to 10 days old, 2 per start) and has a
     model summarize each one.
  2. Phase 2 merges the summaries into files under `~/.codex/memories/` (`memories_v2/` on fresh installs) with a
     separate agent that has no network.
- **In the prompt:** a summary in every chat. Codex opens the detailed files when it needs them.
- **Guards:** secrets are redacted, chat text is treated as evidence and never as instructions, and the job is skipped
  when less than 25% of the plan limit is left. Memories unused for 30 days stop being selected.
- **On or off:** off by default.
- **In Bridge chats:** off, because of `--ignore-user-config`. **It also can't learn from Bridge chats:** phase 1 only
  accepts sessions from the Codex terminal app, VS Code, Atlas and ChatGPT, and the Bridge runs `codex exec`. This
  comes from the code and was not observed in a run. Turned on for Bridge chats, it could only bring in what Codex
  learned elsewhere.

Since Bridge 0.28.114 the Bridge's system prompt, memory included, replaces Codex's own through
`model_instructions_file`. On a resumed session Codex sends it again only when it changed.

## Hermes Agent

Source: the code and documentation of [Hermes Agent 1.0.4](https://github.com/NousResearch/hermes-agent/tree/v1.0.4).
It was not run.

- **Storage:** `MEMORY.md` (facts and lessons, 2,200 characters) and `USER.md` (about the user, 1,375 characters).
- **In the prompt:** both files in full, fixed at session start to keep the prompt cache. A new memory appears in the
  next session.
- **Saving during a chat:** a `memory` tool with `add`, `patch` and `remove`. A full file returns an error, and the
  model has to shorten or remove something in the same call. `replace` was dropped because models wiped other facts
  with it.
- **Background check:** every 10 user messages, after the reply, a copy of the agent rereads the chat with only a few
  tools allowed. It can use a cheaper model, which then gets a shorter version of the chat.
  Source: `agent/background_review.py`.
- **Approval:** off by default (`write_approval`). Changes and removals from the background check wait for approval
  even then; only additions are free.
- **Old chats:** all sessions are in SQLite with full-text search, offered as a `session_search` tool.
- **Security:** new memories are scanned for prompt-injection patterns and invisible characters.
- **Claude and Codex:** Hermes normally calls the model directly and runs its own loop, so memory works fully. When it
  runs the Codex program instead, Codex sees the memory but has no `memory` tool; only the background check saves.

## Compared

|                     | AI Memory                   | Claude Code          | Codex             | Hermes             |
| ------------------- | --------------------------- | -------------------- | ----------------- | ------------------ |
| Who saves           | Model in the chat           | Model in the chat    | Background job    | Model in the chat  |
| Background saving   | No                          | Yes, server switch   | Yes, the only way | Yes, on by default |
| Sent with a prompt  | Up to the word budget       | Index                | Summary           | Everything         |
| New memory is used  | Next message                | Next chat or on read | After the job     | Next chat          |
| Approval            | When text came from outside | No                   | No                | Optional           |
| Note privacy filter | Yes                         | No                   | No                | None found         |
| Search in old chats | No                          | Not checked          | Not checked       | Yes                |

## Proposal: the background check

After a reply, the Bridge sometimes asks a model what in the chat is worth remembering, and saves or offers it.

What to copy:

- Only what the chat itself supports. No guesses about the user, and a one-off request is not a lasting preference
  (Hermes' prompt says this well, see `_MEMORY_ROUTING_BLOCK`).
- Give it the existing memories, so that it updates instead of adding a duplicate.
- "Nothing to save" is a normal result.
- Skip it when the chat's model already saved something in that part of the chat.
- Additions may be automatic; changes and removals ask.

What our rules add:

- **Privacy:** it may only read what its provider may see, through `transcriptFor` and the banned-word check. Using the
  chat's own provider is the simplest way to keep that.
- **Planted memories:** text from notes, files or the web must never be saved without a card. One option is to send
  only the messages the user typed. Then notes can't plant anything, and the check could help in chats with notes,
  where every save asks today. The model would miss what its own answers add, and a user can still paste outside text,
  so this needs a decision.
- **No new powers:** a call without tools that returns proposals, which the Bridge checks and passes through the
  existing `remember` path, so cards, Undo, the audit log and local-only marking stay the same.
- **Cost:** it uses plan limits, so it needs a setting and must not delay the reply.

Decisions for the user before building:

1. On or off by default?
2. When: every N messages, when a chat goes quiet, or a button?
3. Does it read only typed messages, or the whole visible chat with a card for every save?
4. The chat's own model, or a cheaper one from the same provider?

A small first step is a button, "Find things to remember", that always shows cards. It tests the quality of the
proposals before anything runs by itself.

## Not verified yet

- AI Memory with a real Codex model: whether it calls `remember` on its own, and the replaced system prompt.
- How often Claude saves on its own in real chats. This decides how much the background check is worth.
- The manual steps in `TESTING.md` under "Panel 0.30.144" and "Panel 0.30.145".
