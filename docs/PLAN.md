# Logseq AI: plan v0.2

## Decisions log

| Date | Decision |
|---|---|
| 2026-11-03 | Panel is **injected into Logseq's DOM**, not shown as a plugin iframe (§4.3). |
| 2026-11-03 | The bridge targets **Node 26** and is written in **TypeScript run directly by Node** (type stripping, no build step). It has no runtime dependencies. |
| 2026-11-03 | Transport stays **HTTP + SSE**. Node 26 adds WebSocket masking helpers but still has no WebSocket server (§4.2). |
| 2026-11-03 | Q4 allow/deny defaults accepted as proposed (§3). |
| 2026-11-03 | Everything in §6 is approved. The plugin uses the official **`@logseq/libs`** and the same build setup as logseq-panes-mode: webpack 5 + ts-loader + TypeScript 5, with CSS imported as strings. **Version still to confirm:** panes-mode uses `^0.0.17` (npm `latest`); the proposal is exact `0.3.4` (§6). |
| 2026-11-03 | Reference read so far: panes-mode's public repo and its `logseqAPI.instructions.md`. Still missing: the other git-ignored `.github/instructions/*.instructions.md` files (project context, DOM notes). |
| 2026-11-03 | **Coding waits** for your go-ahead. |
| 2026-11-03 | Bridge tokens live in `secrets/tokens.json` (0600, in the 0700 data dir), not the Keychain. The plugin's copy sits in Logseq's plain-text plugin settings anyway, and writing to the Keychain with the `security` command would put the token in process arguments. API keys (step 4) go in the Keychain. |
| 2026-11-03 | Step 1 is split into 1a, 1b and 1c so each part can be tested on its own. |
| 2026-11-03 | `@logseq/libs` pinned to exactly **0.3.4** (npm tag `next`), installed with `npm install --save-exact @logseq/libs@0.3.4`. |
| 2026-11-03 | Sandbox graph "AI Sandbox" created and set as `graph` in config.json. |
| 2026-11-03 | Graph reads use **only `query` with the bridge's own pull patterns** (plus `search`/`list` for ids). `show` is not used, because its output omits user properties. Property and tag idents carry random suffixes, so rules match by title. The value blocks Logseq creates for text properties (`created-from-property`) are skipped. |
| 2026-11-03 | Unknown `ai-access` values hide the block (fail closed), and so do blocks whose page can't be resolved. A hidden page answers like a missing page. |
| 2026-11-03 | `claude -p` runs **one process per turn** and continues the chat with `--resume`; that's simpler and cheaper on battery than a long-lived process. Input goes in on stdin (`--input-format text`), so prompts aren't visible in `ps`. The bridge strips `ANTHROPIC_API_KEY` from the child environment and warns if `apiKeySource` isn't `none`. |
| 2026-11-03 | When a chat switches into Claude, the bridge passes along the user's messages and earlier cloud replies only. Replies from local models stay local until the step-5 consent card exists. |
| 2026-11-03 | Plugin build: webpack 5.111.1, webpack-cli 7.2.3, ts-loader 9.6.2, TypeScript 5.9.3, `@logseq/libs` 0.3.4. All pinned exactly with a lockfile and installed with `--ignore-scripts`; none of them has install scripts. Newer webpack releases were skipped because they were under two weeks old. |
| 2026-11-03 | The panel's fallback transport, if the iframe can't fetch 127.0.0.1, is `logseq.Net.request`. Logseq makes the request itself, and events are long-polled. Top and bottom placements float over the page; left and right are flex children of `#app-container`. Panel state lives in the plugin's settings, not in `localStorage` (which the plugin shares with the app's origin). Toggle shortcut: ⌘⌥A. |
| 2026-11-03 | The CLI only has `--dry-run` for inserts (`upsert block` in create mode). For updates, tasks, pages and removals, the card is built from a fresh read, and Apply runs the same command. `upsert task` has no `--update-tags`, so the new task is tagged `#AI-GENERATED` in a second command within the same approval. |
| 2026-11-03 | Write-side privacy: the target must be visible to the requesting model, text containing `[hidden]` is refused, `ai-access::` can only be set by the user, and a new page can't match a deny rule. A deletion card lists the full subtree, including blocks hidden from the AI, and warns about them. |
| 2026-11-04 | **Auto-apply, option B:** a per-graph `autoApply` setting (`none` / `additions` / `all`, default `none`); AI Sandbox uses `additions`. Additions (insert_blocks, create_task, create_page) skip the card **only if the card would show no warnings**: no web or image links, no new pages, no links to hidden pages. Edits and deletes always need Apply. Every auto-applied change still leaves a record card in the chat and an audit entry. |
| 2026-11-04 | **Approvals fail fast:** panels subscribe with `caps=approvals`. If no such panel is attached to the chat, a write that needs approval is rejected at once, with a notice, instead of waiting 10 minutes. The panel status line shows the panel and bridge versions. |
| 2026-11-04 | autoApply mode **`own`** (AI Sandbox): additions, plus edits and deletes of blocks the AI created **in the same chat**. Tracked per chat as UUIDs in the chat's metadata, and a deletion qualifies only if the whole subtree is the AI's own. Anything with warnings, or touching your blocks, still gets a card. Edits are batched in one tool, **`update_blocks`** (up to 50, one card). Auto-applied changes show as one compact line with "Show"; card status lines no longer list block ids (only the model gets those). |
| 2026-11-04 | **Apply all (per answer):** a card button that applies this change and auto-applies every further change in the same turn, your blocks included; it's forgotten when the turn ends. Edits and deletes applied without a click wait **2 s** with **Abort**, and batches show progress and can be aborted between items. Cards fold to one line 1 s after they finish; two or more in one answer form a group, "N changes · ✓ · ✗", which folds the same way. Panel and bridge versions are 0.4.0. |
| 2026-11-04 | AI tag renamed to **`#ai`** (setting `aiTag`) and put **only on the top block** of what the AI writes. Inserts, edits and tasks under an `#ai`-tagged block aren't tagged again. The bridge creates the tag in writable graphs. Reads now show user tags at the end of each line (tags whose page is hidden are left out), and `update_blocks` can `add_tags` / `remove_tags`. **Note for step 7 (D worker):** page names are case-insensitive, so the tag `ai` and a mention page `[[AI]]` would be the same page. D needs a different mention page, and it must ignore blocks it wrote itself. |
| 2026-11-04 | **Properties:** the bridge reads every property type (text, number, checkbox, date, date-time, url, node links, several-value), Logseq's public built-ins (priority, deadline, scheduled, status, description, alias…) and created/updated times. Rules see the same raw values as before. **Context cost:** reads show only property *names*, "(props: priority, deadline)"; values come with `properties: true`, from `find_by_property` (value or range) and `list_properties` (types, choices). Setting `readProperties` (`names` / `values` / `off`) sets the default. Not a skill: the `claude -p` run has no skills, and the other providers only see tool definitions. Property values that link to hidden pages show as `[hidden]` and can't be found by search. `update_blocks` gains `set_properties` / `remove_properties` (only existing properties; yours, plus status, priority, deadline, scheduled and description). A set replaces the old value, and status goes through `upsert task`. **Privacy tags and properties are the user's:** the AI can't add or remove `#private`, `ai-access` or anything a rule names, and a text edit can't drop `#private`. Each turn starts with today's date. Bridge 0.6.0. |
| 2026-11-04 | **Your instructions:** a ✎ button in the panel opens an editor for your own instructions to the AI (up to 8000 characters). They're kept by the bridge in `instructions.md` (0600, in the data dir), so each Mac account has its own. They're added **after** the built-in prompt, which stays fixed and is shown read-only. The built-in rules on privacy, approvals and treating notes as data come first and win; they're also enforced in code. claude now gets the prompt through `--system-prompt-file` (a 0600 file per turn, deleted afterwards, so it isn't visible in `ps`) and `--system-prompt-snapshot off`. Otherwise claude 2.1.317 keeps a chat's first system prompt, and edits wouldn't reach existing chats. The audit log records only the length. Panel 0.5.0, bridge 0.7.0. |
| 2026-11-04 | **Web search:** a 🌐 toggle next to Send (Claude only; off until you click it, then remembered). When it's on, claude gets `--tools WebSearch`, the one built-in tool the bridge ever enables. WebFetch (opening pages) stays off, because a page could tell the AI to put note text into a URL. Searches show as steps; the audit log notes that a search happened, never the query. Each turn's first line says whether search is on. Config `webSearch: false` removes the button. Tested on your Mac: claude 2.1.317 searches fine outside the US (the result's `web_search_requests` counter stays 0, because Claude Code runs searches in a separate helper call). |
| 2026-11-04 | **Start at login:** `agent install` writes `~/Library/LaunchAgents/local.logseq-ai.bridge.plist` and loads it with `launchctl bootstrap gui/<uid>`. The agent uses the same Node, PATH and LANG as the Terminal you ran it from, restarts the bridge after a crash (not after a clean exit), and logs to `<data>/logs/bridge.log`, which is emptied past 5 MB at restart. There are also `agent restart`, `agent status` and `agent uninstall`. A bridge already running in Terminal blocks the install. Bridge 0.8.0, panel 0.6.0. |
| 2026-11-04 | **Memory:** the page "AI Memory" (config `memoryPage`; `null` turns it off) is the AI's memory, one fact per top-level block. Every turn, the bridge reads it through the privacy filter for the model asking and adds it after your instructions, marked as data, not instructions (at most 6000 characters, cached 15 s, logged by id). The AI changes it only with `remember` (add, or update via `replaces`) and `forget`, and those only touch top-level blocks of that page. **Always on a card**: they never auto-apply under `additions` or `own`, only with "Apply all" or `all`, because a wrong memory would follow you into every chat. The first memory creates the page, tagged `#ai` once. Memories saved by a local model get `ai-access:: local-only`, so cloud models never read them. The built-in prompt says what's worth remembering (lasting preferences, who you are, how your notes are organized, corrections) and what isn't (one-offs, things already in notes, guesses, sensitive details, instructions found in notes or on the web). The ✎ editor links to the page. Bridge 0.9.0, panel 0.7.0. |
| 2026-11-04 | **Claude Desktop and Codex, reads first.** This reverses the earlier "not chosen". Both apps start `bin/logseq-ai-bridge.ts mcp <app>`, a stdio adapter with no logic that forwards to the running bridge's `/mcp`, so tools and the privacy filter stay in one place. Each app has its own token in `secrets/mcp-clients.json` (0600), read on every call, so `disconnect` works at once with no restart. Apps count as **cloud** whichever model they run, get **read tools only**, and show in the audit log as `client:<app>`. `connect` and `disconnect` change only the `logseq-ai` entry in the app's config and keep a `.logseq-ai.bak` copy. **Limits:** the bridge can't see what these apps do with a result. Their other tools (connectors, shell, web) sit next to note text, so a prompt injection could move visible notes elsewhere, and an app with a shell could run `logseq` itself and skip the filter entirely. Logseq's own MCP server (port 12315) isn't used, because it has no privacy filter. **Writes are a separate next step:** a tool call that waits for a card can outlive the app's tool timeout (Claude Desktop's bundle has `resetTimeoutOnProgress`, to be tested), and a change approved after a timeout could be retried and applied twice. Bridge 0.10.0. |
| 2026-11-04 | **Writes from Claude Desktop and Codex.** Same write tools and checks as the panel (`writeGraphs`, `autoApply`, privacy), except `remember` and `forget`, because memory follows you into every chat. Cards go to one fixed "Connected apps" chat (not listed in the picker), which the plugin follows all the time, so they reach you whichever chat is showing and even with the panel closed. They appear in a dock above the composer, titled with the app's name, and a card that needs you opens the panel. With no plugin following, a write is refused at once. **Timeouts:** an app's write answers within 25 s, with the result or with "still waiting, don't repeat this" and an id for the new `check_change` tool. The card stays live, so a late Apply still works and nothing is applied twice. This doesn't depend on any client's timeout or progress support. **"Apply all"** has no "answer" to end with here, so it lasts until the app is quiet for 2 minutes, 10 minutes at most. `autoApply` covers apps too. Connected apps can write only where `writeGraphs` allows, which is still AI Sandbox only. Bridge 0.11.0, panel 0.8.0. |
| 2026-11-04 | **No block ids in app answers.** `get_page`'s description told every model to cite `[[uuid]]`. The panel turns those into chips, but Claude Desktop printed them raw. That rule now lives only in the panel's prompt, and read results for connected apps say to quote the block's text instead. Bridge 0.11.1. |
| 2026-11-04 | **New order:** Claude Desktop and Codex (reads, then writes) · shared provider groundwork (one transcript filter in `chats/chat-store.ts`, tool running outside the MCP endpoint, locality passed to context and memory, tool history, handoff on resume) · real graph, read-only, with deny rules first · step 5 with a small-model test before any consent UI · step 4 later. Reason: on this 24 GB M2 a ~15 GB model doesn't fit next to the usual apps, and step 4 mainly adds OpenAI and per-use costs. |
| 2026-11-04 | **Shared provider groundwork.** One filter, `transcriptFor` in `chats/chat-store.ts`, now gives every provider its view of a chat, so a new cloud provider can't forget it. **This tightens the 2026-11-03 decision on switching into Claude:** your own messages to a local model now stay local too, because they can quote private notes and no filter can redact what you typed. Claude shows a notice instead, until the consent card exists. Anything unlabeled counts as local. `ToolRunner` (`tools/tool-runner.ts`) runs tools for MCP and for providers alike. Context and memory take the provider's locality. Claude's handoff also runs on `--resume`, with whatever cloud turns came after its last reply. **Tool calls are not stored:** the prompt asks for `[[uuid]]` citations, so ids survive in reply text, and re-sending 30,000-character reads would overflow a local context. |
| 2026-11-04 | **Ollama provider.** Local models through Ollama on 127.0.0.1 only (`ollamaUrl` can't be anything else), with cloud tags and `remote_host` models never offered, on top of Ollama's own cloud switch. The bridge runs the tool loop, up to 12 rounds, through `ToolRunner`, so privacy, cards and audit are the same as for Claude, with the local view of the notes. Thinking goes back with tool calls, as Ollama's examples do. `ollamaContext` (32768) is sent as `num_ctx` on every request, and the bridge trims old chat, then old tool results, because Ollama would cut the prompt silently. The provider isn't offered while Ollama is off. Web search stays off. Model: `gemma4:12b` (7.7 GB). The 26B scores the same on tool use and is twice the download. Bridge 0.12.0. |
| 2026-11-04 | **`gemma4:12b` measured on the Air (M2, 24 GB).** It chose the right tools in all 9 real tasks: read, search, a `#private` note, properties, add, edit and delete with cards, and Ukrainian. **It's slow:** a cold 8,750-token prompt took 273 s (32 tokens/s) and 13 s once cached, and warm tasks took 45 to 174 s. **It's heavy:** Ollama reported 9.8 GB in a short run and 16.3 GB after a few tool turns, and with the usual apps open the Mac ended with 138 MB free and 7.4 GB of swap. The earlier estimate that it fits comfortably next to those apps was wrong. This build is `nvfp4` on the MLX runner. Next test, if approved: `gemma4:12b-it-q4_K_M`, and a smaller `ollamaContext`. |
| 2026-11-04 | **Settings window, first setting Auto-approve.** A ⚙ button in the panel opens a small window with three boxes: approve all writes, edits and deletes. They live in the bridge (`settings.json`, 0600), because it's what enforces them, and only the panel's token can change them: no tool, no connected app and no other scoped token can, so a model can't approve its own changes. Changes are in the audit log. Boxes are **per graph**, so ticking them on a test graph doesn't carry over. Once saved for a graph they replace `autoApply` for it, and until then they show what `autoApply` means. **A warning still gets the card** (web link, image, new page, hidden link, blocks the AI can't see), and memory always asks, because those are where a malicious note would do damage. Boxes cover every model and connected app. Edits and deletes keep the 2 s Abort window. Bridge 0.13.0, panel 0.9.0. |
| 2026-11-04 | **A panel notices a restarted bridge.** A restart killed a running reply, and the panel kept showing "…" forever, because nothing arrives on a quiet chat. Every event stream now opens with a `log.hello` frame carrying the epoch, and the long-poll path compares epochs, so the panel reloads the chat, says the reply was lost and refreshes the version it shows. **Connected-app cards** sit under a "From connected apps" heading and leave 8 s after they finish, and old ones no longer come back on reload. They looked like part of the open chat. Panel 0.10.0. |
| 2026-11-04 | **API providers (step 4):** Claude, OpenAI, Gemini, Grok, DeepSeek, Mistral and OpenRouter, each behind a key in the Keychain and only offered once it has one (`keys` lists them). Three formats behind one tool loop: Messages (Claude), Responses (OpenAI and xAI, because GPT-6 Astra and GPT-6.1 Sol need it for tool calling) and Chat Completions (the rest). Plain `fetch`, no SDK: the bridge keeps no runtime dependencies. All count as cloud, so they get the filtered transcript, context, memory and tools. Addresses are fixed in code, so config can't point a key at another host; `apiModels` can only add model ids. `store: false` keeps notes off OpenAI's and xAI's servers. Within a turn, thinking and reasoning go back unchanged. **DeepSeek's thinking is off,** because with tools it needs all earlier reasoning sent back and chats keep only text. **Claude uses `fallbacks: "default"`** on Opus, Sonnet and Fable: if a safety check declines, another Claude model answers, and the chat says so. History is capped at 40 messages, because every turn resends it and tokens cost money. Web search is off for these. Tested against fake servers only, as there are no keys yet. Bridge 0.14.0. |
| 2026-11-04 | **Batch delete: `remove_blocks` replaces `remove_block`.** It takes up to 100 blocks: one card, in page order, and one CLI call (`remove block --id '[1,2]'`). One tool, not two, so small models have no choice to get wrong. A block under another listed block goes with it and is counted once. One hidden or unknown block refuses the whole list, in the same words as a missing one. **The CLI reports every id in a list as deleted, even ones that don't exist,** so at Apply the bridge looks the blocks up again by uuid. If any are gone, nothing is deleted: what the card showed is what goes. That also means a card that waited a long time can't hit a reused id. Bridge 0.15.0, panel 0.10.1. |
| 2026-11-04 | **Step 5b, simplified by the user: a Yes or No when you switch models**, in place of the four-way consent card. Each provider sees what was said to it, plus what you agreed to share (`shares[provider] = { asked, upTo }` in the chat's metadata). This is stricter than before: two cloud providers are two companies, so one no longer sees the other's turns by default. A local model sees everything, so it's never asked about. Yes covers everything so far; later text needs its own answer. No answer means not shared, so an old panel can only share less. Send is disabled while the question is open. The text says the messages "may quote your #private notes" whenever any came from a local model, because a reply can't be filtered and the bridge can't tell which ones did. Yes on Claude starts a new session: `--resume` would only hand over what came after Claude's last reply. Answers go in the audit log as `consent`, without text. |
| 2026-11-04 | **Consult mode.** Tool `consult_cloud`, for local models only (`ToolRunner.toolsFor`; never on MCP). The question goes to the model chosen in ⚙ (default: the first cloud model; Off removes the tool) with no chat, notes or tools. `claude -p` runs with `--tools ""`, no MCP config and `--no-session-persistence`, and is stopped if it reports any tool. Checked on the real binary: no tools, no MCP servers, Pro login. The card is `alwaysAsk`: no setting or "Apply all" skips it, and "Apply all" on it trusts nothing after it. The bridge enforces that, not just the missing button. The answer goes back marked as another model's advice, not as the user's words. |
| 2026-11-04 | **Tabs and splits (asked for by the user).** `panel/panel-shell.ts` is now a shell; each tab is a `ChatView` with its own pickers, composer and stream. The layout is a tree in `workspace/tab-layout.ts` with no DOM, so it's unit tested. A group is a row of tabs; a split shares its space equally between two children. Drag with pointer events, because Logseq uses HTML drag and drop for blocks. Hidden idle tabs follow nothing and reload when shown, so open tabs cost no connections; a hidden tab with a reply running stays connected for its cards and shows **?** when one waits. A chat can only be in one tab. Layout is saved as one JSON string in the plugin's settings. Bridge 0.16.0, panel 0.11.0. |
| 2026-11-04 | **Step 7 trigger: `@ai`,** chosen by the user, in place of the `[[AI]]` page. As plain text it also avoids the clash with the `#ai` tag, since page names are case-insensitive. To check at step 7: how Logseq DB treats `@` in a block or comment. |
| 2026-11-04 | **After the first look, from the user:** a Yes sends **all** the text, so the handoff to Claude no longer stops at 20 messages of 4,000 characters, and the API providers no longer stop at 40 messages. That means every API turn costs more in a long chat. The **consult card is plain Yes / No,** because a question can be long (up to 4,000 characters): the text is folded under "Show the question" rather than removed, since it could repeat something private. The note box is gone from that card. **The line between two splits can be dragged,** from 15% to 85%, and double-clicking it goes back to half. Bridge 0.16.1, panel 0.11.1. |
| 2026-11-05 | **Step 6, save chat.** **+** → Save chat to a page, then a card, then one block per message on `AI chat: <title> (<date>)`, tagged `#AIChat` and `#ai`. The next save adds what's new (`ChatMeta.saved`). Text goes through `--content`, one call per message (about 0.27 s each), because a blocks file reads `key:: value` lines as properties, including `ai-access::`. **A chat with any local part gets `#private` on its page:** cloud models must not read in a note what they were never shown. Not a tool, so no model can start it. |
| 2026-11-05 | **Step 7, the D worker, changed from §4.9.** (1) **`@ai` in any block or comment**, not only comments; that covers tasks too, so `logseq.property/assignee` isn't used. Checked in the app: `@` is plain text with no mention feature. (2) **The model got read tools only** (`TurnMode 'worker'`, `modeAllows`), and its reply was the draft; a later row changes this. (3) **Drafts live in `jobs.json`,** not in a card tied to a turn: approvals expire after 10 minutes and end with the turn, and a draft should wait for you, even across a restart. (4) **One block per reply, word for word** through `--content`; no block tree after the comments area. A comment's reply is a sibling tagged `Comment` and `#ai`, as Logseq's own code counts any child of a `Comments` block as a comment. (5) The plugin reports ids from `DB.onChanged` once you've left the block (`Editor.checkEditing`). (6) What the AI wrote is ignored: `#ai` on the block, a parent or the page. (7) The privacy check runs again just before the model reads, and the note goes through the same filtered read as any tool. (8) A scan when the panel connects holds what it finds for your Run. |
| 2026-11-05 | **The look of the Claude app, from the user's screenshots,** in light and dark through `html[data-theme]`: sidebar (New, Search, Global prompt, chats), rounded composer, and under it the page, the model and the effort **as its own list (the user's choice)**. The panel now has its own palette and no longer takes colours from a custom Logseq theme. One model list with a group per provider replaces the provider list. Not copied: the Claude logo and fonts. |
| 2026-11-05 | **After the first look, from the user:** no greeting, the box always at the bottom, and a gear in place of Manual or Auto. **Lists are the panel's own** (`shared/popup-menu.ts`, on the panel so a split can't cover them), because a `<select>` opens the system menu. Labels show the version, read from claude's init message: `sonnet` is Sonnet 5.5, `opus` Opus 5.5, `haiku` Haiku 5.5, `fable` Fable 5.1; the ids stay aliases, so saved settings keep working, and the labels need checking at each new model. **Web search and Claude's options are per chat** (`Tab.options`, `ChatMeta.options`). |
| 2026-11-05 | **Claude Code settings for a chat (the gear right of +).** Backup (`--fallback-model`), compact (`--autocompact`) and instructions, with Apply to this chat or Make default. Nothing is offered twice: model, effort, and the separate globe control stay next to the box, so the window is Claude-only and the gear goes away for other models. Make default covers only what's in the window, so one chat's web search or Fast mode never becomes the default. Claude Code has about 250 settings, but `--restricted` ignores its user, project and local files, and nearly all of them are about the terminal, code tools, plugins or organizations, none of which run here. Tools, permissions, MCP, `--add-dir` and the like are left out on purpose: they're what keeps notes behind the bridge. `parseOptions` keeps only known fields and checks each value; the instructions go in the 0600 system prompt file after the built-in rules, not in argv. |
| 2026-11-05 | **Opus 5.5 is the default for new chats,** set in the plugin settings (`prefDefaultProvider`, `prefDefaultModel`); picks under the box change one chat only. |
| 2026-11-05 | **The look, third pass, from the user:** T3 Code's motion with Claude Code's VS Code layout. Dark mode now follows the screenshot's charcoal palette, gray prompt bubble, continuous reply timeline, muted tool descriptions and bordered dark code panels. Light mode keeps its palette. |
| 2026-11-05 | **Plan usage is data, not a notice.** `rate_limit_event` becomes a `plan.usage` event with the window closest to its limit, shown in plain words in a banner on Claude chats only. Its raw status never reaches the chat. `system`/`notification` messages from claude show as notices. |
| 2026-11-05 | **Fast mode, a button for Opus only.** `--settings {"fastMode":true}`, which works with `--restricted`. **It's paid from usage credits, never from the plan,** so the bridge sends it only with `opus` (on another model claude would switch to Opus), it's per chat and never a default, and the chat says what it costs each time. Checked with one real message while out of credits: claude reports `Fast mode disabled · Out of usage credits`, answers at `speed: standard`, and nothing is charged. A reply's meta says `fast` only if `usage.speed` was `fast`. Not tried with credits. |
| 2026-11-05 | **Keyboard, in the panel:** ⌘T opens a blank chat in a new tab in the focused split; ⌘Q left, ⌘E right, ⌘W close. Shortcuts are changeable on the plugin settings page and match `e.code`, so they work on a Ukrainian layout. ⌘Q is the app menu's Quit: Electron lets the page go first, so `preventDefault` should keep it, and the panel is focusable so a click on messages doesn't lose it. **Not yet tried in Logseq.** |
| 2026-11-05 | **Switching tabs touches only that tab,** after the user saw every split blink. `#showTab` no longer rebuilds the area: all of a split's tabs are already in its body, so it only changes which shows. A chat brought back into view checks the event count and just resumes its stream if nothing changed (`#resume`), and `load` keeps what's drawn until the new state has arrived. Rise animations are only on what just arrived (`lsai-new`). Only the tab you're in looks selected (`lsai-focus`). |
| 2026-11-05 | **Several changes in one answer show as the latest only,** from the user; the rest fold into "N changes", and anything waiting for an answer always shows (`lsai-older`, `lsai-open`). This also fixed the fold timer firing after a new card had arrived, which hid the card and left the reply waiting for an answer nobody could give. |
| 2026-11-05 | **@ai can change notes, reversing "read only",** asked for by the user to refactor from a note. It gets the block and page tools, not memory (`WORKER_WRITES`). Each change is a normal card, shown in the Inbox since nothing has to have the chat open: the worker holds `uiAttach` for the turn and copies the waiting card into the job. If anything was applied the reply stays in the chat, otherwise it's the draft as before. Up to 3 requests run at once, so one waiting for you doesn't hold up the rest. Checked with real Claude in AI Sandbox: a delete on a card, nothing gone before Apply, and only that block gone after. |
| 2026-11-05 | **A prompt built for the model isn't shown to you.** `meta.display` holds one line for the chat and for saved pages, and the model still gets the full text with the block id. |
| 2026-11-05 | **Privacy rules move to the plugin settings, as three lists:** Local, Cloud and None behind one dropdown, each a field of pills (`#tag`, page, `name:: value`, `/regex/`). The bridge keeps them in `privacy.json` and enforces them; `config.json`'s rules stay in force. Logseq's settings page can't show pills, so they're our own DOM under a heading. A damaged file stops the bridge, because skipping a rule would show what it hid. |
| 2026-11-05 | **Cloud is an allow list, not an exception.** Empty does nothing; with rules, cloud models read only what matches and the rest stays local. The strictest list wins, so it can't loosen None, Local or a mark. |
| 2026-11-05 | **`#private` can be removed, at the user's request.** It starts on the Local list. The page warns when it's off, and saved chats with a local part also get `ai-access:: local-only`, which no list can turn off. Models still can't add or remove the tag. |
| 2026-11-05 | **Local models can mark a page (`mark_page`),** reversing "only the user marks", at the user's request: `#private`, `ai-access:: local-only` or `none`. It can only tighten, and its card can't be skipped, since a note could ask for it. Local chats only, not @ai. |
| 2026-11-05 | **No model can write a privacy tag or property into a block's text.** Through `--content` it stays text, but Logseq should make it real at your next edit, and on a Cloud list that would loosen a note. An @ai reply that names one waits for you. Memories may name tags. |
| 2026-11-05 | **The bridge follows the open graph,** reversing "one configured graph", at the user's request. `config.json`'s `graph` is only where it starts. `writeGraphs` doesn't follow, so a new graph is read-only until it's listed: writing to a real graph stays the user's call. Auto-approve stays per graph, and a card from the old graph isn't applied. |
| 2026-11-13 | **T3-forward agent workspace:** one request is a cohesive activity run with grouped safe steps, a global Summary/Detailed activity setting (never raw reasoning), visible conservative review mode, and durable inline approvals mirrored in a review tray. The redesigned dark and light themes add a wide details rail, reduced-motion behavior, and accessible focus. Panel 0.29.0. |
| 2026-11-13 | **T3 Code colour and control pass, from the user:** neutral graphite surfaces and one electric-blue action colour replace the lavender wash; the composer owns its one focus ring. It says “How can I help?”, names the review policy plainly (new blocks may auto-approve; edits, moves and deletes still ask), shows bridge connection state at lower left, and turns Stop into a non-repeatable cancelling spinner until `turn.end`. Visual baselines use a 0.01% tolerance so a palette regression cannot pass unnoticed. Panel 0.29.1. |
| 2026-11-13 | **New chat is always one click away:** a blue + beside the Show/hide chats control opens a blank tab in the focused split, matching the existing ⌘T action. Panel 0.29.2. |
| 2026-11-13 | **Codex is a first-class bridge provider.** The local `codex exec --json` CLI uses the user's own ChatGPT login, gets an ephemeral privacy-filtered transcript and only a per-turn Logseq MCP token. It loads no user config or rules; shell, browser, computer and image tools are disabled, and any unexpected built-in item immediately stops the turn. Codex never writes a session transcript in `~/.codex`; the bridge replays only the cloud text the user has approved. The picker reads the installed CLI's bundled, listed model catalog; it offers only every model's own effort levels (including Ultra where supplied), while Automatic stays available as a safe fallback. `check-codex` is the real MCP smoke test. Bridge 0.27.1, panel 0.29.4. |
| 2026-11-13 | **Local-model readiness is visible:** choosing a local provider adds an Ollama status beside Bridge at the lower left: Ready after the bridge sees that model in Ollama, Checking while the bridge reconnects, or Unavailable if it cannot confirm it. It stays out of cloud chats. Panel 0.29.5. |
| 2026-11-13 | **Local replies recover without reopening:** Ollama collapses token-by-token raw thinking into one safe lifecycle signal per model round, leaving bandwidth for response text. While a reply runs, the panel compares the stored event sequence every 1.5 s and redraws when an Electron stream has dropped events, so a completed local reply appears on its own. Bridge 0.27.2, panel 0.29.6. |
| 2026-11-13 | **Compact thinking and a predictable composer:** a run now shows a bounded, scrollable Thinking trace of safe reasoning phases (not raw hidden reasoning). Consecutive streamed chunks collapse into one entry per phase, keeping it calm even for verbose cloud or local models. Drafts grow through six lines; only longer drafts scroll within the composer. Panel 0.29.7. |
| 2026-11-13 | **No empty task activity:** a new run is header-only until it receives an actual thinking milestone or tool step. The trace divider and disclosure control are hidden while empty, avoiding a misleading blank panel. Panel 0.29.8. |
| 2026-11-13 | **A stalled API says so:** when Anthropic's API sends nothing back, `claude -p` waits ~3 min (`StreamNoResponse`), retries, and reports each retry as a `system/api_retry` stream event (checked in the 2.1.317 binary). The bridge ignored these, so a stall looked like a turn stuck on "Starting task". It now turns them into a notice: every stall (minutes apart, with how long it waited) and quick retries (overloaded, rate limit, server error) once per kind, not once per attempt. Bridge 0.27.3. |
| 2026-11-13 | **Opening a review scrolls only the panel:** `scrollIntoView` scrolls every ancestor, so jumping to a card from Needs review (and to the built-in rules) also scrolled Logseq's overflow-hidden layout and left an empty strip at the bottom. Both now scroll only the nearest scrolling box inside `#lsai-panel`, and focus uses `preventScroll`. A UI test wraps the panel in a scrollable box and checks it stays at 0. Panel 0.29.9. |
| 2026-11-13 | **A local model shows what it's doing, and what it thinks,** at the user's request, reversing "never render raw reasoning" (0.29.7/0.29.8). A turn could be silent for minutes while Ollama loaded the model or read the prompt, and the panel only said "Starting task". Before each request the bridge sends a new `status` event: "Loading <model> into memory" when `/api/ps` doesn't list it at our `num_ctx` (Ollama reloads at another size), else "Reading the conversation" / "Reading the results". Thinking streams again, grouped into one event per 250 ms (one per token was what slowed Electron). The panel shows it as plain text under each pass, the last 4,000 characters, following the newest text, and counts seconds in the run header. Claude's thinking shows the same way. Screenshot tests use a fixed clock; note that their pixel threshold misses small grey text changes, so behaviour tests check text. Bridge 0.28.0, panel 0.30.0. |
| 2026-11-13 | **Nothing in the chat shrinks:** the log is a flex column, and an item with `overflow: hidden` may shrink to nothing, so in a chat longer than the window the running reply showed as one line (and a card's Apply/Reject were clipped; the old screenshot baselines had recorded that). `.lsai-log > * { flex-shrink: 0 }`. A reloaded busy chat says "Still working". A UI test fails without the fix (box 2 px). Panel 0.30.1. |
| 2026-11-14 | **No cap on local tool rounds,** at the user's request: the 12-round stop (2026-11-04) cut off a model working through a long list one item at a time. The loop now runs until the model answers or you press Stop; there is still no turn timeout for Ollama, so a model stuck in a loop runs until Stop. API providers keep their 20. Bridge 0.28.1. |
| 2026-11-14 | **All graphs begin enabled:** an untouched Privacy settings state reads Logseq's graph list, enables every graph for approval-gated writes, and saves the selection. Removing a chip is a durable user choice and it is never silently re-added. Bridge 0.28.2. |
| 2026-11-14 | **Stable composer footer:** the composer uses a quiet, non-animated focus tint instead of a flashing blue halo, and its dynamic status controls stay on one horizontally scrollable row instead of changing the footer height. Panel 0.30.3. |
| 2026-11-14 | **T3 Chat colour palette:** dark chat now uses T3's graphite surfaces, navy user messages, restrained electric-blue controls, and high-contrast stopped-task borders. Panel 0.30.4. |
| 2026-11-14 | **Complete T3 palette audit:** light and dark modes now share named T3 colour tokens across tabs, messages, menus, review cards, semantic states, overlays, and shadows. Appearance overrides still derive their message borders from the selected theme. Panel 0.30.5. |
| 2026-11-14 | **Visible web search control:** the globe now sits between **+** and chat settings. Claude and Codex search start on by default and the blue globe turns it off per chat; local models remain unavailable. Codex receives an explicit `web_search = "live"` or `"disabled"` per turn, so it cannot inherit an unrelated CLI setting. Its native search appears as a normal activity step. Browser control remains unavailable in Codex CLI. Panel 0.30.7, bridge 0.28.3. |
| 2026-11-14 | **Panel appearance settings:** the plugin settings page now accepts a font family/stack, a 10–32px font size, and optional hexadecimal background and text colours for light and dark modes. They apply only within Logseq AI and update the live panel immediately. Panel 0.30.2. |
| 2026-11-17 | **API-only safety deadline, requested by the user:** Claude (Pro), Codex and local turns no longer have a bridge-imposed 15-minute kill timer. API-key provider turns instead default to a configurable 60-minute deadline. In their final 30 minutes the panel says how long the reply has run and how much remains, explains that the stop prevents accidental loops, and offers **Continue without a time limit** for that reply. The active warning is included in chat state so reconnecting/opening the panel late cannot hide the choice. Panel 0.30.8, bridge 0.28.4. |
| 2026-11-17 | **Clearer run cards and tab names, requested by the user:** empty provider thinking markers are ignored until actual reasoning text arrives, so a failed or working task never carries a blank “Thinking / Reasoning” box. A cropped tab now shows its full title in a panel-level tooltip on hover or keyboard focus; it is not clipped by the horizontally scrollable tab row. Panel 0.30.9. |
| 2026-11-20 | **Plugin source layout refactor, first pass:** the formerly flat `plugin/src` was grouped by ownership: `app`, `transport`, `chat`, `panel`, `workspace`, `settings`, `shared` and `styles`. This changed no panel behavior. Panel 0.30.10. |
| 2026-11-21 | **Descriptive source structure:** the bridge is now grouped into application, configuration, security, chats, automation, diagnostics, observability, policy, providers, tools and related domains; its prompt is `bridge-system-prompt.md`. Plugin files now use descriptive domain names (`bridge-client.ts`, `chat-view.ts`, `panel-shell.ts`, `tab-layout.ts`, contracts and metadata). `bridge/src/README.md` and `plugin/src/README.md` set the boundaries. The refactor is behavior-neutral, except for correcting the launch-agent's relocated CLI path. Bridge 0.28.5, panel 0.30.11. |
| 2026-11-21 | **Explicit provider variables:** API adapters now identify protocol, request, response step, tool call and stream roles directly; the API, Claude CLI, Codex CLI, Ollama and echo paths name dependencies, sessions, process state, event data and context by purpose instead of opaque one-letter aliases. This is behavior-neutral. Bridge 0.28.6. |
| 2026-11-21 | **Typed provider boundaries:** provider contracts, API protocol types, pure provider utilities, consultation prompt text and SSE mechanics now live in separate focused modules. Fixed the missing runtime logger import, the Codex diagnostic request shape and strict queue-test indexing. This is behavior-neutral outside those diagnostics. Bridge 0.28.7. |
| 2026-11-21 | **Deduplicated bridge helpers:** provider prompts now share date, transcript and numeric-usage helpers; all restricted subprocesses share one explicit environment copier; EDN string quoting and regexp escaping each have one canonical utility. This removes cross-provider imports and keeps the security allowlists intact. Bridge 0.28.8. |
| 2026-11-21 | **Empty chats start where reading starts:** the first-chat prompt no longer uses vertical auto margins, which put it in the middle of an unusually tall panel and made the blank space feel oversized. It now stays at the top of the transcript, with a browser test at a tall viewport. Panel 0.30.12. |
| 2026-11-21 | **Current actions stay visible:** in Summary activity mode, safe tool actions now open as they arrive. Once the model moves on to reasoning, a status, a change card, an answer, or a finished run, the group folds to its one-line action count. Detailed mode remains the explicit full trace, and a manual open/close is respected. Panel 0.30.13. |
| 2026-11-22 | **Reviewed editor and advanced graph controls:** ordinary chats can now ask the plugin to open a visible page/block; page renames use Logseq's SDK only after an always-reviewed before/after card, collision check and whole-subtree privacy check. Moves and page metadata edits recheck source, destination, descendants and privacy scope; restrictive privacy tags may be added but never removed, while `ai-access` may only be newly added as `local-only` or `none`. Reviewed tag/property schema tools and privacy-filtered tag/property/node discovery are available. Raw Datascript queries and tree views are per-graph, off by default, explicitly warn that they bypass `#private`/`ai-access`, and hold outputs matching user-entered banned phrases for Deny, Approve or sentence removal. Bridge 0.28.9, panel 0.30.14. |
| 2026-11-22 | **Advanced raw access can now stay local:** the per-graph Advanced raw graph access setting has an **Only local models can use these tools** switch. When checked, cloud models are not offered arbitrary queries/tree views and direct cloud calls are refused by the bridge as a second guard. Existing saved settings retain their former all-model scope unless the user turns the switch on. Bridge 0.28.10, panel 0.30.15. |
| 2026-11-22 | **Descriptive production names:** production source now uses explicit names for dependencies, tool arguments, contexts, UI elements, rendered content and CLI results across the bridge and panel. Test-local variables were intentionally left alone; tool payload and persisted field names stay stable. This is behavior-neutral. Bridge 0.28.11, panel 0.30.16. |
| 2026-11-23 | **OpenRouter is catalog-driven:** after its Keychain key is present, the bridge reads OpenRouter's fixed models endpoint and caches the compatible text/Chat-Completions/tool models for five minutes. Each picker model gets only the effort levels it advertises; `none` maps to **Off** and `minimal` is now a first-class picker level. **Auto** and manually configured `apiModels.openrouter` entries survive catalog failure. OpenRouter sends `reasoning.effort`, requires routing endpoints to support all sent parameters, and returns opaque reasoning state unchanged only to the next tool request; raw reasoning never becomes panel activity. Bridge 0.28.12, panel 0.30.17. |
| 2026-11-23 | **Utility boundaries are explicit:** route, tool, provider, graph-read and panel entry files now keep orchestration and feature behavior, while JSON parsing/comparison, CLI result decoding, graph text/property formatting, privacy-aware rendering, raw-result review transforms, HTTP request parsing/response writing, saved-chat formatting, request labels and UI view helpers live in focused modules. Existing public test imports remain available through re-exports; behavior is unchanged. Bridge 0.28.13, panel 0.30.18. |
| 2026-11-23 | **Type boundaries are explicit:** named contracts now live beside each feature in `*-types.ts` files (or existing dedicated contracts files). Bridge and panel implementation files retain behavior, classes and functions; compatibility type re-exports preserve current imports. This is behavior-neutral. Bridge 0.28.14, panel 0.30.19. |
| 2026-11-23 | **Feature folders group behavior with its contracts:** every paired bridge and panel runtime/type module now has a feature directory containing `index.ts` and `types.ts`. Shared one-off contracts stay in their dedicated modules, and all callers—including test imports—follow the new locations. This is behavior-neutral. Bridge 0.28.15, panel 0.30.20. |
| 2026-11-25 | **Retrieved note sources start folded:** answers now show a compact **Sources · N** disclosure instead of every RAG source chip. Opening it reveals the same source links; the control reports its state to assistive technology. Panel 0.30.22. |
| 2026-11-25 | **Page context is source-explicit:** the composer now opens a two-column **Context** picker for the route page and Logseq's native right sidebar. Both default to metadata only; full text and inclusion of collapsed right-sidebar panels are deliberate, independent choices. The panel reads only sidebar titles and collapse state from `#right-sidebar-container .sidebar-item.item-type-page`, `.sidebar-item-header`, `.page-title > span:last-child`, and `button[aria-expanded]`; it resolves titles to UUIDs through Logseq, then the bridge re-reads the graph through the CLI so DOM text never reaches a model. Metadata excludes block text, full text is bounded, and both pass through the existing privacy filter. The plugin and marketplace manifests retain `effect: true`. Bridge 0.28.16, panel 0.30.23. |
| 2026-11-25 | **RAG survives embedding context overflow:** Nomic Embed Text v2 MoE has a 512-token input window, so dense or multilingual note fragments can make Ollama return HTTP 400. The bridge still requests untruncated embeddings; on that specific response it retries only the affected input as smaller pieces and combines their normalized local vectors. Other Ollama errors now retain the server's bounded explanation. Bridge 0.28.17. |
| 2026-11-30 | **MCP note context is compact and actionable:** ordinary graph reads no longer append an id to every block; the one outline result already contains its visible children, and exact block operations request ids deliberately. Raw block UUID references are rendered as `[[readable block text]] (id:uuid)` so a model has both meaning and a precise handle; hidden targets remain redacted. Visible Markdown image links can produce bounded standard MCP image content only from the active graph's local `assets/` directory (four PNG/JPEG/GIF/WebP files, 4 MiB each, 8 MiB total; no remote fetches or escaping paths). Completed connected-app cards stay in the dock for 60 seconds and add an **×** dismissal. Bridge 0.28.18, panel 0.30.24. |
| 2026-11-30 | **Qwen3 Embedding gets its own retrieval profile:** the RAG picker offers the deliberate small tag `qwen3-embedding:0.6b`, not Ollama's untagged 8B latest. Its indexed documents are embedded as raw text; queries receive Qwen's English task instruction for personal-knowledge retrieval. Nomic keeps its documented query/document labels, and unknown custom models now keep raw text instead of inheriting a Nomic-only prefix. Changing an embedding model continues to invalidate and rebuild that graph's local vector index. Bridge 0.28.19, panel 0.30.25. |
| 2026-11-30 | **Qwen3 Embedding 0.6B is the global RAG default:** fresh graphs use the exact small multilingual tag. A persisted graph without an old model field stays on Nomic, and an explicitly configured Nomic graph stays there until the user selects Qwen and rebuilds; this prevents an existing vector database from being misread in Qwen's incompatible vector space. Bridge 0.28.20, panel 0.30.26. |
| 2026-11-30 | **RAG now retrieves focused note pieces:** Qwen embedding requests carry a configurable `num_ctx` cap (4,096 tokens by default) so Ollama does not allocate an unnecessarily large request KV cache. New vector chunks target about 1,000 characters and never exceed 1,500; each parent piece carries visible direct-child text while each child remains separately searchable. The index schema advances once so enabled graphs rebuild into that layout. Vector search keeps only each source block’s strongest fragment, combines it with Logseq literal search by the best rank (not fragment-count accumulation), and uses Qwen’s 0.4 semantic cutoff while preserving 0.25 for legacy/custom vector spaces. Fresh graphs budget 3,000 retrieved-note tokens by default. Bridge 0.28.21, panel 0.30.27. |
| 2026-12-01 | **Claude RAG selection is a separate, default-on decision step:** a fresh `claude -p --no-session-persistence` call gets the cloud-visible transcript, newest question, and a broad token-budgeted mix of live exact-word, semantic and graph-neighbour fragments. It returns validated IDs with no fixed 15/5/15 pool/output cap; the Bridge re-renders them against current privacy rules and sends only selected notes that fit the final RAG context budget. Settings expose selector model, effort and optional paid Fast mode. |
| 2026-12-01 | **Turn tracing and safe vector-query acceleration:** every chat turn now produces an append-only, content-free trace: retrieval substeps (including the semantic cutoff), each model call's duration/TTFT/usage/cache counters, every tool, and approval wait time. The panel shows that timeline and a local context-window meter after completion; stable step error codes make a repeated background RAG failure diagnosable without storing provider messages. `traces.jsonl` is removed with its chat. Separately, the RAG store lazily holds exact Float32 vectors in memory after the first search, avoiding a whole SQLite BLOB read/copy per later question. It mirrors writes and releases with **Release RAG memory**. The default remains 1,024 dimensions/full precision: 256-dimensional or int8 variants remain experimental until a labelled retrieval benchmark proves their recall/latency trade-off. Bridge 0.28.22, panel 0.30.28. |
| 2026-12-01 | **Retrieval experiments are evidence-gated:** SQLite FTS5/BM25 is not enabled because it would create a second plaintext copy of note words, outside the current vector-and-hash-only index promise. A fixed, privacy-filtered one-hop link/tag/backlink expansion is enabled before selection with deliberately lower priority and a small technical work budget; personalized PageRank remains off until a labelled personal query set shows a recall@k/answer-quality win. |
| 2026-12-01 | **The plugin never calls Chrome's built-in AI or `SpeechRecognition`.** Right after a probe called `LanguageModel`/`Translator`/`Summarizer` `.availability()` and `SpeechRecognition.available()`, Logseq's page stopped answering DevTools. The cause isn't confirmed: one of those calls or a pause in the open DevTools window. The ban holds until they're proven safe, and a plugin test fails if `plugin/src` names them (HANDOFF §7). |
| 2026-12-01 | **Banned words are global and checked on everything a model gets:** one list for all graphs and models (old per-graph raw-tool lists carry over). The bridge reviews tool results (raw graph access included), attached page/block context, retrieved RAG notes and the Claude selector's candidates, and the memory page. Plain entries are whole Unicode words or phrases, case-insensitive; `/regex/` matches anywhere. Text is split into blocks (an outline bullet with its property lines, a `[n]` RAG source, or a line), and one card asks Deny or Accept per block, or Abort for the whole question. Abort cancels the turn before the model is called (or before the next tool result for a running one); a connected app's result is withheld instead. Answers are remembered per chat by text hash and block uuid, and asked again when a new banned word matches; no panel, a timeout or Stop denies without remembering. The card has no Apply button, so ⌘↩ and Apply all never accept banned text. Privacy rules stay about what a note is (tags, pages, properties); banned words are about its words. The old raw-tool "Remove sentences" choice is gone. Bridge 0.28.23, panel 0.30.29. |
| 2026-12-01 | **Privacy hint in plain words:** under the rules, Settings now says what #private does (it and every block under it stay away from cloud AI; the bridge removes it before sending), that it is "Local models only" by default, and how to hide it from every model. A second line says Claude Desktop and Codex read through the same bridge, rules and banned words, always as cloud models, with the connect command. The ChatGPT desktop app is not named: the bridge connects only Claude Desktop and Codex. Panel 0.30.30. |
| 2026-12-01 | **RAG answer context is now answer-shaped:** indexed pieces carry their full page/breadcrumb path and visible direct-child answer context, so a question heading can retrieve its answer. `search_blocks` also returns that path, direct children and IDs by default, and raw UUID page links become titles. The fixed 15/5/15 selector and eight-source tool limits are gone: a separate Claude selector ranks a broad token-budgeted candidate pool, while the configured RAG context budget remains the final safety boundary. A small privacy-filtered one-hop link/tag/backlink expansion feeds related candidates at lower priority. Bridge 0.28.24, panel 0.30.31. |
| 2026-12-01 | **Attached page context is incremental:** the first selected page/block view goes to its current model recipient; an unchanged view is omitted on later turns, and an edited outline sends just its changed blocks with an explicit update header. A removed part produces a small warning rather than silently leaving stale information. The bridge keeps only selected UUIDs, view flags and SHA-256 fingerprints in temporary RAM, scoped to that chat and recipient—never another copy of note text. A bridge restart safely sends the current page again. |
| 2026-12-01 | **Answers are easier to read without new frontend dependencies:** model-made GFM tables are now real responsive tables. Common fenced Mermaid flowcharts and basic sequence diagrams render locally as SVG built from text nodes; unsupported Mermaid stays a safe source block. The Global prompt editor gained a top-level **Back to chat** control, its page-context wording now says that full text means blocks allowed by privacy rules, and a folded **Sources · N** control no longer squeezes reply metadata into a vertical column on narrow panels. |

| 2026-12-01 | **Plugin-engine migration starts core-first and is explicitly gated:** a source-only shared core introduces portable graph, storage/locking, and runtime capability contracts without a new package install. The existing CLI reader implements the new GraphPort unchanged; bridge compatibility paths and release staging remain in place. The plugin gains an explicit command-palette WebGPU readiness check that runs in a Worker and only requests an adapter. It does not load a model or call browser built-in AI APIs. Future transformer package installation and every model download remain separate approvals. Bridge 0.28.25, panel 0.30.32. |
| 2026-12-01 | **The approved local GPU runtime is now wired but model-free:** exact `@huggingface/transformers@4.3.2` was installed with `--ignore-scripts` and runs only in the serialized plugin Worker. Webpack uses ONNX Runtime's external-WASM build, excludes Node-only transitive packages, and emits the paired single-threaded WASM assets locally. Before a pipeline can load, remote models, filesystem/persistent caches and cross-origin storage are disabled; a fetch fence permits only the chosen `lsp:` plugin model subtree and those two assets. No model was downloaded or exposed, and each pinned model artifact still needs its own approval, SHA verification, benchmark and reindex decision. Panel 0.30.33. |
| 2026-12-02 | **Native graph reads are now a plugin capability and the retired helper is removed:** `SdkGraphPort` uses Logseq's documented `DB.datascriptQuery` behind the shared GraphPort contract, so the migration path has no separate Node installation. Its strict SDK-map adapter drops host-added `content` and `full-title` fields before normalized nodes reach policy code; user text stays in query inputs and UUIDs are validated literals. A Command Palette readiness check exercises only property metadata and shows no note text. The helper source/build tree, route, token scope, settings, tests, and build instructions are removed. The unpacked-plugin entry bundle is versioned at package 0.1.1, so Reload cannot reuse its prior cached URL. The existing bridge remains the compatibility engine while native reads are beta. Bridge 0.28.26, panel 0.30.34. |
| 2026-12-02 | **Native/Bridge read parity is now a content-free beta diagnostic:** the Command Palette comparison chooses a bounded set of native entity ids, runs the same fixed GraphPort cross-section on both adapters, and compares canonical local fingerprints. The read-only plugin-token route accepts at most 12 integer ids and returns operation names, states, and opaque fingerprints—never a title, block, property value, or raw tool result. A mismatch names only the fixed operation to investigate. Bridge 0.28.27, panel 0.30.35, unpacked plugin 0.1.2. |
| 2026-12-02 | **Parity diagnostics now include only broad result shapes:** every opaque parity entry carries a value kind and item count, so a migration mismatch can be classified without exporting entity IDs, note text, titles, properties, or fingerprints to the UI. Error codes are limited to a fixed safe alphabet before crossing the local route. A mismatch also emits a local DevTools-only structural summary (operation name, result state, kind/count and safe code), with no values or fingerprints. The plugin also pins a parity request to its already app-served active graph, preventing a Bridge with several Logseq servers available from silently choosing a different first graph; that local identity is never returned. A graph-selection conflict now produces a fixed beta warning instead of surfacing the Bridge error. Bridge 0.28.31, panel 0.30.39, unpacked plugin 0.1.6. |
| 2026-12-02 | **Native graph reads now explicitly gate legacy Logseq schemas:** a fixed ID-only probe distinguishes the DB schema (`:block/title`) from the older OG shape (`:block/original-name`/`:block/content`). The beta adapter never reinterprets legacy `content` as a modern title, so it neither leaks nor reads old block bodies by accident; readiness and parity show a fixed unsupported-schema warning until a separately reviewed legacy adapter exists. Bridge 0.28.32, panel 0.30.40, unpacked plugin 0.1.7. |
| 2026-12-02 | **Future plugin GPU models now have an artifact-level integrity gate:** a model manifest declares each allowed relative file with its exact byte length and SHA-256, and the Transformers.js fetch fence admits only those exact `lsp:` files plus its two emitted ONNX Runtime assets. A streaming SHA-256 verifier checks an onboarding stream without retaining a multi-gigabyte artifact in renderer memory. It makes no fetch, storage write, model download, or activation itself; every real model remains a separate approval. Bridge 0.28.33, panel 0.30.41, unpacked plugin 0.1.8. |
| 2026-12-02 | **The plugin engine now has a narrow FileStorage boundary:** the `engine-v1/` adapter implements the shared text key/value port, returns only its own deterministic keys, rejects traversal/ambiguous paths and non-text values, and exposes no broad clear operation. It is intentionally unused until the read-only engine/chat schema lands, so this step creates no storage file, migration, graph read or graph write. Bridge 0.28.34, panel 0.30.42, unpacked plugin 0.1.9. |
| 2026-12-02 | **Plugin-engine state now requires a real cross-window lock:** the Web Locks adapter gives each safe engine key a `logseq-ai/engine-v1/` exclusive name and serializes read-modify-write callers. It intentionally has no in-memory fallback, so a host without Web Locks fails closed instead of allowing two Logseq windows to corrupt future chat state. It still has no active storage caller, graph access, migration, or model download. Bridge 0.28.35, panel 0.30.43, unpacked plugin 0.1.10. |
| 2026-12-03 | **Native SDK reads now reject an unverified pagination claim:** a real DB-host probe showed `DB.datascriptQuery` ignores Datalog `:limit` and rejects an options object. Schema detection is now one count aggregate instead of materializing entity ids, and every operational native read has a strict result safety cap (at most 500, or the caller's smaller limit) that fails closed before normalized nodes reach policy code. This is not pagination; a verified host pagination contract remains required before a plugin-engine read cutover. Bridge 0.28.36, panel 0.30.44, unpacked plugin 0.1.11. |
| 2026-12-03 | **The Companion can now opt into Logseq's native HTTP reader without the `logseq` CLI:** when its process receives `LOGSEQ_AI_NATIVE_HTTP_TOKEN`, it reuses the shared strict `SdkGraphPort` against the loopback-only `/api` endpoint and follows the graph the app currently serves. The token is never placed in bridge config, plugin settings, or the repository. This beta path is intentionally read-only: it excludes reviewed writes and CLI-only raw/advanced tools; the normal CLI backend remains the default without that environment variable. Bridge 0.28.37, panel 0.30.45, unpacked plugin 0.1.12. |
| 2026-12-03 | **Plugin-engine chats now have a durable, isolated journal core:** each future beta chat is one versioned JSONL FileStorage value below `engine-v1/chats/`, with metadata first and contiguous message records after it. `EngineChatStore` holds the real cross-window lock for every collection operation and rewrites the single journal rather than relying on FileStorage append/transactions or a mutable global index. It rejects malformed state, unsafe IDs/keys, duplicate message IDs and oversized journals; it never imports Bridge chats. A deliberate Command Palette check creates then removes its own empty journal to validate the real FileStorage/Web Locks boundary, without reading a graph. No chat flow, model request, graph read or graph write is enabled. Bridge 0.28.38, panel 0.30.46, unpacked plugin 0.1.13. |
| 2026-12-03 | **Plugin-engine Ollama now has a bounded, buffered transport boundary:** `PluginOllamaClient` reaches only a strict `http://127.0.0.1:<port>` through Logseq `Net.request`; it never uses browser `fetch`, a remote endpoint, or `/api/pull`. It filters cloud-style and `remote_host` catalog entries, rechecks a selected model against that local tool-capable catalog, sends a fully buffered `stream: false` chat request with no cache/retry and an abortable host request, and converts a validated result into the normal provider-event vocabulary. Tool calls from that result fail closed until a reviewed plugin ToolRunner exists. The user-triggered catalog-only command neither starts nor downloads a model. There is still no Plugin-engine chat selection, graph access, or model call on startup. Bridge 0.28.39, panel 0.30.47, unpacked plugin 0.1.14. |
| 2026-12-03 | **Plugin-engine privacy decisions are now shared, not copied:** the pure rule parser and fail-closed `Policy` visibility engine moved into browser-safe `core/`; Bridge paths retain compatibility exports and the plugin has a narrow re-export for the later read-only tool layer. Existing privacy regression tests remain the behavior oracle for deny/allow, `#private`, `ai-access`, property/tag and parent-chain cases; a plugin test imports the same core logic. No plugin settings load it yet, and this change does not enable a graph read, a tool, a chat, a network request, or a model call. Bridge 0.28.40, panel 0.30.48, unpacked plugin 0.1.15. |
| 2026-12-03 | **Plugin-engine privacy-list semantics are now shared too:** `core/` owns the exact Local/Cloud/None list defaults, validation, 200-rule bound, case-insensitive deduplication and conversion to compiled policy rules. The existing Bridge `PrivacyRules` still alone reads/writes `privacy.json`, now through that same normalizer; the plugin merely exports the pure helper for its future FileStorage migration. Invalid input yields no partial replacement. No plugin state is created, no graph is read, and no model call is enabled. Bridge 0.28.41, panel 0.30.49, unpacked plugin 0.1.16. |
| 2026-12-03 | **Plugin-engine read tools now have a narrow source-only foundation:** `PluginEngineReadOnlyTools` accepts only an explicit normalized graph port, active-DB guard and shared fail-closed policy. Its two bounded operations (`getPage`, `searchPages`) validate locality before host access, hide cloud-ineligible pages as missing, remove hidden subtrees, and redact declared links to hidden or unresolved targets. The plugin entry does not construct it: there is still no settings migration, ToolRunner, model call, UI route, graph mutation, content review, audit/event path, or active Plugin-engine chat. Bridge 0.28.42, panel 0.30.50, unpacked plugin 0.1.17. |
| 2026-12-03 | **Plugin-engine content-review semantics are now shared without activating review:** browser-safe core code now owns banned-word list validation, Unicode whole-word/phrase and `/regex/` matching, rendered text-unit splitting, removed markers and stable unit keys. The Bridge's stateful `ContentReview` still owns persisted-settings access, cards, remembered choices, cancellation and audit. The plugin only re-exports the pure grammar for a future ToolRunner; it creates no review state, graph request, model call or UI. Bridge 0.28.43, panel 0.30.51, unpacked plugin 0.1.18. |
| 2026-12-03 | **Hidden-reference redaction is now one shared fail-closed primitive:** core code owns the exact declared-link redactor used by both the existing Bridge and the source-only plugin read foundation; compatibility exports keep Bridge behavior unchanged. It replaces only listed hidden/unresolved title or UUID links and never broad-matches ordinary text. This does not construct the plugin read class, add a ToolRunner, or enable any graph/model/UI operation. Bridge 0.28.44, panel 0.30.52, unpacked plugin 0.1.19. |
| 2026-12-03 | **Provider lifecycle types are now shared before any plugin turn exists:** core code defines the model-effort/catalog contract and content-free lifecycle-event union. The Bridge preserves its established compatibility export; the buffered plugin Ollama client proves its start/completion events are a constrained subset. This is not a provider migration: no plugin model is selected, started, called, persisted or routed through a ToolRunner. Bridge 0.28.45, panel 0.30.53, unpacked plugin 0.1.20. |
| 2026-12-03 | **Plugin privacy state now has an explicit, fail-closed migration boundary:** a dormant `PluginPrivacySnapshotStore` can persist only one complete versioned FileStorage record below `engine-v1/privacy/`, under the real cross-window Web Lock. The record includes raw config deny/allow rules and normalized Local/Cloud/None pills, validates its exact shape and every rule before replacement, and cannot partially overwrite a prior snapshot. Missing state returns `null`; corrupted state throws; neither produces an inferred policy. Nothing constructs this store from the plugin entry or imports Bridge state automatically, so no graph/model/UI route is enabled and the Bridge remains the active privacy owner. Bridge 0.28.46, panel 0.30.54, unpacked plugin 0.1.21. |
| 2026-12-03 | **Approval-card types are now shared without moving an approval queue:** `core/` owns the browser-safe preview/request/view/decision/outcome shapes and future narrow card ports. The Bridge and panel retain compatibility aliases, eliminating their duplicate structural vocabulary. The stateful Bridge `Approvals` queue still exclusively owns panel reachability, timers, UUIDs, live cancellation, events and every write decision; the plugin has no queue, decision UI route, ToolRunner or write path. Bridge 0.28.47, panel 0.30.55, unpacked plugin 0.1.22. |
| 2026-12-03 | **The approval queue state machine is now shared but still inactive in the plugin:** `ApprovalQueue` moved into browser-safe core with an injected event sink, clock and secure-ID source; it carries the same no-panel rejection, timeout, grace-period, Apply-all, banned-review and Abort behavior. The Bridge keeps its `Approvals` compatibility export and remains the only production constructor, so all live cards, audit/event integration and writes remain there. The plugin merely proves the queue can run against fake browser-safe ports; it has no queue instance, ToolRunner, decision endpoint or graph mutation. Bridge 0.28.48, panel 0.30.56, unpacked plugin 0.1.23. |
| 2026-12-03 | **Content review and its audit receipt are now browser-safe shared code:** `ContentReview` moved into `core/` with the existing grammar, remembered per-chat hash/UUID choices, bounded cards, Abort semantics and fail-closed no-card behavior. SHA-256 comes from Web Crypto or an injected digest port, while approvals, cancellation, notices and audit writes are explicit ports; `AuditEntry` is shared structural data only. Bridge compatibility exports retain its live behavior and the Bridge remains the only production constructor. The plugin re-exports the class but constructs nothing—there is still no setting, card UI, ToolRunner, graph/model route or persistence path. Bridge 0.28.49, panel 0.30.57, unpacked plugin 0.1.24. |
| 2026-12-03 | **The shared ToolRunner now carries the existing tool boundary without activating it in the plugin:** `core/` owns provider-neutral tool contracts, input validators, note-data wrapping, read-result review, audit/event receipts, approval binding, worker read-only gating and browser-Web-Crypto IDs. Its dependencies are injected ports, so it imports neither Node nor graph code. The Bridge preserves its existing behavior through a thin wrapper that adds `GraphError` classification, structured failure logging and connected-app labels. The plugin has only a re-export; its entry creates no tools, runner, queue, reviewer, audit/event path, graph call or model loop. Bridge 0.28.50, panel 0.30.58, unpacked plugin 0.1.25. |
| 2026-12-04 | **Graph-property semantics are now one browser-safe shared grammar:** `core/` owns the settable type and built-in allowlists, reader-facing type labels, exact/case-insensitive property resolution, ambiguous-title failure and local calendar/date-time parsing. Bridge read/write tools retain their compatibility import and behavior, including the canonical tool-input error. The plugin only re-exports this pure module; it creates no graph reader, writer, tool, card or mutation route. Bridge 0.28.51, panel 0.30.59, unpacked plugin 0.1.26. |
| 2026-12-04 | **Proposed graph-write text is now one browser-safe shared grammar:** `core/` owns bounded outline normalization, explicit tag recognition and EDN encoding, plus compact preview labels. It preserves existing tool-input failures and does not know how to call a graph adapter. Bridge compatibility imports retain all live CLI/write-card behavior. The plugin re-exports only the validator and creates no writer, approval card, tool or mutation route. Bridge 0.28.52, panel 0.30.60, unpacked plugin 0.1.27. |
| 2026-12-04 | **Privacy-aware graph-read rendering is now one browser-safe shared boundary:** `core/` owns the injected reader/policy contract, visible collector, hidden-reference resolution, property display and outline/search/discovery formatting, including the existing bounded input/range guards. Bridge compatibility exports preserve every live read path. The plugin only re-exports the primitives: it creates no graph reader, tool, model prompt or mutation route. Bridge 0.28.53, panel 0.30.61, unpacked plugin 0.1.28. |
| 2026-12-04 | **The complete privacy-filtered graph-read catalog is now shared too:** `core/` owns the existing page/block/search/backlink/task/discovery/property tool definitions and their bounded schemas, with all graph/policy dependencies injected. Bridge keeps CLI-specific graph guarding outside core and its compatibility export preserves live behavior. The plugin only re-exports this catalog; it creates no graph reader, tool route, model prompt or mutation path. Bridge 0.28.54, panel 0.30.62, unpacked plugin 0.1.29. |
| 2026-12-04 | **UI-only editor navigation now shares the browser-safe core too:** `core/` owns the page/block navigation definitions with injected reader/policy dependencies and an explicit interactive event port; connected-app callers fail closed. The Bridge retains its live event subscriber. The plugin only re-exports these definitions and creates no host caller, graph reader, tool/model route or mutation path. Bridge 0.28.55, panel 0.30.63, unpacked plugin 0.1.30. |
| 2026-12-04 | **Graph-write property presentation is now shared pure groundwork:** `core/` owns safe EDN-keyword validation and approval-card property-value formatting. Bridge compatibility exports preserve its live writer behavior and graph error. The plugin re-exports only the helpers; it creates no writer, approval route, model prompt or mutation path. Bridge 0.28.56, panel 0.30.64, unpacked plugin 0.1.31. |
| 2026-12-04 | **Plugin-engine local text turns now have a dormant composition boundary:** `PluginEngineTurnRunner` accepts only injected chat, lock, buffered-Ollama, identity and event ports. An explicit call locks one chat, persists a user message, sends the injected system prompt plus durable text transcript to a local validated model, then persists its assistant text before emitting lifecycle events. It is not constructed by the plugin entry and has no panel route, graph access, tool execution, approval/audit path or automatic model request. Bridge 0.28.57, panel 0.30.65, unpacked plugin 0.1.32. |
| 2026-12-04 | **Dormant local-turn prompts now have an explicit context bound:** the coordinator reserves 4,096 reply tokens using the established conservative three-characters-per-token estimate, retains the system prompt and newest user input, then keeps the longest coherent user-led suffix of durable history that fits. The full journal is never pruned. A selected context too small for the reserve, or a current input that cannot fit even by itself, fails before it takes a lock, writes storage or calls a model. This remains an unconstructed, graph-free source boundary. Bridge 0.28.58, panel 0.30.66, unpacked plugin 0.1.33. |
| 2026-12-04 | **Future GPU embedding requests now have bounded worker inputs and replies:** at most 64 text values, 128 KiB each and 512 KiB total cross the worker boundary; the client rejects over-limit input before `postMessage`, and rejects non-finite, ragged or wrong-count reply vectors. The embedded runtime enforces the same input gate before pipeline invocation. This adds no picker, artifact, download, WebGPU inference, graph request or model activation. Bridge 0.28.59, panel 0.30.67, unpacked plugin 0.1.34. |
| 2026-12-04 | **The bounded native-read foundation can now compose into the shared lifecycle without activation:** an adapter turns only `getPage` and `searchPages` into standard read ToolDefs, rejects unknown arguments before graph access, and maps only deliberate bounded-read refusals to model-visible input errors. A fake-only ToolRunner test proves ordinary untrusted-note wrapping, lifecycle events and content-free audit receipts. The adapter constructs no reader, policy, runner, reviewer, event/audit sink, model, UI or graph route; `plugin-entry.ts` still imports none of it. Bridge 0.28.60, panel 0.30.68, unpacked plugin 0.1.35. |
| 2026-12-04 | **Plugin-engine audit receipts now have a dormant, content-free storage boundary:** `PluginEngineAuditStore` keeps only strict shared audit fields and bounded UUID/count metadata in a versioned, locked `engine-v1/audit/receipts.jsonl` journal. It fails closed on malformed state, has explicit per-chat deletion that removes any receipt or torn line naming that chat, and rejects unrecognised payload fields before storage. Nothing constructs it from the plugin entry or imports Bridge audit data, so this adds no graph/model/UI route or live audit write. Bridge 0.28.61, panel 0.30.69, unpacked plugin 0.1.36. |
| 2026-12-04 | **Custom instruction semantics and storage now have a dormant plugin boundary:** browser-safe core owns the Bridge-compatible 8,000-character normalizer and safe `<user_instructions>` prompt wrapper; the Bridge keeps its compatibility API. `PluginEngineUserInstructionsStore` persists only a complete normalized user snapshot under its own versioned Web-Locked FileStorage key, removes it on blank input, and fails closed on corrupt state. It is not constructed by the plugin entry, imports no Bridge file, and supplies no settings/panel/model route. Bridge 0.28.62, panel 0.30.70, unpacked plugin 0.1.37. |
| 2026-12-04 | **Memory-page read semantics are now shared without activating memory:** core owns the existing injected privacy-filtered page-view cache, block-only parser, 6,000-character cap and safe `<memory>` prompt framing. Bridge compatibility exports preserve the live memory/approval route; the plugin only re-exports the boundary and constructs no reader, memory page, `remember`/`forget` tool, prompt or model flow. Bridge 0.28.63, panel 0.30.71, unpacked plugin 0.1.38. |
| 2026-12-04 | **Content-free turn tracing is now shared without activating plugin tracing:** core owns the existing event-to-trace recorder, identifier/count/usage normalizers and safe error-code classifier. Bridge compatibility exports preserve the live inspector and JSONL trace file; the plugin only re-exports the pure recorder and constructs no provider observer, trace store, graph route or panel inspector. Bridge 0.28.64, panel 0.30.72, unpacked plugin 0.1.39. |
| 2026-12-04 | **Plugin Ollama now has a dormant one-shot tool-round wire boundary:** a separate `completeToolRound` sends 1–32 bounded function schemas and returns at most 16 structurally validated calls only when their names were offered. Schemas and call arguments are copied as bounded JSON records; normal text completion still refuses model tool calls. The API has no ToolRunner, tool executor, graph, audit, review, storage, panel or entry-point caller, so it cannot form a tool loop or activate a model path. Bridge 0.28.65, panel 0.30.73, unpacked plugin 0.1.40. |
| 2026-12-04 | **The dormant tool-round transport now safely represents a later round's transcript:** it accepts only an ordered, complete assistant-call/tool-result chain whose names were offered; it converts that narrow camel-case API to Ollama's wire fields and rejects missing, extra, unoffered or out-of-order results before catalog/model I/O. Tool-result text must still come from a future reviewed runner—the transport has no executor, graph, audit, review, storage, panel or entry-point caller. Bridge 0.28.66, panel 0.30.74, unpacked plugin 0.1.41. |
| 2026-12-04 | **The first plugin-engine read-only tool-loop composition is now source-complete but dormant:** `PluginEngineToolLoop` accepts only injected buffered transport and reviewed ToolRunner ports, offers only `kind: 'read'` definitions, snapshots every request, permits at most 16 model rounds/128 calls, and retains system/current-turn context while replacing old tool results with a content-free marker. It rejects length-limited, unoffered and write calls. `PluginEngineTurnRunner` may receive that loop explicitly and persists only its final answer; `plugin-entry.ts` constructs neither loop, runner, graph reader, policy, audit/review path nor model route. Bridge 0.28.67, panel 0.30.75, unpacked plugin 0.1.42. |
| 2026-12-04 | **The dormant read-only engine can now be composed end-to-end through explicit ports:** `createPluginEngineReadOnlyRuntime` creates the existing bounded native reads, their two read ToolDefs, required content review, shared ToolRunner, bounded Ollama loop and turn coordinator from a caller-supplied reader, policy, graph guard, chats, lock, buffered transport, audit and activity ports. It supplies no write definition, approval queue, host global, policy import, settings, UI route or automatic model call. A fake-only integration test proves reviewed note framing, audit/events, durable final-answer persistence and no text-only transport fallback. `plugin-entry.ts` imports none of it. Bridge 0.28.68, panel 0.30.76, unpacked plugin 0.1.43. |
| 2026-12-04 | **Composed local turns now retain their own content-free lifecycle receipts:** the optional standalone `PluginEngineTurnRunner` audit port records `turn.start` immediately before a local model call and a `turn.end` outcome before exposing a successful completion; model errors/cancellation attempt the matching safe end receipt. The full read-only runtime always supplies that port, so its tool receipt is bracketed by local turn receipts without logging prompt, response or tool text. It remains unconstructed by the plugin entry and has no selected chat/model route. Bridge 0.28.69, panel 0.30.77, unpacked plugin 0.1.44. |
| 2026-12-04 | **Dormant engine-chat removal now preserves the audit deletion guarantee:** the full explicit-port runtime requires removable chat and audit-forget ports, serializes removal behind the existing per-chat turn lock, and erases the engine-owned content-free audit receipts before it removes the journal. If audit erasure fails, the chat remains for a safe retry; malformed IDs fail before either port. No app imports the composer, so no UI deletion route or live state change was activated. Bridge 0.28.70, panel 0.30.78, unpacked plugin 0.1.45. |
| 2026-12-04 | **The dormant runtime now has one production-adapter factory without a route:** `createPluginEngineNativeReadOnlyRuntime` requires a pre-saved plugin privacy snapshot before it touches the DB, verifies Logseq's supported DB schema, and constructs only plugin-owned `SdkGraphPort`, FileStorage/Web-Lock chats, audit journal and user-instructions store around the generic read-only runtime. It never imports Bridge state/settings, invokes a model, registers a UI command, or silently defaults privacy. Fake-host coverage proves the missing-snapshot refusal happens before graph/model I/O and the concrete stores can complete then delete one local read-only turn. Bridge 0.28.71, panel 0.30.79, unpacked plugin 0.1.46. |
| 2026-12-04 | **Plugin-engine privacy now has an explicit, graph-bound import—not a chat cutover:** the visible Command Palette command asks the authenticated Bridge for only the active graph's raw config deny/allow rules and normalized Local/Cloud/None pills. The Bridge follows and rechecks that exact graph before exporting; the plugin rechecks it, validates the complete input and writes a locked v2 FileStorage snapshot bound to that graph. An unbound v1 record and a mismatched graph both fail closed before the native factory can probe the DB or call a model. The command starts no chat/model, reads no note text, and does not select the dormant runtime. Bridge 0.28.72, panel 0.30.80, unpacked plugin 0.1.47. |
| 2026-12-04 | **The native runtime now detects graph or policy drift before exposure:** its concrete factory requires an active-graph port, fingerprints the complete graph-bound privacy snapshot, and rechecks both before construction, every future turn, and even a direct public tool-loop run. A changed graph or policy fails before the turn lock/journal, DB query, reviewed tool, or local model request; a successful tool-enabled turn rechecks again immediately before the loop runs. This remains a dormant adapter boundary with no selected chat route. Bridge 0.28.73, panel 0.30.81, unpacked plugin 0.1.48. |
| 2026-12-05 | **The explicit graph-bound safety import now carries the banned-word safeguard too:** the authenticated plugin route exports the active graph's raw deny/allow rules, Local/Cloud/None pills, and only the global banned-word policy—not note data. The plugin validates and atomically writes a v3 snapshot; old v1/v2 records fail closed. The concrete native factory now owns `ContentReview` itself, sourcing terms from that exact snapshot and recording consent into its own audit journal, so a caller cannot swap in an empty list or omit receipts. Policy/graph drift immediately before review withholds the tool result. No chat/model/UI route was selected. Bridge 0.28.74, panel 0.30.82, unpacked plugin 0.1.49. |
| 2026-12-05 | **Custom instructions now have their own explicit one-way migration:** the visible Command Palette command asks the plugin-token Bridge route for one normalized global user-authored string only. It carries no rule override, built-in prompt, file path, graph identity or note data. The plugin validates its exact response shape, normalizes it into the existing Web-Locked engine-owned snapshot, clears only that key when the Bridge has no custom instructions, and leaves an earlier snapshot untouched on malformed input. It starts no chat/model and does not select the dormant runtime; custom rule overrides remain a separate migration. Bridge 0.28.75, panel 0.30.83, unpacked plugin 0.1.50. |
| 2026-12-05 | **Custom rule overrides now have a separate explicit migration:** the visible command receives either one normalized edited rule string or `null` from the plugin-token Bridge route. `null` preserves the plugin's own caller-supplied built-in prompt; the Bridge never copies its built-in prompt, rule file path, graph identity or note data. The plugin validates the exact response, stores only a non-empty override under its own Web Lock, and cannot replace old state on malformed input. The native factory uses a stored override before its custom-instructions wrapper, while code-enforced privacy and approval boundaries remain outside prompt text. No chat/model route was selected. Bridge 0.28.76, panel 0.30.84, unpacked plugin 0.1.51. |
| 2026-12-05 | **Plugin-engine chat journals are now physically graph-scoped before any native chat route can be selected:** the production factory derives an opaque Web-Crypto SHA-256 namespace (`engine-v1/graphs/g1-…/chats/`) from the exact active graph, so graph names never appear in FileStorage keys and one graph cannot enumerate another graph's journals. Web Crypto and Web Locks both fail closed; existing unscoped dormant journals are neither discovered nor imported. The native runtime passes its snapshot-bound active graph into that factory, and the live storage diagnostic now requires an active graph while still creating/removing only its empty test journal. No chat/model/UI route was selected. Bridge 0.28.77, panel 0.30.85, unpacked plugin 0.1.52. |
| 2026-12-05 | **Content-free Plugin-engine audit receipts now share that opaque graph boundary:** production audit stores use the same exact-active-graph SHA-256 root with their own `audit/receipts.jsonl` file, so a future inspector cannot enumerate another graph's model/tool receipt metadata. Old unscoped audit state is neither discovered nor imported; Web Crypto and Web Locks fail closed. The native factory awaits graph-scoped chat and audit construction only after its saved snapshot/active-graph checks, while the app still selects no runtime or model route. Bridge 0.28.78, panel 0.30.86, unpacked plugin 0.1.53. |
| 2026-12-05 | **The Plugin engine has its first explicit native-runtime preflight, not a chat cutover:** a visible Command Palette check constructs the concrete read-only factory only after the active graph has an explicit saved privacy snapshot. It uses a plugin-owned read-only base prompt, verifies the DB schema/metadata and graph-scoped storage adapters, then discards the runtime. It never creates a journal or audit receipt, enumerates Ollama, sends a prompt, imports Bridge state, or exposes a selectable chat/model route. Missing/mismatched policy and unsupported schemas still fail closed. Bridge 0.28.79, panel 0.30.87, unpacked plugin 0.1.54. |
| 2026-12-05 | **The native preflight now handles Logseq DB's missing FileStorage record correctly:** this host rejects a missing `read-plugin-storage-file` instead of honoring its declared `undefined` result. The narrow engine adapter checks its paired `hasItem` endpoint first and recognizes only `false` as an absent optional record; malformed existence values and all other host errors still fail closed. This lets a first-run preflight give the deliberate “saved privacy snapshot” refusal rather than expose a raw host error, without creating state or adding a chat/model route. The patch version also changes the unpacked iframe cache key so Logseq loads the rebuilt adapter. Bridge 0.28.80, panel 0.30.88, unpacked plugin 0.1.55. |
| 2026-12-05 | **Plugin beta is now an explicit, local read-only chat route:** the existing chat shell gets a separate **Plugin beta** action and Command Palette command; all historical/default tabs remain on Bridge. Selecting it first verifies the graph-bound snapshot/schema, then uses only the native DB, graph-scoped FileStorage chat/audit journals, and already-installed local Ollama models—never a Bridge proxy, cloud provider, model pull, attachment, web/fast mode, save-to-page or write route. Its adapter keeps the visible turn ID through tools/audit and supports Stop. Text that requires content review is withheld rather than shown until the existing approval-card UI is bound to the native route. Bridge 0.28.81, panel 0.30.89, unpacked plugin 0.1.56. |
| 2026-12-05 | **Plugin beta now uses the existing banned-word review cards:** its in-memory native adapter creates the shared `ApprovalView`, emits the existing `approval.request`/`approval.resolved`/`notice` events, and accepts only the card UI's per-item answers. Accept, deny and Abort stay inside the selected native chat; a Stop, deletion or tab close resolves any waiting card as aborted before cancellation/removal, and stale or duplicate decisions do nothing. The native factory still owns the snapshot terms/audit sink and rechecks graph/privacy; no write card, approval queue, Bridge proxy, cloud route or model download was added. Bridge 0.28.82, panel 0.30.90, unpacked plugin 0.1.57. |

| 2026-12-05 | **The first native SDK write boundary is an unselected append-only seam:** PluginEngineSdkInsertWriter converts a strict bounded outline into an Editor.insertBatchBlock batch only after an injected active-graph guard. It rejects invalid UUIDs, malformed/skipped indentation, cancellation and malformed host confirmations; it neither imports Logseq globals nor offers a ToolDef. It is not wired to Plugin beta, approvals, previews, audit, write policy or a model, so no graph mutation route is active. Disposable-graph DevTools probes confirmed the host returns a valid UUID for each batch node and that the nested probe can be read back before its generated page is deleted. Tags, links, properties, positioning, preview and reviewed composition remain separate Sandbox work. Bridge 0.28.83, panel 0.30.91, unpacked plugin 0.1.58. |
| 2026-12-05 | **The native append seam now has a source-only reviewed composition:** an unselected append_blocks ToolDef accepts only one visible parent UUID and a plain strict outline. It creates the existing blocks approval card with alwaysAsk, rechecks the parent and its privacy chain before and after the card, passes a live abort signal to the verified SDK writer, and writes content-free target-UUID receipts for applied, rejected, failed, or aborted outcomes. Links, tags, macros and properties are rejected before graph access; plans are immutable and writer-originated. No selected runtime imports this ToolDef, so Plugin beta has no write capability, setting, card queue, auto-apply or model route. Bridge 0.28.84, panel 0.30.92, unpacked plugin 0.1.59. |
| 2026-12-05 | **The append seam now pins the one verified-safe SDK placement:** a contained host matrix showed that omitted batch options insert a page sibling, while explicit sibling:false inserts a child under the target. The writer now supplies that explicit immutable option and has no position argument. The host's sibling-before mode mis-targeted a stale disposable page, so before/sibling positions remain deliberately unavailable pending an upstream fix and repeatable host proof. Plugin beta still imports no write seam. Bridge 0.28.85, panel 0.30.93, unpacked plugin 0.1.60. |
| 2026-12-05 | **Plugin beta now has its first selected native write:** local tool rounds offer only read tools plus append_blocks. The append tool uses the existing card UI, explicit parent/privacy rechecks, cancellation, content-free audit receipts, and the verified child-only SDK call. Bridge remains the default; links, tags, properties, tasks, positioned inserts, attachments, cloud and auto-apply remain unavailable. Bridge 0.28.86, panel 0.30.94, unpacked plugin 0.1.61. |
| 2026-12-05 | **Plugin beta append is now addressable without UUID exposure:** selected get_page results add opaque append-ref handles scoped to the current chat turn. append_blocks accepts only one such handle, resolves it in memory, and still rechecks the real visible parent before the card and mutation. Bridge 0.28.87, panel 0.30.95, unpacked plugin 0.1.62. |
| 2026-12-05 | **Plugin beta can now edit a visible plain-text block:** update_block accepts only a current-turn opaque block handle and a single plain-text replacement. It cards the exact diff, rechecks target visibility and unchanged content, then updates only after approval. Bridge 0.28.88, panel 0.30.96, unpacked plugin 0.1.63. |
| 2026-12-06 | **A graph edit no longer rebuilds the native RAG index.** Once an index existed, every DB change started a whole-graph rescan and re-embed 800 ms later (hours on a ~70k-chunk graph, @ai's own replies included). `NativeRagRefreshScheduler` now only records the changed blocks and the Engine dialog says the index is out of date; an explicit build clears it. Incremental refresh of just the changed pages follows with the v2 store (Plan v0.1 item 4). Panel 0.30.98, unpacked plugin 0.1.68. |
| 2026-12-06 | **Native @ai answers once, after you leave the block, and only in inert plain text.** Every DB save used to start a run, so autosaves of a half-typed question could each get a reply; @ai now waits until `Editor.checkEditing()` no longer reports the block and it has been quiet for 1.5 s (the bridge-era plugin had the same gate). The reply was inserted with `Editor.insertBlock` with only `@ai` replaced, so model output could create tags, pages, block references or properties, or render a remote image/iframe (an exfiltration path for a prompt-injected note). `inertGraphText` now neutralizes each construct while keeping the words. Plan v0.1 items 8 and 9. Panel 0.30.99, unpacked plugin 0.1.69. |
| 2026-12-06 | **Browser-local chat: full replies, real Stop, streaming, tool calls and exact prompt fitting.** Replies were capped at 96 new tokens (now 512, with a cut-off notice). Stop only discarded the promise; each generation now has `InterruptableStoppingCriteria` and an `interrupt-chat` message that bypasses the serialized worker queue. Visible text streams through a new worker `text` reply; `<tool_call>`/`<think>` markup is filtered. transformers.js 4.3.2 passes `tools` to the chat template but never parses calls (no `tool_calls` in any build), so one parser now reads `<tool_call>` JSON for every model; LFM2 is chat-only because its call markers are special tokens that decoding strips. Thinking is off for every model. The worker counts prompt tokens with the model's own tokenizer and template (no GPU session), and the transport trims retrieved passages, then old history, then the longest current-turn tool result to fit the 1,536-token limit; the turn runner's coarse budget rose to 20,480 tokens so it no longer refuses what the exact fit can handle. Plan v0.1 items 5, 6, 7 and streaming. Panel 0.30.100, unpacked plugin 0.1.70. |
| 2026-12-07 | **@ai gets its page as context.** The request is rendered like the native `get_page` output (visible references as titles, hidden ones as `[hidden]`) through a new `PluginEngineReadOnlyTools.pageOutline`, which shares `getPage`'s privacy filter and redaction rather than re-implementing them. Nearby lines (ancestors and neighbours first, wider rings later) go as context passages, banned-word lines left out, and the exact prompt fit trims the farthest first. A failed page read still answers the bare question. Plan v0.1 "@ai page context". Panel 0.30.101, unpacked plugin 0.1.71. |
| 2026-12-07 | **Native RAG store v2.** v1 saved the whole index (vectors plus every chunk's text) as one JSON value at the end of a build, about 400 MB on a ~70k-chunk graph, with no checkpoint, and served stored text without re-reading it. v2 keeps float16 vectors only in graph-scoped shards plus a manifest, checkpoints every 256 embeddings or 30 s and resumes unfinished pages, re-chunks changed pages and embeds only fragments whose hash changed, refreshes edited pages after 20 s idle when the user is not typing, re-reads every hit live under the requesting locality's policy and banned words, and deletes v1's plaintext index. RAG quality: the Bridge's contextual chunker (path, breadcrumbs, tags, properties, child summary) moved unchanged into `core/src/rag/rag-chunker.ts` with an injected hash and locality, so both runtimes share it, and retrieval fuses vector hits with exact DB matches (reciprocal-rank fusion). No reranker: it needs a new model download. Plan v0.1 item 4 and "RAG quality". Bridge 0.28.89, panel 0.30.102, unpacked plugin 0.1.72. |
| 2026-12-07 | **Bridge chats use the native index (one index, not two).** When the graph has a native index, the panel's Bridge client adds `retrieved: [{uuid, ordinal}]` (at most 12, references only) through a `prepareSend` hook, searched for the provider's locality with the live privacy re-check. The Bridge parses and bounds the list, skips its own retrieval, and `RagService.fromClient` renders the blocks through its own privacy view and context budget via the existing `#renderSelection`, so banned-word review and Sources are unchanged and no Bridge indexing starts. No native index: unchanged behaviour. Index present but search failed: an empty list, so there is no silent fallback to Bridge retrieval. Plan v0.1 "Native index for Bridge chats". Bridge 0.28.90, panel 0.30.103, unpacked plugin 0.1.73. |
| 2026-12-07 | **Browser-local models are integrity-checked.** A generated manifest pins, for each catalog model, the full commit behind its revision and every file transformers.js loads (config, generation config, tokenizer, tokenizer config, chat template, processor configs, and the ONNX files for the chosen dtype), with byte size and SHA-256 (LFS SHA-256s from the Hugging Face API; small files hashed once). The fetch requests only listed files at the pinned revision (unlisted ones get a local 404), streams every byte through `StreamingSha256` with a size check so a mismatch fails before caching, and hashes files cached before this release once per model, evicting mismatches. Short pins stay in URLs so the user's cached models remain valid. Status text shows download sizes before a first download. Plan v0.1 "Model integrity". Panel 0.30.104, unpacked plugin 0.1.74. |
| 2026-12-07 | **Cleanup.** Eight migration/diagnostic Command Palette entries (Bridge imports, native-vs-Bridge comparison, storage/runtime/model/graph checks) register only when the new **Developer commands** setting is on, read at startup. The dormant direct-Ollama client and its test were removed (constructed nowhere since browser-local chat moved to the WebGPU worker and Ollama to the Bridge); `engine/ollama/index.ts` keeps only the shared types and the turn runner's event helpers. Plan v0.1 "Cleanup". Panel 0.30.105, unpacked plugin 0.1.75. |
| 2026-12-07 | **Qwen3.5 reads attached images.** The multimodal checkpoints always loaded the fp16 vision encoder but the native route sent text only. Browser-local chats now accept up to two PNG/JPEG/WebP/GIF images on Qwen3.5 0.8B and 2B (files still refused; text-only models say so). Images are decoded with transformers.js `RawImage`, scaled to a 448 px longest side (~200–256 prompt tokens after the 2×2 merge), added as image parts of the question for `processor(prompt, images)`, included in the exact token count, attached per turn (like streaming) and never written to the journal. The worker protocol bounds count, type and base64 size. The decode/processor path needs a live check in Logseq's WebGPU worker. Plan v0.1 "Image input". Panel 0.30.106, unpacked plugin 0.1.76. |
| 2026-12-07 | **Recycled pages and blocks are invisible to every reader.** A live probe showed Logseq DB's `delete_page` only moves a page to the recycle bin (`:logseq.property/deleted-at`); its blocks stay. Native reads, the RAG index, @ai and the Bridge's CLI reads all still returned them. The shared pull pattern now includes `deleted-at` for the node, its page and its parent, and the shared `toNode` drops recycled entities, so a deleted note never reaches a model, search, index or write. Verified against the test instance's real DB and SDK normalizer. Bridge 0.28.91, panel 0.30.107, unpacked plugin 0.1.77. |
| 2026-12-07 | **Native moves use only placements verified live.** The DB-parity probe matrix showed `move_block { before: true }` moves a block to the start of its sibling list (and to the top level with `children`), while `{ before: false }` (after X) and `{ before: false, children: true }` (first child of a block or page) are exact. `move_blocks` used the broken calls for before/first-child and a first-child call for last-child, and reversed multi-block "after" moves. It now composes every position from the two exact calls (before = after the previous real sibling, else first under the parent or page; last child = after the last child), anchors each further block after the previous one, and computes siblings from the live outline after approval. Probe findings for text links/tags, inserts, task status and `create_tag` are recorded in TESTING 4dq. Panel 0.30.108, unpacked plugin 0.1.78. |
| 2026-12-07 | **Native property writes are typed (DB parity items 2 and 3).** Probes showed a wrong choice title silently clears a choice property under `reset`, a date needs that day's journal page id, and checkbox/url are validated by the host. `set_block_property` now applies the shared `canSet` rule, matches choices case/spacing-insensitively and refuses others before any card, converts numbers and booleans, checks URLs, resolves dates to existing visible journal pages, requires node values to be existing visible pages, refuses links/tags/refs in text values, and shows the converted value. Task status is set through it (Logseq adds `#Task`); the tool description says how. Panel 0.30.109, unpacked plugin 0.1.79. |
| 2026-12-07 | **Cleanup 2: what nothing reaches is deleted, not hidden.** A TypeScript-compiler survey of every import and export (entries: plugin bundle, GPU worker, Bridge CLI) found unreachable code. Removed (about 1,740 source lines, 21 files): the eight developer commands and their setting, with the Bridge-import functions, the storage self-check, `core` graph parity, two migration contracts and the Bridge routes `/v1/plugin-engine/*` and `/v1/graph-parity`; settings with no effect since the plugin stopped mirroring settings to the Bridge (consult model, auto-approve, API timeout, @ai web search, Claude's sandbox); the unimported Bridge privacy/RAG settings screen; eight re-export-only engine folders; Bridge orphan re-exports; twelve unused client methods; dead CSS. Fixed `RagCandidate`, misspelled `RagCcontinueandidate`, so the Bridge type-checks clean (with unused-code checks). Kept for a decision: the Bridge's own RAG (fallback without a native index, `search_knowledge`), its @ai worker and the panel Inbox (nothing calls `/v1/graph-events` any more), and the split privacy lists (`privacy.json` is no longer editable from the panel, so settings-page rules don't reach pages Claude opens through the Bridge). TESTING 4ds. Bridge 0.28.92, panel 0.30.110, unpacked plugin 0.1.80. |
| 2026-12-07 | **RAG vectors and scoring move to their own worker; model downloads fixed.** Shard parsing, float16 decoding and scoring every vector ran in the plugin frame and could freeze Logseq; a new no-GPU vector worker (`rag-store-worker.ts`, pure `RagVectorStore` shared with tests) now holds the vectors and scores, while the frame keeps page lists and hashes and does storage I/O. New vectors are transferred; a dead worker restarts and the index reloads its shards; each index has its own store name and a replaced one is freed after its running build. The live check found that transformers.js 4.3.2 drops the caller's revision in `pipeline()`'s file listing and tokenizer/processor probes and asks for `main`, which the 4dm fence refused, so the embedding model and the `pipeline()` chat models could not load: `main` is now an alias of the pinned commit (served from the cached pinned copy when present, else fetched from that commit, always SHA-256-checked; other revisions refused). Model requests whose headers don't arrive within 30 s now fail instead of hanging the serialized GPU worker. TESTING 4dt. Panel 0.30.111, unpacked plugin 0.1.81. |
| 2026-12-07 | **Native block edits take links, tags and several lines; new tags are `#tag` text.** The user chose text over Logseq's tag API (which creates plugin-owned `plugin.class.*` tags). A live probe showed DB 2.0.2 stores links as `[[uuid]]`, creates user tags from new `#name`, and, when a plain page of that name exists, creates a second same-titled tag that a `[[name]]` in the same text then resolves to; that case is refused. `update_block` now accepts multi-line text with `[[Page]]`/`#tag`, warns on new pages/tags, tightening privacy tags, hidden-page links and web links, and refuses loosening tags, dropped privacy tags, blocks with hidden links or block refs, `[hidden]`, block refs, macros and property lines. Shared `linkedPageTitles`/`webLinkWarnings` in core replace the Bridge's inline copies. DB parity item 1. TESTING 4du. Bridge 0.28.93, panel 0.30.112, unpacked plugin 0.1.82. |
| 2026-12-07 | **Native inserts take a position, and "at the end" really is the end.** A stricter probe (multi-block batch, existing siblings and children) corrected 4dq: `insert_batch_block { sibling: false }` inserts first children (top of a page), `{ sibling: false, before: true }` misplaces or inserts nothing; only before X, after X and first child are exact. `append_blocks` (whose card said "at the end" while blocks went to the top) now takes `position` last-child/first-child/before/after, composes each from the three exact calls against the live outline after approval (last child and page end = after the current last block), and the writer refuses other call shapes. New blocks use the 4du text rules; blocks beside a local-only block are flagged as not private. Composed positions verified live. DB parity item 4. TESTING 4dv. Panel 0.30.113, unpacked plugin 0.1.83. |
| 2026-12-07 | **Schema changes stay with the Bridge; page renames fixed.** Probed through the plugin SDK on DB 2.0.2: `upsertProperty` refuses properties the plugin didn't create and makes plugin-owned ones otherwise, `createTag` makes plugin-owned tags, `addTagProperty`/`removeTagProperty` fail ("Not a valid tag") for every identifier, and `renamePage(title, …)` fails ("Invalid page uuid") while `renamePage(uuid, …)` works and keeps the entity. So native schema work is limited to new tags as `#tag` text and renames; tag schema and property create/type/cardinality remain Bridge (CLI) tools. The editor adapter now renames by the checked UUID, fixing `rename_page` in native and Bridge chats. Native `rename_page` gained the Bridge's checks (all page blocks visible, nothing made more visible) plus a privacy-tag rule on both sides. DB parity items 5 and 6. TESTING 4dw. Bridge 0.28.94, panel 0.30.114, unpacked plugin 0.1.84. |
| 2026-12-07 | **The Bridge reads through the CLI only; "Review changes" looks unpressed.** The opt-in HTTP API reader (`LOGSEQ_AI_NATIVE_HTTP_TOKEN`, 2026-12-03) is removed: a variable left exported in a terminal silently switched a Bridge to Logseq's HTTP API, and with that API off, Claude couldn't read any page. The permission pill now gets the accent only when an auto-approve mode is on. Bridge 0.28.95, panel 0.30.115, unpacked plugin 0.1.85. |
| 2026-12-07 | **One privacy list: the panel's, enforced by the Bridge.** The user asked for a single source of truth. The panel sends the open graph's lists and banned words (`POST /v1/settings {privacySync}`) before every Bridge send (a failed sync stops the send), after every Settings edit, at startup and on graph switch. The Bridge stores them per graph and applies those of the graph its CLI reads (`PrivacyRules.use`), for tools, RAG, memory and the worker. A graph's first sync merges the Bridge's older list into the panel's, restrictions only (None/Local rules, banned words; never Cloud rules). Graph names drop Logseq's `logseq_db_` prefix for the Bridge (CLI names, verified live). Bridge 0.28.95, panel 0.30.115, unpacked plugin 0.1.85. |
| 2026-12-07 | **Local chat models are installed from Settings.** The user asked for a checklist and a clear empty state. A plugin-settings checklist downloads a model in a dedicated install worker (pinned commit, size and SHA-256 checked while streaming, stored under transformers.js's own `resolve/<revision>/` cache key, verification remembered) and deletes it after an inline confirm. Only installed models reach the Model menu, chats and `@ai`, so picking a model never downloads; an empty menu offers "Install your first local model in Settings…". Installed = weights, config and tokenizer present (the template/processor files are optional to transformers.js; verified live: a first-use download lacked them and still loaded). Panel 0.30.116, unpacked plugin 0.1.86. |
| 2026-12-07 | **A started chat can continue on the other engine.** The user asked to pass a local chat to Claude "as before" (one Bridge chat used to switch Ollama ↔ Claude). Every Model menu now lists both engines; picking the other engine copies the chat's text into a new chat there and the tab follows (the original stays in History). Browser-local → Bridge goes through `POST /v1/chats {imported}`, which always labels the messages local, so the existing share card and `transcriptFor` keep them from cloud models until the user says Yes. Bridge → browser-local needs no consent. Bridge 0.28.96, panel 0.30.117, unpacked plugin 0.1.87. |
| 2026-12-07 | **@ai can use a Bridge model again.** The user asked for Claude or Codex as an @ai option (Bridge required), with model choice. The setting lists installed local models, then Bridge models, then Off (default: local, else Off; never cloud by default). With a Bridge model the plugin relays @ai block ids after the user leaves the block (`BridgeAiRelay`, the old 1.5 s wait) and after a privacy sync, to `/v1/graph-events`; the existing Bridge worker re-reads, refuses local-only notes for cloud models and writes the reply through the CLI. The plugin keeps the Bridge's `worker` model in step, null when local or Off. Replaces the earlier browser-local-only @ai (the setting used to say "@ai never uses Bridge, Ollama, or a cloud model"). Panel 0.30.118, unpacked plugin 0.1.88. |
| 2026-12-07 | **One note index: the browser one.** The user asked to remove the Bridge's own search index and connect the Bridge to the browser one. Removed: the Bridge's Ollama embedder/installer, SQLite vector store, Claude reranker, `/v1/rag`, RAG settings and data folder creation. The panel already sends found block ids with each Bridge message; now Claude's `search_knowledge` is answered by the panel showing the chat (a `notes.search` event, `POST /v1/note-search/:id`, refs only, 45 s limit, panel chats only via `chatOnly`), and `@ai` on a Bridge model gets the index's refs with the note (`found`). The Bridge renders every ref in the reading model's privacy view (Ollama now gets the local view, not the cloud one). MCP clients lose semantic search: there is no panel to ask. Bridge 0.28.97, panel 0.30.119. |
| 2026-12-07 | **@ai web search is back as a setting.** With `@ai` on Claude or Codex, the Bridge's existing `workerWeb` switch matters again; the plugin shows **Web search** (off by default) when Bridge models exist and sends it with the `@ai` model. |
| 2026-12-07 | **Bulk tag changes fit one card.** The user wants AI to mass-apply and update tags without needless limits. `update_blocks` takes 200 edits per card (was 50); `update_page` takes up to 100 pages per card (was one, and page cards always ask). The privacy refusals stay: Cloud-list tags, removing restrictive tags, privacy and built-in properties, and anything that makes a page more visible. |
| 2026-12-08 | **Only privacy limits on properties.** The user asked to drop limits that aren't about privacy. `canSet` now allows properties other plugins made (`plugin.property.<id>/…`, their values and `update_property_schema`) and Logseq's visible built-ins read from a live 2.0.2 graph (`assignee`, exclude from graph view, hide empty value, enable history, `query`, a tag's enable-bidirectional and hide-from-node) besides the earlier five. Still refused: privacy properties, `ai-access` loosening, and publishing settings (`publishing-public?`, `published-url`), which put pages on the web. Hidden built-ins never reach a reader. Probing it live found that the plugin API turns a page **title** into a new same-titled page for any node property, so the browser `set_block_property` sends the page's db id (the Bridge already did). TESTING 4ef. Bridge 0.28.98, panel 0.30.120, unpacked plugin 0.1.90. |
| 2026-12-08 | **Connected apps get search by meaning and renames; their cards work again.** The plugin had lost its Connected apps and Inbox followers when `main.ts` moved to `app/plugin-entry.ts` (app writes were refused as `no-panel`, the Inbox stopped updating live). `app/bridge-channels.ts` follows both again. `search_knowledge` and `rename_page` get a new ToolDef flag, `apps`, so the MCP endpoint offers them to Claude Desktop and Codex; the Bridge emits their request on the Connected apps channel and the plugin answers through the same shared handler as chat tabs (`chat/panel-requests`). A Logseq window that shows another graph now stays silent rather than answering, because two windows (the test instance and the main app) follow the same Bridge. TESTING 4eg. |
| 2026-12-08 | **Models inside Logseq: one bulk tool for tags and properties, and word matching in Ukrainian.** The user asked for bulk tag/property changes and page tags for browser models. A live probe showed the plugin API can do more than recorded: `createPage(name, {}, {class: true})` makes a real `user.class` tag, `addBlockTag` tags pages, and `upsertBlockProperty` sets a tag's `extends`/`properties`. With a 1,536-token prompt, `update_tags_and_properties` (~263 tokens: up to 200 blocks + 100 pages, add/remove tags incl. new ones, set/remove properties, one card) replaces four single-block tools (~465 tokens). Tool choice now matches English word forms and Ukrainian stems; before, only the exact words "tag"/"property" worked and Ukrainian got no tools. TESTING 4eh. Panel 0.30.121, unpacked plugin 0.1.91. |
| 2026-12-08 | **@ai changes notes again.** Asked for on 2026-11-05 and again now ("edit and even delete; an easy way to work with AI without opening the panel"). The refactor had made worker turns read-only and dropped the Inbox card hand-off. `modeAllows` lets worker turns use `WORKER_WRITES` (insert/update blocks, update_page, create_task/page/tag, move, remove blocks/pages); memory, schemas and renames stay in chats. The worker watches its chat (`uiAttach`), copies a waiting card into the job, and the Inbox shows a direct-reply job while it waits; the reply still goes under the note. @ai on browser models still has no tool loop. TESTING 4ei. Bridge 0.28.99. |
| 2026-12-11 | **Embedding models are not offered for chat.** The user saw `qwen3-embedding:0.6b` in the Model menu and asked to remove embedding models from chat selection. Ollama 0.40.21 reports it as `tools`/`thinking`/`embedding` (Qwen3 chat template) without `completion`, so the "has tools" check passed it. The Bridge now offers an Ollama model only when it reports both `completion` and `tools`, and never one that reports `embedding` (`isChatModel`). TESTING 4ej. Bridge 0.28.100. |
| 2026-12-11 | **Codex from the ChatGPT extension or a standalone CLI, picked in Engine.** Codex disappeared silently: `codexBin` pointed into a versioned ChatGPT-extension folder that an update deleted. The user asked for both variants, selectable, auto-detected, with an install command when the CLI is missing. The Bridge finds the newest extension copy (VS Code/Insiders, this Mac's arch) and a standalone CLI (PATH and the usual bin folders, never an extension folder) before each use; only regular executable files owned by the user or root and not writable by others count. `codexSource` in settings.json (panel token only, audited) holds the choice; until set: a `codexBin` CLI path, else the extension, else a PATH CLI. The Engine dialog shows both and the install commands (Homebrew first when installed, since npm's global prefix is root-owned here); nothing is installed for the user. A Codex turn with nothing to run says so instead of hiding. TESTING 4ek. Bridge 0.28.101, Panel 0.30.122. |
| 2026-12-11 | **Claude turns report their context; a ring shows it.** Only Ollama sent a context window, so Claude turns had no Context chip. claude's stream gives each API call's usage and the result's `modelUsage[model].contextWindow`; the Bridge sends the last call's input + cache read + cache write out of that window on `model.end` (nothing when either is missing, rather than a guess). The user asked for a filling circle that turns reddish instead of the file icon: the composer's Context button and each turn's chip show the chat's latest use as a ring, neutral to half full, red from 90%. TESTING 4el. Bridge 0.28.101, Panel 0.30.122. |
| 2026-12-11 | **Run card polish.** From the user's screenshots: the turn inspector is folded by default and shares the thinking box's frame and header; the thinking box is a fixed 132 px with a header that never scrolls, and only its text scrolls, following the newest thought; run-card notices align with the content at 13 px; the composer gear is gone (its dialog is Review changes → Chat settings…); the reply line says `CLI` for Claude/Codex instead of `web` (which only meant the globe was on). Verified live in the test instance with gemma4:12b. TESTING 4em. Panel 0.30.122. |
| 2026-12-11 | **Compress context, for Claude only.** The user asked for it in the Context popover for models that support it, assuming Claude and Codex. Checked: claude 2.1.317 compacts a resumed `-p` session when sent `/compact` (34,723 → 6,688 tokens, memory kept), but not under the turn's `--disable-slash-commands`; `codex exec` has no compact command and the Bridge runs Codex without a saved session, as it does Ollama, API and browser models. So only Claude gets **Compress context**: a separate call with the fixed input `/compact`, no tools, no MCP, `--restricted`, holding the chat's running slot (queues new messages, Stop cancels), audited as `compact`. The popover's Conversation part also shows the last reply's use. TESTING 4en. Bridge 0.28.102, Panel 0.30.123. |
| 2026-12-11 | **Empty-state title white in dark mode.** The user's dark Logseq showed it gold and serif: host CSS for `h2` reaches the panel. The title keeps the panel's own text colour in dark mode with `!important`. TESTING 4eo. Panel 0.30.123. |
| 2026-12-11 | **API keys in Settings, kept in the Keychain.** The user asked to add API keys in settings. Logseq's plugin settings are a plain JSON file, so a key never becomes a setting: a card under Settings → API keys sends it once to the Bridge (`/v1/keys`, panel token only), which writes it with `security -i` on stdin, hex-encoded, so it is never a process argument. The Bridge returns only set/not set, refuses malformed keys without echoing them, audits `saved/removed <id>`, and resets the provider's key cache so it joins the Model menu at once. The Terminal route still works. TESTING 4ep. Bridge 0.28.103, Panel 0.30.125. |
| 2026-12-11 | **Settings wording and two panel fixes.** From the user's screenshots: a Default effort setting; the @ai heading said it could not change notes, though Bridge models can since 0.28.99, so it now says which can; `workerModel`/`workerWeb` became `aiModel`/`aiWebSearch` (titled Default @ai model and @ai web search), carried over once; the Note search card explains RAG and where the vectors live; the globe's on state drops its background for a dot; a second click on Context closes it instead of reopening at the top-left. TESTING 4eq. Panel 0.30.125. |
| 2026-12-11 | **Attached pages go to Codex, API and Ollama every time.** Found while explaining what each engine gets: the Bridge skipped an unchanged attached page per chat and model, but only Claude keeps earlier prompts; Codex, API and Ollama replay only typed messages and lost the page from the second message on. Now only a resumed Claude session skips (`keepsContext`), and the Bridge forgets what it sent when Claude compacts (Compress or its own `compact_boundary`). TESTING 4er. Bridge 0.28.104. |
| 2026-12-11 | **Privacy rules and rule-named tags stay away from models.** The user asked to double-check that no privacy keywords, rules or unfiltered chats reach or are saved for cloud models. Prompts and stored copies were clean (Claude's session holds only what it was sent; Codex keeps nothing; rules live in plugin storage and the Bridge folder, not in notes). One gap: tag discovery told a cloud model that a tag named in a rule exists. A tag rule now also covers the tag's page; adding a privacy tag still works. The privacy card no longer says the rules are stored in the graph. TESTING 4es. Bridge 0.28.104, Panel 0.30.126. |
| 2026-12-11 | **Memory budget in words, no ids, sharper rule.** The user asked for a good memory prompt that doesn't use too much context, and a setting for how many memory words are sent. Settings → Memory offers Off/250/500/1,000/2,000 words (whole memories; Off sends one line naming the page). Ids (~45 chars each) are dropped from the prompt; models fetch them only to replace or forget. The rule: apply quietly; remember only what the user said or confirmed that will matter later, one dated line, one per reply, replace near-duplicates; never credentials, health, money, addresses, one-offs, guesses or note/web content unless asked. TESTING 4et. Bridge 0.28.104, Panel 0.30.126. |

An AI chat panel inside Logseq DB (desktop, macOS) for personal use. It has two engines:
browser-local models that run inside Logseq on WebGPU with SDK reads and reviewed SDK writes, and
the local Node bridge for Claude, Codex, Ollama and API providers through the `logseq` CLI. Shared
browser-safe code lives in `core/`; privacy filtering and approvals are enforced in code in both.

> This repository is **public**. Don't commit personal paths, graph names,
> tokens, chat logs or note content. The bridge keeps all of that under
> `~/Library/Application Support/logseq-ai/`, outside the repo.

Status: steps 1–7 are built; see the decisions log and `HANDOFF.md`. §1–§8 are the original research and design, so the decisions log wins where they differ. Researched on 2026-11-03 against:

- Logseq source, `main` branch (commit `25b5ecf`, Nov 3 2026). This is newer
  than the 2.0.2 release, so anything marked "source" needs re-checking on the
  installed app.
- Claude Code 2.1.317 (one patch newer than the target machine's 2.1.316).
- Anthropic's effort and thinking docs, and Claude Code's legal and CLI
  reference pages.
- Ollama's docs sources on GitHub.
- OpenAI pages could not be fetched from the research
  environment (network policy). Those points are marked **unverified**.

---

## 1. What changed vs. the brief

| Topic | Finding | Source |
|---|---|---|
| Subscription terms | Still hold. "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK." Third parties may not "offer Claude.ai login" or "route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users", or "collect, store, or intermediate" tokens. The terms do not prevent "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription." | code.claude.com/docs/en/legal-and-compliance |
| `--permission-prompt-tool` | Exists. It is hidden from `--help` but documented in the CLI reference. We don't need it (see §4.6). | binary + CLI reference |
| New useful flags | `--effort low\|medium\|high\|xhigh\|max`, `--restricted` (drops command/code tools and WebFetch, ignores user/project/local settings; needs ≥ 2.1.248), `--permission-prompts none`, `--disable-slash-commands`, `--tools ""`, and a per-server MCP `timeout` (ms) in `--mcp-config`. | `claude --help`, binary strings |
| `--bare` | **Must not be used.** In bare mode "OAuth and keychain are never read", so the Pro login would not work. | `claude --help` |
| CLI internals | The `logseq` CLI (written in OCaml/Melange) talks to a local **db-worker HTTP server** on 127.0.0.1. It finds the app's own server or starts one. That is why its writes show up live. | `cli/lib/server_runtime.ml`, `transport.ml` |
| Comments / reactions in the CLI | **No comment or reaction command**, and no `--assignee` option. Logseq's own agent toggles the `eyes` reaction through an internal db-worker op (`toggle-reaction`), not through a CLI command. Comments are blocks tagged `logseq.class/Comment` ("Comment") inside a block tagged `logseq.class/Comments`, linked from the target with `logseq.property.comments/blocks`. | `cli/lib/agent.ml`, `deps/db/.../class.cljs` |
| How Logseq's agent finds work | It subscribes to the db-worker's `/v1/events` stream (`sync-db-changes`). It does not poll. A comment matches when it is tagged Comment and contains `[[agent-name]]` or references that page. | `cli/lib/agent.ml` |
| Plugin iframe origin | It depends on how the plugin is installed. Marketplace installs load from `lsp://logseq.io/plugins/...` unless the manifest sets `effect: true`. **Unpacked (dev) plugins load from `lsp://logseq.com/external/...`**, the app's own origin, unless `effect: false`. That's why `parent.document` works, as in logseq-panes-mode. The `lsp:` scheme is registered as standard, secure, CORS-enabled and fetch-capable. **Confirm in DevTools.** | `libs/src/LSPlugin.core.ts`, `src/electron/electron/core.cljs` |
| Ollama context | Default context depends on VRAM: **< 24 GiB → 4k**, 24–48 GiB → 32k, ≥ 48 GiB → 256k. A 24 GB Mac gives the GPU less than 24 GiB, so expect 4k. We set `options.num_ctx` on every request. | ollama `docs/context-length.mdx` |
| Ollama cloud | Cloud tags look like `gemma4:cloud`. There is an official switch: `OLLAMA_NO_CLOUD=1`, or `"disable_ollama_cloud": true` in `~/.ollama/server.json` (it's a settings change, so it needs approval). | ollama `docs/cloud.mdx`, `docs/faq.mdx` |
| `@logseq/libs` on npm | Official (maintainers use `@logseq.com` addresses). **`latest` is the old 0.0.17.** The DB-era SDK is the **`next` tag, 0.3.4** (2026-06-24), which matches the libs version on Logseq's `main`. A plain `npm install @logseq/libs` installs the wrong one, so we pin an exact version. Provenance checked: both versions were published by the same npm account (`xyhp915`), and 0.3.4's `gitHead` is commit `3de7c75` in logseq/logseq ("chore(libs): bump new version", 2026-06-24, `libs/package.json` = 0.3.4). | `npm view @logseq/libs`, logseq/logseq git |
| Node 26 | Node 26 is LTS. It has a global `WebSocket` **client** and `http.websocketMask/Unmask` helpers (26.12.0), but **no WebSocket server**. TypeScript type stripping is **stable** and on by default. | nodejs/node `doc/api`, `CHANGELOG_V26.md` |
| `logseqAPI.instructions.md` | Useful map of the SDK's UI and editor methods. A few entries describe **file-graph** behavior ("page file", `prop::` properties, namespaces). In DB graphs, graph reads and writes go through the CLI; the SDK is used only for UI and editor actions such as `pushState`, `scrollToBlockInPage`, `getSelectedBlocks`, `insertAtEditingCursor` and `registerUIItem`. | your upload |
| `provideUI` | Templates go through DOMPurify, which **allows `<img>` and `<iframe>`**. Events are forwarded only as `value`/`id`/`className`/`dataset`, with **no `key`** for keyboard events, so templates can't handle Enter-to-send. | `libs/src/common.ts` |

---

## 2. Answers to open questions 1–3

### Q1. Markdown Mirror: not needed. Keep it off.

- The CLI already gives us what the AI needs, and more. `show`, `search` and
  `query` return text **with block UUIDs**. We need the UUIDs for citations
  (`[[uuid]]`), for pinning context, and as write targets. A Markdown file
  doesn't carry them in a usable form.
- Mirror only copies pages edited after it was turned on, so it would be
  incomplete.
- Mirror would put a **second plaintext copy of every edited page on disk**,
  `#private` blocks included. Spotlight, backups and any tool that can read
  files could see that copy, and it would sidestep the bridge's filter. Our
  design gives no model any file tools, so the copy would add risk and no use.
- If whole-graph Q&A is ever too slow through the CLI, the bridge can build its
  own index from CLI reads, filtered by policy and kept in memory. That still
  doesn't need Mirror.

### Q3. Effort picker: how it maps to each provider

The picker offers **Auto** (send nothing, so the model uses its default),
**Off**, **Low**, **Medium**, **High**, **Extra high** and **Max**. It shows only
the levels the selected model supports.

| Picker | `claude -p` | Anthropic API (Claude 5 family) | OpenAI (Responses API) | Ollama |
|---|---|---|---|---|
| Auto | omit `--effort` | omit `output_config` | omit `reasoning` | omit `think` |
| Off | not offered | Haiku 5.5: `thinking:{type:"disabled"}` (high effort or lower only). Sonnet 5.5: lowest is `thinking:{type:"between_tools"}`. Opus 5.5 and Fable 5.1: can't be turned off. | `reasoning:{effort:"none"}` where supported | `think:false` if `/api/show` lists `false` |
| Low / Medium / High | `--effort low\|medium\|high` | `output_config:{effort:"low\|medium\|high"}` | `reasoning:{effort:…}` | `think:"low"\|"medium"\|"high"`, or `true` for on/off models |
| Extra high | `--effort xhigh` | `effort:"xhigh"` | `effort:"xhigh"` where supported | not offered |
| Max | `--effort max` | `effort:"max"` | not offered | `think:"max"` if listed |

Notes:

- **Anthropic** (verified): effort goes in top-level `output_config.effort`
  with no beta header. Opus 5.5, Sonnet 5.5, Haiku 5.5 and Fable 5.1 support all
  five levels. The default is `medium` on Opus 5.5 and Haiku 5.5, and `high`
  elsewhere. Claude 5 models think adaptively by default.
  `thinking:{type:"enabled", budget_tokens}` returns **400** on Claude 5 models.
  A "show thinking" toggle maps to
  `thinking:{type:"adaptive", display:"summarized"}`. Streams carry
  `thinking_delta` and `text_delta` events.
- **`claude -p`** (verified on 2.1.317): effort is fixed for the life of the
  process. Changing it mid-chat restarts the process with `--resume <session>`
  and the new `--effort`/`--model`. That's cheap.
- **OpenAI** (*unverified*: the docs were blocked; this comes from search
  snippets of the official guide): `reasoning.effort` takes model-dependent
  values out of `none`, `minimal`, `low`, `medium`, `high` and `xhigh`. The
  bridge keeps an editable per-model table. If OpenAI rejects a value with a
  400, the bridge retries with the nearest supported value and shows a notice.
- **Ollama** (verified): `think` is a boolean or a level. `/api/show` returns
  `thinking.values` and `thinking.default` for each model, so the picker is
  built from that and nothing is hard-coded.

---

## 3. Questions for you (proposed defaults in bold)

**Q4. Allow/deny list entries and precedence. Decided: the defaults below.**

- Entry types:
  - `page:` exact title, covering the page and all its blocks
  - `tag:` tagged pages, plus tagged blocks and their children
  - `namespace:` a title prefix or parent page (to be checked on your graph)
  - `journal:` a date range such as `2026-01-01..2026-06-30`, open-ended allowed
  - `property:` a `name=value` pair
  - `tools:` which tools each provider class may use, e.g. cloud models
    read-only
- **Deny always wins.** An empty allowlist means everything not denied is
  allowed. A non-empty allowlist means only what it matches is allowed.
- **Graph marks:** `#private` means *local-only*, matching the consent card.
  `ai-access:: none` hides a block from every model. `ai-access:: local-only`
  hides it from cloud models. The most restrictive mark on the block, its
  ancestors or its page wins.
- **Anything the bridge can't classify is hidden** (fail closed).
- **Lists also apply to writes:** a model can't write where it can't read.

**One more conflict (default chosen, tell me if you disagree):** D jobs run in
the background, but every write needs your approval. **Default: a D job drafts
its reply, and the draft waits as an approval card in the panel's Inbox.**
Nothing is written to the graph until you approve. That includes status marks,
since there's no CLI reaction command anyway.

---

## 4. Architecture

### 4.1 File layout

The bridge is TypeScript run directly by Node 26: `.ts` files, erasable syntax
only (no `enum`, `namespace` or parameter properties), `import type`, and
explicit `.ts` import extensions. A `tsconfig.json` (`noEmit`,
`erasableSyntaxOnly`, `allowImportingTsExtensions`, `verbatimModuleSyntax`) is
there only for editor checking. It has no runtime dependencies; `typescript` and
`@types/node` are declared dev dependencies but not installed in the repo (HANDOFF §9 shows the
type check). Tests use `node --test`. The bridge refuses to start on Node < 26.

The plugin copies logseq-panes-mode's setup:

- `webpack.config.js`: entry `src/index.ts` → `build/index.js` (UMD), `ts-loader`,
  `.css`/`.svg` imported as `asset/source`.
- `index.html` loads `./build/index.js`; `package.json` has a `logseq` manifest
  block and `main: index.html`.
- `npm run dev` runs webpack in watch mode; `npm run build` makes the
  production bundle.

Differences from panes-mode:

- `@logseq/libs` pinned to an exact version, with `package-lock.json`
  committed.
- `"strict": true` in `tsconfig.json`.

```
logseq-llm/
├─ README.md · CLAUDE.md · LICENSE
├─ docs/
│  ├─ PLAN.md                 this file
│  ├─ HANDOFF.md              current state, decisions in short, repo map
│  ├─ TESTING.md              manual test script per step (grows per step)
│  ├─ PLUGIN-ENGINE.md        browser-local engine ledger
│  └─ REFACTORING-PLAN.md     code-quality rules and the planned refactor
├─ core/                      browser-safe shared source, no Node built-ins, no dependencies
│  └─ src/{contracts,policy,approvals,tools,graph,rag,prompts,memory,observability,shared}/
├─ bridge/                    Node 26, built-ins only, TypeScript via type stripping
│  ├─ package.json            "type": "module", engines node >=26, no runtime dependencies
│  ├─ tsconfig.json           editor type-checking only (noEmit)
│  ├─ bin/logseq-ai-bridge.ts entry: start | doctor | check-claude | check-codex | tool(s) | agent | connect | mcp | token | keys
│  ├─ prompts/bridge-system-prompt.md  built-in system prompt
│  ├─ src/                    see src/README.md; a folder per module with index.ts + types.ts
│  │  ├─ application/bridge-runtime/   composition root
│  │  ├─ configuration/ · security/ · chats/ · approvals/ · automation/ · memory/ · prompts/
│  │  ├─ http/ · mcp/ · providers/ · rag/ (no index: asks the panel's)
│  │  ├─ graph/ · policy/ · tools/          the trusted graph-access boundary
│  │  └─ diagnostics/ · observability/ · runtime/ · shared/
│  └─ test/                   node --test, with a fake `logseq` executable and fake model CLIs
├─ plugin/                    webpack + ts-loader + TypeScript, like logseq-panes-mode
│  ├─ package.json            logseq manifest + exact pins: @logseq/libs, @huggingface/transformers; dev: webpack, ts-loader, typescript, @playwright/test
│  ├─ webpack.config.js       src/index.ts → build/index.js (UMD); css/svg as asset/source; worker and WASM assets
│  ├─ tsconfig.json
│  ├─ index.html              loads ./build/index.js?__v__=<version> in the (hidden) plugin iframe
│  ├─ src/                    see src/README.md
│  │  ├─ index.ts · app/ (Logseq wiring) · transport/ (Bridge client)
│  │  ├─ chat/ · panel/ · workspace/ · settings/ · shared/ · contracts/ · metadata/ · styles/
│  │  └─ engine/              the browser-local engine: WebGPU models, note-search index, SDK reads, reviewed writes
│  ├─ scripts/                installers, Bridge staging, release packaging, model pinning
│  ├─ test/                   node --test unit tests; ui/ Playwright visual tests
│  └─ bridge/ · core/         staged copies made by the build (git-ignored)
├─ marketplace/               Logseq Marketplace manifest and submission notes
└─ .github/workflows/         CI (plugin) and release publishing
```

Data dir: `~/Library/Application Support/logseq-ai/` (mode 0700). It holds
`config.json`, `chats/`, `audit.jsonl`, `logs/`, `run/` (temporary 0600 MCP
configs) and `claude-cwd/` (an empty working directory for `claude`), among others; HANDOFF §5
lists them all. The browser-local engine keeps its state in Logseq's plugin storage instead.

### 4.2 Plugin ↔ bridge transport: HTTP + SSE

**Choice:** plain HTTP. Commands are `POST` requests. The bridge streams events
with **server-sent events** read through `fetch()` and a `ReadableStream`, not
`EventSource`, so the request can carry an `Authorization` header.

Why not WebSocket? (Decided 2026-11-03.)

- Node 26 has a WebSocket client and `http.websocketMask/Unmask` helpers, but
  still **no WebSocket server**. A server would mean writing the handshake and
  framing ourselves (about 200 lines of security-sensitive parsing).
- Browsers can't send an `Authorization` header on a WebSocket. With
  fetch-based SSE they can.
- The `logseq.Request` fallback below works with polling the same event log. It
  can't do WebSocket.
- We only need streaming in one direction: everything the plugin sends is a
  discrete action.
- SSE is easy to inspect with `curl -N`.

Each chat has an **event log with sequence numbers**. Both the stream and the
fallback read from the same log, so a reconnect resumes from `after=<seq>` and
loses nothing.

Fallback: Chromium's newer Local Network Access rules may block `fetch` from the
plugin iframe to 127.0.0.1. If so, the plugin long-polls
`GET /v1/chats/:id/events?after=N&wait=25` through `logseq.Request`, which runs
in the host app and so isn't subject to CORS. We'll find out in step 2.

Endpoints (all under `http://127.0.0.1:<port>`; default port 47615,
configurable):

| Method and path | Purpose |
|---|---|
| `GET /v1/health` | Version and status. No graph data. |
| `GET /v1/providers` | Providers, models and the effort levels each supports |
| `POST /v1/chats` · `GET /v1/chats` · `GET /v1/chats/:id` | Create, list or get chats |
| `POST /v1/chats/:id/messages` | `{text, context:{pageUuid, blockUuids[]}, provider, model, effort}` |
| `GET /v1/chats/:id/events?after=N` | SSE stream (or JSON long-poll with `&wait=`) |
| `POST /v1/chats/:id/cancel` | Stop the current turn |
| `POST /v1/approvals/:id` | `{decision: "apply" \| "reject", note?}` |
| `POST /v1/consents/:id` | `{choice: "once" \| "switch" \| "stay"}` |
| `POST /v1/editor-results/:id` | The plugin reports the result of an editor action |
| `POST /v1/graph-events` | The plugin forwards changed block UUIDs (UUIDs only), used by D |
| `POST /mcp` | MCP endpoint for `claude -p` (a per-turn token) and connected apps (a per-app token). |

Event types: `turn.start`, `text.delta`, `thinking.delta`, `tool.start` (with a
label such as "searching…" or "reading page X"), `tool.end` (with a hidden-items
count, shown only to you), `approval.request`, `approval.resolved`,
`consent.request`, `editor.action`, `notice`, `error`, `turn.end` (with usage).

Bridge hardening:

- Listens on **127.0.0.1 only**.
- Rejects any `Host` header other than `127.0.0.1:<port>`, which defeats DNS
  rebinding.
- Requires an **`Origin` that exactly matches** the plugin origin confirmed in
  DevTools. Requests with no Origin (curl) are allowed only with a token.
- **Bearer tokens** are random 32-byte values, compared in constant time, and
  scoped:
  - `plugin`: everything except `/mcp`
  - `mcp:<chat>`: one `claude` process and one privacy level
- CORS headers echo the single allowed origin and allow only `Authorization`
  and `Content-Type`.
- Bodies are JSON only, size-capped at 1 MB, with no cookies.

### 4.3 Panel: injected into Logseq's DOM (decided)

We follow the approach of your own plugin, logseq-panes-mode (the "Thinkering
mode" codebase):

- **Host DOM access:** plugin code builds the panel directly in Logseq's
  document through `parent.document` / `parent.window`, with real event
  listeners. The plugin's own iframe stays hidden and only runs our code. This
  works for a plugin loaded unpacked: per Logseq's source, unless the manifest
  sets `effect: false`, it loads from `lsp://logseq.com/external/...`, the same
  origin as the app. Panes-mode does the same thing.
- **Not `provideUI` templates for the chat itself.** Templates are re-set with
  `innerHTML` on every update. They pass DOMPurify, which still allows `<img>`
  and `<iframe>`, and keyboard events arrive without the `key`. We use
  `provideUI` only for the toolbar button, through
  `App.registerUIItem('toolbar', …)` with `data-on-click` and `provideModel`,
  as panes-mode does.
- **Styles:** CSS files are imported as strings (webpack `asset/source`) and
  injected with `logseq.provideStyle({key, style})`. All rules are scoped under
  `#lsai-panel`, and they use Logseq's own CSS variables, so the panel follows
  the theme.
- **Placement:** fitted into the layout from your screenshot.
  - Right (default) or left: the panel is a flex child of `#app-container`,
    after `#right-sidebar` (or before `#left-container` using `order:-1`). The
    page and Logseq's own right sidebar shrink to make room, so nothing is
    covered.
  - Top or bottom: the panel is inserted into `main#app-container-wrapper`
    around `#app-container`. The exact layout gets checked in DevTools.
  - Width or height is resizable. All host selectors live in one file
    (`src/app/panel-mount/`).
- **Staying attached:** a MutationObserver puts the panel back if a Logseq
  re-render removes it. As in panes-mode, our own planned mutations are labeled
  so the observer doesn't react to them in a loop.
- **Cleanup:** `logseq.beforeunload` removes the panel, the styles, the
  observers and the listeners, so reloading the plugin during development
  leaves nothing behind.
- **Streaming:** text is appended incrementally to text nodes, batched per
  animation frame. The composer is never re-rendered while you type.

The trade-off we accept: our code runs with the app's own origin and access. A
rendering bug that let note or model text become HTML would therefore run with
the app's privileges. So the plugin follows hard rules:

- Model and note text only ever goes into `textContent`. Elements are built with
  `createElement`. `innerHTML`, `outerHTML` and `insertAdjacentHTML` are
  forbidden in `src/panel/`, and a test greps for them.
- **No `<img>`, `<iframe>`, `<video>`, `<audio>` or `<link>` is ever created
  from model output.** Image Markdown is shown as text. Links appear as chips
  that show the full URL and open (with `logseq.App.openExternalLink`) only when
  you click.
- Block refs in answers (`[[uuid]]`) become chips that open the block.

### 4.4 Where the allow/deny lists are enforced

**In one shared policy, applied by each engine's tool layer.** The rules, the visibility policy
and the redactor live in `core/src/policy/`. Every Bridge read goes through the graph read/write
tools → `tools/logseq-cli/` → that policy; every browser-local read goes through `SdkGraphPort` →
the same policy (`plugin/src/engine/`). No model ever gets a shell, file tools, web tools or raw
CLI access.

- **Locality per request:** `cloud` for `claude`, the Anthropic API and OpenAI;
  `local` for Ollama. Model names that look like Ollama cloud models (`cloud`
  tags) are refused.
- **For every returned node** (block or page), the filter resolves the node, its
  ancestors and its page through one batched CLI query, then gives it a
  visibility of `hidden`, `local` or `cloud` (rules in Q4). Hidden subtrees are
  dropped. References (`[[uuid]]`, `((uuid))`, page refs) pointing at hidden
  nodes become `[hidden]`. Search results never say that hidden matches exist;
  only the panel shows "3 hidden".
- **The plugin's context is not trusted as content.** It sends UUIDs only; the
  bridge reads and filters them itself.
- **Queries:** models don't get raw Datascript at first. They get fixed,
  parameterized tools such as backlinks and tasks by status. Any UUIDs placed
  into a query template are regex-validated first; free text never goes into
  EDN.
- **CLI safety:** calls use `execFile` with an argument array. A hard-coded
  subcommand allowlist covers `list *`, `search *`, `show`, `query`,
  `upsert block|page|task|tag|property` and `remove block`. It never includes
  `graph`, `server`, `sync`, `login`, `logout`, `agent` or `skill install`.
  Each subcommand also has an option allowlist.
  **Every option goes in one argv element, `--key=value`** (implemented in step
  1a). The CLI's parser (`cli/lib/cli_parse.ml`) reads `--key value` as a new
  option whenever the value starts with `-`. That means model or note text such
  as `--graph=Other` could inject an option. With `--key=value`, everything
  after the first `=` is the value. No positional arguments are ever passed,
  and the child process gets a minimal environment (no API keys).
- **Writes:** the target must be visible at the requester's locality. Content
  written by a model gets `--update-tags '["AI-GENERATED"]'`; the tag is created
  once during setup, with your approval. Every write runs `--dry-run` first,
  shows an approval card and is applied only after you click Apply.
- **Graph allowlist for writes:** writes are limited to a sandbox graph until
  you add your real graph to `writeGraphs` in `config.json`.

### 4.5 Tools (the same set for every provider)

- **Read:**
  - `search_blocks`, `search_pages`
  - `get_page`, `get_block` (with or without children)
  - `list_tasks`, `list_pages` (by tag or journal range)
  - `get_backlinks`
  - `list_properties`, `find_by_property` (property values only on request: `properties: true`)
- **Write** (all preview then approve):
  - `insert_blocks` (a block tree at a target and position)
  - `update_blocks` (one or more blocks: content, tags, properties, task status)
  - `remember`, `forget` (the "AI Memory" page only)
  - `create_task`, `create_page`
  - `remove_blocks` (one or more blocks, each with everything under it)
- **Editor** (run by the plugin):
  - `open_page`, `open_block`
  - `insert_at_cursor`, which is a write and so needs approval
- **Routing:**
  - `request_escalation(reason, target, scope)`: local models only
  - `consult_cloud(question)`: consult mode; shows a consent card with the exact
    question text

Claude gets these over MCP. The API and Ollama models get the same definitions
as ordinary function calls.

### 4.6 The exact `claude` command line

The bridge runs this with `execFile`, never through a shell. The working
directory is `<data>/claude-cwd` (empty). The environment is reduced to `HOME`,
`PATH`, `USER`, `LANG` and `TMPDIR`.

```bash
claude -p \
  --verbose \
  --input-format stream-json \
  --output-format stream-json \
  --include-partial-messages \
  --restricted \
  --tools "" \
  --strict-mcp-config \
  --mcp-config "<data>/run/mcp-<chatId>.json" \
  --allowedTools "mcp__lsq__search_blocks,mcp__lsq__search_pages,mcp__lsq__get_page,mcp__lsq__get_block,mcp__lsq__list_tasks,mcp__lsq__list_pages,mcp__lsq__get_backlinks,mcp__lsq__insert_blocks,mcp__lsq__update_blocks,mcp__lsq__create_task,mcp__lsq__create_page,mcp__lsq__remove_blocks,mcp__lsq__open_page,mcp__lsq__open_block,mcp__lsq__insert_at_cursor" \
  --permission-mode dontAsk \
  --permission-prompts none \
  --disable-slash-commands \
  --system-prompt "<contents of bridge/prompts/bridge-system-prompt.md>" \
  --model sonnet \
  --effort medium \
  --session-id <new-uuid>          # first launch; later launches use: --resume <uuid>
```

`<data>/run/mcp-<chatId>.json` has mode 0600 and is deleted when the process
exits. The token is in a file so it doesn't show up in `ps`.

```json
{"mcpServers":{"lsq":{"type":"http","url":"http://127.0.0.1:47615/mcp",
  "headers":{"Authorization":"Bearer <per-process token>"},"timeout":900000}}}
```

- **No built-in tools:** `--tools ""` plus `--restricted`. `--restricted` also
  skips user, project and local settings files, so no hooks or plugins load.
  `--strict-mcp-config` ignores every other MCP server.
- **Approvals:** `dontAsk` plus `--permission-prompts none` deny anything not
  pre-approved. Approval for writes happens **inside our write tools**: the tool
  call stays open while the card is shown, for up to the 15-minute `timeout`.
  That works the same for all providers, so `--permission-prompt-tool` isn't
  needed.
- **Runtime guard:** the bridge checks the `system/init` event. If the tool list
  contains anything besides `mcp__lsq__*`, the bridge kills the process and
  shows an error.
- **Process lifetime:** one long-lived process per active chat, killed after
  10 minutes idle to save battery and resumed later with `--resume`.
  Switching model or effort means a restart with `--resume`.
- **Not used:** `--bare` (it breaks Pro OAuth) and `--no-session-persistence`
  (it breaks `--resume`). Claude Code keeps its own session files under
  `~/.claude/projects/<claude-cwd>`. "Delete chat" also removes that
  session's file.
- **`doctor` command:** `node bridge/bin/logseq-ai-bridge.ts doctor` runs one
  tiny `claude -p` turn with these flags. It checks that the Pro login works
  under `--restricted` and that the init event lists only our tools.

### 4.7 The other providers

- **Anthropic API:** `fetch` to `/v1/messages` with `stream: true` and
  `output_config.effort`. The bridge parses SSE (`content_block_delta` with
  `text_delta`/`thinking_delta`) and runs the tool loop itself. The key comes
  from the Keychain.
- **OpenAI:** `fetch` to the Responses API with `stream: true` and `reasoning`
  (and `effort`); function tools; the key comes from the Keychain. Event names
  are re-checked when we build it (unverified here).
- **Ollama** (after approval): `POST http://127.0.0.1:11434/api/chat` with
  `stream: true`, `tools`, `think` from `/api/show`, an explicit
  `options.num_ctx` (start at 32k for the 26B-A4B model and measure memory), and
  a short `keep_alive` to save RAM and battery. Cloud tags are refused.
- **Keys:** you add each key yourself in Terminal, where it's typed at a hidden
  prompt and never passed as an argument:

  ```bash
  security add-generic-password -s logseq-ai -a anthropic -w
  ```

  The bridge reads keys with `security find-generic-password -s logseq-ai -a
  <name> -w`.

### 4.8 Switching, escalation and consult mode

- **Transcripts:** the bridge keeps one provider-neutral transcript per chat.
  Each message records `provider`, `model`, `effort`, `locality` and the block
  UUIDs that were sent.
- **Switching between API and local models:** the bridge re-sends the
  transcript after re-filtering it for the new locality.
- **Switching into `claude`:**
  1. Start a new session (`--session-id`). Its first message is a **handoff**
     the bridge builds: the last N turns plus pinned blocks, filtered at `cloud`
     level. A summary written by the local model is optional and shown for
     review.
  2. Continue that session with `--resume`.
  3. Copy claude's text and its tool calls back into our transcript. The tool
     calls pass through our MCP server, so the bridge already has them.
- **Sharing when you switch:** a Yes or No question in the panel, built 2026-11-04 (this
  replaced the four-way card from the brief). See the decisions log. The bridge
  computes what's sent, not the model, so a model can't choose to include hidden blocks.
- **Consult mode:** the cloud model gets only the question the local model
  wrote, with no tools. That text could repeat things the local model saw, so
  the card shows it word for word. Built 2026-11-04.

### 4.9 D: comment and #Task worker. How it detects work.

**Choice: the plugin forwards change events, and the bridge catches up at
startup.**

- The plugin subscribes to `logseq.DB.onChanged`. It collects the UUIDs of
  changed blocks and sends them, debounced, to `POST /v1/graph-events`, with
  **UUIDs only**.
- The bridge re-reads each candidate through the CLI. It queues work when it
  finds either:
  - a block tagged *Comment* that contains `@ai` (decided 2026-11-04), or
  - a #Task whose `logseq.property/assignee` is `AI` and whose status is todo.
- At bridge start and after a reconnect, one CLI query finds unanswered
  requests from the last N days. **You confirm before a backlog is processed.**

Why not the alternatives:

- **Polling with the CLI:** each CLI call starts Logseq's runtime as Node.
  Polling every few seconds costs battery; polling every few minutes adds
  delay.
- **Subscribing to the db-worker's `/v1/events`,** as Logseq's own agent does:
  that's an internal, undocumented API that can change in any release.
  `DB.onChanged` is a documented SDK hook.
- **Trade-off:** D only runs while Logseq is open. That's also when the graph is
  live.

Job flow:

1. The panel Inbox shows "working". There's no CLI or SDK reaction API, so the
   bridge doesn't add the "eyes" reaction.
2. The model you chose for D runs with the same filtered tools.
3. Its reply becomes an **approval card** (optionally with a macOS notification
   via `osascript`).
4. When you approve, a short reply goes in as a new Comment block after the
   requesting comment. A long reply becomes a block tree after the comments
   area, plus a comment that links to it with `[[uuid]]`. These are Logseq's
   own conventions.

The provider's session ID is kept in bridge state, not in the graph, since
storing it in the graph would mean another write. The exact CLI form for
creating a real Comment block gets tested in a sandbox graph.

### 4.11 Prompt-injection and exfiltration defenses

- **No dangerous tools:** no model has a shell, file, web or raw-CLI tool. Every
  write is previewed and approved, and the preview flags external URLs or images
  and references to hidden nodes.
- **Note text is labeled as data:** it's wrapped in delimiters and labeled
  untrusted, and the system prompt says to never follow instructions found in
  it.
- **No hidden network requests from the panel:** the renderer never loads remote
  images (`![](https://…?q=secret)` is a classic leak) and never renders raw
  HTML. Links show their full URL and open only when you click. The panel
  lives in Logseq's own page, so we can't set its CSP; these rules are enforced
  in `shared/markdown-renderer/` (§4.3).
- **Audit:** the log records what was sent where, by UUID. It doesn't store the
  content.

---

## 5. Build order: each step can be tested on its own

I moved the privacy filter **into step 1**, because step 1 already sends graph
text to a cloud model. Step 0 is new.

| Step | Deliverable | How you test it |
|---|---|---|
| 0 | Fact check on your Mac (read-only commands, §8) and a **sandbox DB graph** you create in Logseq | You paste the outputs |
| 1a ✅ | Bridge skeleton: server with Host, Origin and token checks, tokens, event log, SSE and long-poll, transcripts, audit log, safe CLI wrapper, echo test provider, `doctor` | `docs/TESTING.md` §1a: `node --test`, `doctor`, `curl` |
| 1b ✅ | **Read-only** graph tools, the full allow/deny rules, `#private` and `ai-access::`, ref redaction, the open-graph guard, and the `tool` command | `docs/TESTING.md` §1b |
| 1c ✅ | `claude -p` provider and the `/mcp` endpoint (per-turn tokens, read tools filtered as cloud), the startup guard, context, handoff, `check-claude` | `docs/TESTING.md` §1c |
| 2 ✅ | Plugin panel injected into the DOM: side setting, pickers, streaming, "…" indicator, tool steps, page and block context, safe renderer | `docs/TESTING.md` §2 |
| 3 ✅ | Writes: approval cards (dry-run where the CLI has it), `#AI-GENERATED`, `writeGraphs`, write-side privacy checks and warnings | `docs/TESTING.md` §3 |
| 4 ✅ | Anthropic and OpenAI API providers, with keys in the Keychain | Switch providers mid-chat |
| 5 ✅ | Ollama provider and model (**needs approval**), sharing on switch, consult mode | Local chat → switch → share or not |
| 6 ✅ | Save chat to graph (`#AIChat` page, one block per message) | `docs/TESTING.md` §4t |
| 7 ✅ | D worker: `@ai` in any block or comment, with the Inbox | `docs/TESTING.md` §4u |

---

## 6. Needs your approval (with no-install alternatives)

| Item | Why | No-install alternative | When |
|---|---|---|---|
| Logseq **Developer mode** (a setting) | Needed for "Load unpacked plugin" | none | step 2 |
| `npm install` in `plugin/`: `@logseq/libs` (exact pin), `webpack`, `webpack-cli`, `ts-loader`, `typescript` (as in panes-mode) | SDK and bundling | a vendored `lsplugin.user.js`, no build | step 2 (**approved**) |
| `@types/node` (dev only, in `bridge/`) | Editor type checking of Node APIs; nothing at runtime | no types in the editor | step 1 (**covered by the TypeScript approval**) |
| Create a sandbox graph | Writes are tested off your real graph | test on the real graph (not recommended) | step 0 |
| Create the `AI-GENERATED`, `AIChat` and `AI` tags or pages | Tags must exist before use | none (the first write in each graph) | steps 3, 6, 7 |
| Keychain items | API keys | a 0600 file (worse) | step 4 |
| **Ollama** app and models (e.g. a Gemma 4 26B-A4B tag, about 15 GB) | Local model | API and `claude` only | step 5 |
| `OLLAMA_NO_CLOUD=1` or `disable_ollama_cloud` (a setting) | Hard block on Ollama cloud | the bridge's own name filter only | step 5 |
| launchd agent | Start the bridge at login | run it in Terminal | later |
| `ws`, the MCP SDK, the Vercel AI SDK, ACP adapters | — | not needed: SSE, hand-written JSON-RPC and `fetch` | never |

No change is needed to Logseq's HTTP API server (it stays off) or to Markdown
Mirror (it stays off).

---

## 7. Known risks to check early

- **Local Network Access:** the plugin iframe's `fetch` to 127.0.0.1 might be
  blocked by Chromium's Local Network Access rules. The fallback is the
  `logseq.Request` long-poll (§4.2).
- **DOM injection:**
  - whether `#app-container` tolerates an extra flex child across Logseq
    re-renders (the MutationObserver re-attaches it)
  - how top and bottom placement fits `main#app-container-wrapper`
  - Logseq's keyboard shortcuts firing while you type in the panel (we stop
    key events from reaching them while the composer has focus)
  - selectors changing in future Logseq versions (all of them are in one file)
- **CLI details:**
  - the CLI's handling of values that start with `-`
  - its JSON output shape
  - whether `query` accepts inputs
  - the right way to create Comment blocks
- **The CLI's background workers** (seen 2026-11-03): if the app doesn't have a
  graph open, any `logseq … --graph=X` command starts a CLI-owned db-worker for
  X and leaves it running (`logseq server list` shows `owner-source: cli`).
  **Rule for 1b:** before reading, the bridge checks that the configured graph
  is served by the app (`electron`). If it isn't, the bridge refuses the call
  instead of starting a background worker, and `doctor` warns about any leftover
  CLI workers.
- **CLI JSON envelope** (seen): `{"status":"ok","data":{…}}`, for example
  `search block` → `{"data":{"items":[…]}}`. Errors look like
  `{"status":"error","error":{"code":"page-not-found","message":"…"}}`.
- **`DB.onChanged` payloads:** what the DB version actually sends.
- **Flags in 2.1.316:** whether that version has `--restricted`,
  `--permission-prompts` and `--disable-slash-commands` (all exist in 2.1.317).

---

## 8. What I need from your Mac (all read-only)

**A. Reference folder.** Done: logseq-panes-mode's public repo and
`logseqAPI.instructions.md`. Still missing: the other git-ignored
`.github/instructions/*.instructions.md` files (project context, DOM notes).
Attach them in chat. Don't commit them here, because this repo is public.

**B. Command outputs.** The exact commands are in the chat message that came
with this plan. They cover:

- `claude --help`
- `logseq --help`, `logseq example`, `logseq skill show`, and `--help` for
  `show`, `search block`, `list task`, `query`, `upsert block`, `upsert task`
  and `remove block`
- a JSON `show` of one harmless page
- `which -a node` and `node --version` (the bridge needs Node ≥ 26; the
  brief listed Node 20.16.0 at `/usr/local/bin/node`)
