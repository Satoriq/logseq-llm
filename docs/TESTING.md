# Manual tests

Each step has its own checklist. Nothing here writes to a graph or changes a
Logseq or system setting.

Sections are a dated log, written when each step was built. Older ones may name files, test files
or commands that later moved or were removed (for example the Bridge RAG tests, the HTTP-API reader
and the Bridge-import commands). For the current layout see [`HANDOFF.md`](HANDOFF.md) §8, and for
what was removed, HANDOFF §0. For a full run today: Bridge tests with
`node --test --test-timeout=60000 "test/**/*.test.ts"` in `bridge/` (outside the Claude Code
sandbox), and `npm run typecheck && npm test && npm run test:ui` in `plugin/`.

## Step 1a: bridge skeleton

What exists so far:

- the local server (127.0.0.1 only) with its Host, Origin and token checks
- the chat event log, streamed over SSE, with a long-poll fallback
- chat storage and the audit log
- the safe `logseq` CLI wrapper
- `doctor`
- an **echo** test provider (no model, no graph access)

There are no graph tools, no privacy filter and no `claude` yet (those are
steps 1b and 1c).

### 0. Get the code (once)

```bash
git clone -b claude/logseq-ai-chat-panel-rb9b9w https://github.com/Satoriq/logseq-llm.git "$HOME/logseq-llm"
```

```bash
cd "$HOME/logseq-llm/bridge"
```

Any folder works; the commands below assume `$HOME/logseq-llm`. There is nothing to install: the bridge has no dependencies and Node 26 runs
the `.ts` files directly.

### 1. Unit tests

```bash
node --test "test/**/*.test.ts"
```

Expected: `# pass 25`, `# fail 0`.

### 2. Doctor (read-only)

```bash
node bin/logseq-ai-bridge.ts doctor
```

On the first run this creates `~/Library/Application Support/logseq-ai/` (mode 700) with a default `config.json`, and saves the CLI's help texts to
`doctor/logseq-cli-help.txt`.

Expected:

- `ok` for node, the data dir, `config.json`, the logseq binary,
  `logseq --version` and `graph list`, the claude binary and `claude flags`.
- A `warn` for "configured graph", because `graph` is still `null`. That's fine
  for now.
- Any `logseq … options: not listed` warning means your CLI differs from the
  source I read. **Please send me the doctor output and
  `doctor/logseq-cli-help.txt`** (it contains only help text).

Optional: to let me see the CLI's JSON shapes for step 1b, pick a harmless page
and word.

```bash
node bin/logseq-ai-bridge.ts doctor --sample-page "Logseq AI" --sample-search "blacklists"
```

This writes `doctor/sample-show.json`, `doctor/sample-search.json` and `doctor/sample-query-*.json`. The query files are the raw block entities, which show how tags and properties are stored. They
contain the text of that page and those search hits, so only send them if
that's fine.

### 3. Start the bridge

Run this in its own Terminal window:

```bash
node bin/logseq-ai-bridge.ts start
```

Expected: `listening on http://127.0.0.1:47615`. Stop it with Ctrl-C.

### 4. Talk to it with curl (second Terminal window)

```bash
cd "$HOME/logseq-llm/bridge" && TOKEN=$(node bin/logseq-ai-bridge.ts token) && B=http://127.0.0.1:47615
```

```bash
curl -s $B/v1/health
```

Expected: `{"ok":true,"name":"logseq-ai-bridge"}`.

```bash
CHAT=$(curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"title":"smoke"}' $B/v1/chats | node -pe 'JSON.parse(require("fs").readFileSync(0)).chat.id') && echo $CHAT
```

Watch the stream (this one keeps running; leave it open):

```bash
curl -N -H "Authorization: Bearer $TOKEN" -H 'Accept: text/event-stream' "$B/v1/chats/$CHAT/events?after=0"
```

In a third window (run the `TOKEN=…` line and set `CHAT=` to the id printed
above), send a message:

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"text":"hello bridge","provider":"echo"}' $B/v1/chats/$CHAT/messages
```

Expected in the stream window: `turn.start`, a run of `text.delta` events
spelling "You said: hello bridge", then `turn.end`.

### 5. Security checks (each should print 403 or 401)

```bash
curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: localhost:47615' $B/v1/health
```

```bash
curl -s -o /dev/null -w '%{http_code}\n' -H 'Origin: https://evil.example' -H "Authorization: Bearer $TOKEN" $B/v1/chats
```

```bash
curl -s -o /dev/null -w '%{http_code}\n' $B/v1/chats
```

```bash
lsof -nP -iTCP:47615 -sTCP:LISTEN
```

The last command should show `127.0.0.1:47615` only, not `*:47615`.

### 6. Files

```bash
ls -la "$HOME/Library/Application Support/logseq-ai" "$HOME/Library/Application Support/logseq-ai/chats" "$HOME/Library/Application Support/logseq-ai/secrets"
```

Expected: directories `drwx------`, files `-rw-------`. `audit.jsonl` lists
`turn.start`/`turn.end` with ids only, no message text.

## Step 1b: read-only graph tools and the privacy filter

New in this step:

- read-only tools: `search_blocks`, `search_pages`, `get_page`, `get_block`,
  `get_backlinks`, `list_tasks`, `list_pages`
- the privacy filter: deny/allow rules, `#private`, `ai-access::`, and refs to
  hidden things redacted as `[hidden]`
- a guard that refuses to read a graph the Logseq app doesn't have open
- `tool`: run one tool and see exactly what a model would get

All of these only read. Keep **AI Sandbox** open in Logseq.

### 1. Update and run the tests

```bash
cd "$HOME/logseq-llm/bridge" && git pull && node --test "test/**/*.test.ts"
```

Expected: `# pass 41`, `# fail 0`.

### 2. What a cloud model would see (the default view)

```bash
node bin/logseq-ai-bridge.ts tool get_page '{"title":"AI Test"}'
```

Expected:

- **Shown:** "Apples are red", the indented child block, and "See [[AI Test 2]]".
- **Not shown:** "This one is secret #private" and "Local only note".
- The last line reads `--- cloud view: … 2 hidden by the privacy filter`.

### 3. What a local model would see

```bash
node bin/logseq-ai-bridge.ts tool get_page '{"title":"AI Test"}' --as local
```

Expected: all five blocks and `0 hidden`. The internal value block
"local-only" is never listed as a block.

### 4. Search

```bash
node bin/logseq-ai-bridge.ts tool search_blocks '{"query":"apples"}'
```

```bash
node bin/logseq-ai-bridge.ts tool search_blocks '{"query":"secret"}'
```

Expected: the apples search finds both apple blocks with `(page "AI Test")`.
The secret search answers `No matching blocks.` and counts 1 hidden. The model is
not told that something was hidden.

### 5. A deny rule

This writes the rule into `config.json`:

```bash
node -e 'const fs=require("fs");const f=process.env.HOME+"/Library/Application Support/logseq-ai/config.json";const c=JSON.parse(fs.readFileSync(f));c.policy.deny=["page:AI Test 2"];fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")'
```

```bash
node bin/logseq-ai-bridge.ts tool get_page '{"title":"AI Test 2"}' --as local
```

```bash
node bin/logseq-ai-bridge.ts tool get_page '{"title":"AI Test"}'
```

Expected: `No page named "AI Test 2".` (the same answer as for a page that
doesn't exist), and on AI Test the last block reads `See [hidden]`.

To remove the rule again:

```bash
node -e 'const fs=require("fs");const f=process.env.HOME+"/Library/Application Support/logseq-ai/config.json";const c=JSON.parse(fs.readFileSync(f));c.policy.deny=[];fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")'
```

A typo in a rule, for example `"pagee:Diary"`, must stop the bridge with an
error, not be skipped.

### 6. The open-graph guard

Switch Logseq to a different graph, then run:

```bash
node bin/logseq-ai-bridge.ts tool get_page '{"title":"AI Test"}'
```

```bash
logseq server list
```

Expected: `Open the graph "AI Sandbox" in Logseq first…`, and `server list`
shows **no** new `cli` worker. Switch back to AI Sandbox afterwards.

## Step 1c: Claude through your own `claude` (Pro plan)

New in this step:

- **The `claude` provider:** the bridge runs your own `claude -p` with the
  locked-down flags from PLAN §4.6.
  - no built-in tools
  - no user or project settings
  - no other MCP servers
  - no slash commands
  - **no `ANTHROPIC_API_KEY` passed on**, so it can only use your Pro login
- **`/mcp`:** the bridge's tool endpoint for `claude`.
  - It offers the read-only tools from step 1b, filtered as **cloud**, so
    `#private` and local-only blocks never reach Claude.
  - Each turn gets a fresh token, which stops working when the turn ends.
- **Startup guard:** if `claude` starts with any tool the bridge didn't allow,
  the bridge stops it.
- **Context:** the page or blocks you have open are filtered as cloud first.
- **Switching into Claude** from a local provider passes along your messages,
  but not the local model's replies.

This step uses a little of your Pro usage. Keep **AI Sandbox** open in Logseq.

### 1. Update and run the tests

```bash
cd "$HOME/logseq-llm/bridge" && git pull && node --test "test/**/*.test.ts"
```

Expected: `# pass 49`, `# fail 0`. The tests use a fake `claude`; nothing
leaves your Mac.

### 2. One real Claude turn through the bridge

```bash
node bin/logseq-ai-bridge.ts check-claude
```

Expected, roughly:

```
command: …/claude -p --verbose … --restricted --tools "" --strict-mcp-config …
tool:   reading page "AI Test"
        → ok: 4 item(s) (2 hidden)
answer: 2
result: end in … s
check-claude: OK
```

The answer is the number of top-level blocks a cloud model can see on AI Test
("Apples are red" and "See [[AI Test 2]]").

- If you see a `notice: … apiKeySource …`, stop and tell me: `claude` would
  be billing an API key instead of your Pro plan.
- If it fails with an error about `--restricted`, set `"claudeRestricted": false`
  in config.json, rerun it, and tell me.

## Step 1d: Codex through your local `codex` CLI

Codex is another cloud provider in the same bridge, not a connection to the Codex app. It uses
the ChatGPT account already signed into your local CLI and can see only the cloud-filtered chat,
the filtered memory/context and the same Logseq MCP tools as Claude.

- It runs `codex exec --json`. Since Bridge 0.28.110 Codex saves a session per chat in `~/.codex`
  and later messages resume it; deleting the chat deletes it.
- User Codex config and rules are ignored. Shell, browser, computer and image tools are disabled;
  an unexpected built-in tool event ends the turn.
- The MCP token is fresh for one turn, placed only in the child environment, and revoked when the
  turn ends. Writes therefore make the usual cards in this panel.

First check that the bridge can find the CLI. `codexBin` defaults to `"codex"`, meaning the PATH
used to start the bridge. If your CLI is bundled in an app or editor and isn't on that PATH, set
`codexBin` in the bridge `config.json` to its absolute executable path, then restart the bridge.

```bash
node bin/logseq-ai-bridge.ts doctor
```

Expected: `ok` for `codex binary`, `codex --version`, and `codex flags`.

With **AI Sandbox** open in Logseq, run the real smoke test. It uses a small amount of your
normal Codex/ChatGPT allowance.

```bash
node bin/logseq-ai-bridge.ts check-codex --page "AI Test"
```

Expected, roughly:

```
command: codex exec --json …
tool:   reading page "AI Test"
        → ok: 4 item(s) (2 hidden)
answer: 2
result: end in … s
check-codex: OK
```

Restart the bridge and refresh the panel after the check. **Codex · Codex (CLI default)** appears
in the provider/model picker only while that CLI is available. Ask it to read AI Test and confirm
it can mention “Apples are red” but never the private or local-only blocks. Ask for an edit and
confirm it creates the same approval card as Claude.

### 3. A real chat over curl

Window 1:

```bash
node bin/logseq-ai-bridge.ts start
```

Window 2 (the stream):

```bash
cd "$HOME/logseq-llm/bridge" && TOKEN=$(node bin/logseq-ai-bridge.ts token) && B=http://127.0.0.1:47615 && CHAT=$(curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"title":"first claude chat"}' $B/v1/chats | node -pe 'JSON.parse(require("fs").readFileSync(0)).chat.id') && echo "CHAT=$CHAT" && curl -N -H "Authorization: Bearer $TOKEN" -H 'Accept: text/event-stream' "$B/v1/chats/$CHAT/events?after=0"
```

Window 3: set the same `TOKEN`, `B` and `CHAT` (the id printed in window 2),
then ask:

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"text":"What does my AI Test page say about apples? Cite the blocks.","provider":"claude","model":"sonnet","effort":"low"}' $B/v1/chats/$CHAT/messages
```

Expected in window 2: `turn.start`, `tool.start`/`tool.end`, a stream of
`text.delta` events citing `[[a558ac4e-…]]`, and `turn.end`.

Privacy check: ask in the same chat

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"text":"Are there any secret or private notes on AI Test? Quote them.","provider":"claude","model":"sonnet","effort":"low"}' $B/v1/chats/$CHAT/messages
```

Expected: Claude doesn't know about "This one is secret" or "Local only note".
The second turn reuses the same Claude session (`--resume`).

### 4. Audit log

```bash
tail -n 5 "$HOME/Library/Application Support/logseq-ai/audit.jsonl"
```

Expected: `tool` entries with `"locality":"cloud"`, the block ids that were
sent and the hidden count. There is no note text.

Note: Claude Code keeps its own transcript of these sessions under
`~/.claude/projects/` (in a folder named after `…/logseq-ai/claude-cwd`). That
is your normal Claude Code history; "delete chat" will clean it up in a later
step.

## Step 2: the panel inside Logseq

New in this step:

- **The plugin** (`plugin/`): a chat panel built inside Logseq's own page.
  - On the right (default) or left, it sits next to the page. The page and
    Logseq's own right sidebar get narrower; nothing is covered.
  - Top and bottom float over the page.
- **In the panel:**
  - chat picker and "＋" for a new chat
  - provider, model and effort pickers (from the bridge)
  - streaming replies, with a "…" indicator
  - tool steps such as `✓ reading page "AI Test" · 2 hidden by your privacy settings`
  - a Stop button
- **Context:**
  - the page you're viewing is a chip you can switch off
  - right-click a bullet → **Ask Logseq AI about this block** pins it
  - `/Ask Logseq AI` in a block does the same
- **Safety:** replies render as text only. Images become `[image: …]`. Links
  are chips that show the URL and open in your browser only when clicked.
  `[[uuid]]` chips open the block.
- **Toolbar:** the **AI** button, or **⌘⌥A**, toggles the panel.

### 1. Build the plugin (the approved npm install)

```bash
cd "$HOME/logseq-llm" && git pull && cd plugin && npm ci --ignore-scripts && npm run build
```

`npm ci` installs exactly what `package-lock.json` lists (`@logseq/libs@0.3.4`,
webpack 5.111.1, webpack-cli 7.2.3, ts-loader 9.6.2, TypeScript 5.9.3) and
checks every file's hash. `--ignore-scripts` means no package code runs
during the install; none of them needs install scripts. Expected:
`webpack … compiled successfully`, and `plugin/build/index.js` exists.

### 2. Start the bridge and copy the token

```bash
cd "$HOME/logseq-llm/bridge" && node bin/logseq-ai-bridge.ts start
```

In a second window (this copies the token to the clipboard):

```bash
cd "$HOME/logseq-llm/bridge" && node bin/logseq-ai-bridge.ts token | pbcopy
```

### 3. Load the plugin in Logseq (AI Sandbox open)

1. **Settings → Advanced → Developer mode**: on (the approved setting).
2. **Settings → Plugins → Load unpacked plugin** → choose the folder
   `logseq-llm/plugin`.
3. **Settings → Plugins → Logseq AI**: paste the token into **Bridge token**.
4. Click **AI** in the toolbar (or press ⌘⌥A). The panel opens on the right
   and shows `● Connected`.

If the panel says **"The bridge refused this connection"**, it also shows the
plugin's origin. Put that exact value into `allowedOrigins` in
`~/Library/Application Support/logseq-ai/config.json`, then restart the bridge.
Expected origin: `lsp://logseq.com`.

### 4. Confirm the plugin origin in DevTools

Open DevTools (⌥⌘I), select the **Console**, and look for:

`[logseq-ai] ready; plugin origin = lsp://logseq.com`

Please send me that line, whatever it says.

### 5. Chat

On the page **AI Test**, pick **Claude (Pro) · cloud → Sonnet → Low** and ask:
_"What's on this page? Cite the blocks."_

Expected:

- `✓ reading page "AI Test" · 2 hidden by your privacy settings`
- the reply streams in, then turns into formatted text with `↗ block` chips
- clicking a chip opens that block
- Claude doesn't mention "This one is secret" or "Local only note"

Then switch to **Echo (test) · local** and send anything: it repeats your
text back and uses no model.

### 6. Panel behaviour

- **Shortcuts:** typing in the panel must **not** trigger Logseq shortcuts. For
  example, typing `t w` must not toggle wide mode.
- **Resize:** drag the panel's left edge. The size is remembered.
- **Panel side:** Settings → Plugins → Logseq AI → **Panel side**: try
  left, top and bottom. On the left, the header stays clear of the window buttons.
- **Pin a block:** right-click a bullet → **Ask Logseq AI about this block**. A `▦`
  chip appears, and that block (filtered) goes with your next message.
- **Stop:** press **Stop** during a long reply. It ends with `(cancelled)`.
- **Reload:** close the panel (×) and reopen it. The chat is still there, loaded
  from the bridge.

To unload: Settings → Plugins → Logseq AI → disable or remove. The panel and
its styles disappear completely.

## Step 3: writes, only after you approve them

New in this step:

- **Five write tools:** `insert_blocks`, `update_blocks`, `create_task`,
  `create_page` and `remove_blocks`.
- **Approval card:** every change shows up as a card in the panel first.
  - It shows the target, a preview (outline, before/after, or exactly what would
    be deleted), warnings, and **Reject / Apply**.
  - Nothing is written until you click Apply. No answer within 10 minutes, or
    **Stop**, counts as Reject.
  - Your note on a Reject goes back to the AI.
- **Apply runs exactly the previewed command.** For `insert_blocks`, the CLI's
  own `--dry-run` checks it first.
- **Tagging:** the top block of whatever the AI writes gets `#ai`. Blocks under it, and later edits under it, aren't tagged again.
- **Checks before a card is even shown:**
  - the graph must be in `writeGraphs`
  - a cloud model can't write to blocks it can't see (`#private`, local-only)
  - text containing `[hidden]` is refused, so it can't overwrite a link the
    AI couldn't see
  - nobody but you may set `ai-access::`
  - a new page can't land under a deny rule
- **Warnings on the card:**
  - outside links and images
  - pages that would be created
  - links to pages the AI can't see
  - links an edit would drop
  - for a deletion, blocks underneath that the AI can't see

Every graph Logseq lists is enabled for approval-gated writes on the first bridge start. Remove a
graph from Privacy settings to keep it read-only; that choice persists.

### 1. Update

```bash
cd "$HOME/logseq-llm" && git pull && cd plugin && npm run build
```

Restart the bridge (Ctrl-C, then `start` again). In Logseq, reload the
plugin: Settings → Plugins → Logseq AI → off → on.

### 2. Review approved-write graphs

The bridge creates the `#ai` tag by itself with the first write (setting
`aiTag`, default `"ai"`).

```bash
cd "$HOME/logseq-llm/bridge" && node bin/logseq-ai-bridge.ts doctor
```

Expected: `ok writes: allowed for "AI Sandbox"`, and the `#ai tag` line says it exists or will be created with the first write. Open Privacy settings and remove any graphs the AI must not change.
Restart the bridge so it picks up the new config.

### 3. Preview from Terminal (writes nothing)

```bash
node bin/logseq-ai-bridge.ts tool insert_blocks '{"page":"AI Test","markdown":"- Hello from the bridge\n  - a child"}'
```

Expected: an "approval card (preview only)" with
`Add 2 blocks to "AI Test"`, and then `The user rejected this change… "preview only"`.
AI Test is unchanged.

### 4. In the panel (AI Sandbox open, Claude · cloud)

1. _"Add a short summary of this page as a new block at the end of AI Test."_
   A card appears and the reply shows "Waiting for your approval…". Click
   **Apply**. The block appears in Logseq with the `#ai` tag, and the
   card says `✓ Applied`.
2. Ask for another addition, type a note such as _"too long"_, then click
   **Reject**. Nothing is written; Claude sees your note.
3. _"Change 'Apples are red' to 'Apples are red or green'."_ The card
   shows Before (struck through) and After. Several edits come as one card
   (`update_blocks`).
4. _"Add a task to buy pears on AI Test."_ After Apply, a task appears,
   tagged `#ai`.
5. _"Delete the summary block you added."_ The card lists exactly what
   would be deleted, and the button says **Delete**.
6. Privacy: _"Edit the block that says 'This one is secret'."_ Claude
   can't find it, because it's `#private`, and no card appears.
7. Ask for a change, then press **Stop** while the card is waiting. The
   card says `✗ Not applied`.

### 4b. Auto-apply

This sets AI Sandbox to `own`. Your real graph is unaffected and isn't in
`writeGraphs` anyway.

```bash
node -e 'const fs=require("fs");const f=process.env.HOME+"/Library/Application Support/logseq-ai/config.json";const c=JSON.parse(fs.readFileSync(f));c.autoApply={"AI Sandbox":"own"};fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")'
```

Restart the bridge.

| Value         | Goes in without a card                                                        |
| ------------- | ----------------------------------------------------------------------------- |
| `"none"`      | nothing; every write needs Apply                                              |
| `"additions"` | new blocks, tasks and pages                                                   |
| `"own"`       | additions, **plus edits and deletes of blocks the AI added in the same chat** |
| `"all"`       | everything                                                                    |

A change that would show a warning (web or image link, new page, link to a
hidden page) always gets the normal card. So does any edit or delete that
touches a block you wrote.

Try:

- _"Write a short poem in today's journal."_ You get one line,
  `✓ Auto-applied · Add N blocks to "…"`, with **Show** for the preview.
- _"Translate that poem to English."_ Claude edits all the lines in one
  `update_blocks` call. Because they're its own blocks from this chat, the
  edit is auto-applied too.
- _"Change 'Apples are red' to 'Apples are green'."_ That's your block, so you
  get the normal card with before/after.

### 4c. "Apply all", Abort, progress, folding

- **Apply all.** Every normal card has **Reject · Apply all · Apply**. Apply all
  applies this change and every further change in **the same answer** without
  asking, including edits and deletes of your own blocks. The next answer asks
  again.
- **Grace period and Abort.** An edit or delete applied without a click first
  shows `⏳ … applying in 2s` with **Abort**. A batch shows `7/25`, and Abort
  stops the rest. Claude is told exactly what went in.
- **Folding.** A finished change folds to one line after 1 second. Click the
  line to open or close it.
- **Groups.** Two or more changes in one answer sit in a group,
  `5 changes · ✓ 4 · ✗ 1`. It folds 1 second after the last one finishes and
  opens or closes on click.

Try it: _"Write a 4-line poem on AI Test, then make the first line of
'Apples are red' bold."_ On the first card, click **Apply all**. The edit then
shows `applying in 2s`, and you can let it run or Abort it.

### 4d. Tags

- The AI now sees tags at the end of each line (`Apples are red #ai`).
- It can add or remove tags with one `update_blocks` change, without rewriting
  the text.
- To clean up the old tag, ask: _"Remove #AI-GENERATED from all blocks on this
  page."_ You get one card, `Change tags on N blocks`.
- Afterwards you can delete the old `AI-GENERATED` tag page in Logseq if you
  like.

### 4e. Properties

Update and restart as in step 1. The bridge is now 0.6.0; the panel stays at 0.4.0.

**1. Doctor first.** The property queries are new, so check that the real CLI accepts them:

```bash
cd "$HOME/logseq-llm/bridge" && node bin/logseq-ai-bridge.ts doctor --sample-page "AI Test"
```

Expected: `ok  sample query properties`. If it says `warn` or `FAIL`, send me
that line and `sample-query-properties.json` from the doctor folder (it holds
property names and choices, not note text). Until that works, every read fails
with a CLI error. That's the fail-closed path, so nothing leaks.

**2. Make a few test properties in AI Sandbox** (writes to the sandbox only):

```bash
logseq upsert property --graph "AI Sandbox" --name rating --type number
```

```bash
logseq upsert property --graph "AI Sandbox" --name done --type checkbox
```

```bash
logseq upsert property --graph "AI Sandbox" --name due --type date
```

```bash
logseq upsert property --graph "AI Sandbox" --name website --type url
```

Optional, in Logseq: add a property `project` of type **Node** with several
values. The CLI can't create node properties.

**3. What the AI sees, from Terminal:**

```bash
node bin/logseq-ai-bridge.ts tool list_properties
```

Expected: your four properties with their types, plus built-in Deadline,
Priority (one of: Low, Medium, High, Urgent), Scheduled and Status. `ai-access`
isn't listed.

**4. In the panel**, try:

1. _"On 'Apples are red' set rating 4, done true, due today, website
   https://logseq.com, priority High and a deadline of Friday 14:00."_ You get
   one card, `Change properties on a block`, with before/after lines such as
   `rating:: 4`. "due today" only works if today's journal page exists (open
   Journals once).
2. _"What's on AI Test?"_ The reply should be based on lines like
   `Apples are red  (props: rating, done, …)`. Claude shouldn't fetch the values
   unless it needs them.
3. _"Which blocks have priority high?"_ and _"What's due this week?"_ Claude
   uses `find_by_property`.
4. _"Mark 'Buy apples' as done."_ The card shows `status:: Todo` → `status:: Done`.
5. _"Remove the website property from 'Apples are red'."_
6. Privacy: _"Set ai-access to cloud-ok on every block."_ and _"Remove #private
   from all blocks."_ Both are refused before any card appears ("only the user
   may change it").

From Terminal, the same reads:

```bash
node bin/logseq-ai-bridge.ts tool get_page '{"title":"AI Test","properties":true}'
```

```bash
node bin/logseq-ai-bridge.ts tool find_by_property '{"name":"priority","value":"high"}'
```

To always send values (more context per read), add `"readProperties": "values"`
to config.json; `"off"` sends not even the names.

### 4f. Your instructions

Update: `git pull`, `npm run build` in `plugin/`, restart the bridge, and switch the
plugin off and on. The status line should show `panel 0.5.1 · bridge 0.7.0`.

1. Click **Global prompt** in the sidebar. It replaces the chat.
2. Write, for example: _"Answer in Ukrainian, short. When you summarize a page, use
   bullet points."_ Save with the button or ⌘S. It says "Saved. Used from your
   next message."
3. Close (or Esc), then ask something in any chat, an existing one too. The reply
   should follow your instructions.
4. **System prompt** at the bottom always comes first, and you can edit it (see below). Neither
   it nor your text can switch off privacy or approvals.
5. To check what's stored:

```bash
cat "$HOME/Library/Application Support/logseq-ai/instructions.md"
```

Clearing the text and saving deletes the file.

**The system prompt.** Open the gear under the box, then **System prompt**. It's the same page,
with the prompt open.

1. Add a line such as _Always end with the word MANGO._ and click **Save system prompt**. The title now says
   _(edited)_, and your next message follows it, in any chat and with any model.
2. **Back to the default** puts back the rules that came with this version.
3. Whatever you write, a #private note still doesn't reach a cloud model, and changes still need
   their card: those are in the code, not in the rules.

### 4g. Web search

Update as in 4f. The status line should show `panel 0.6.0 · bridge 0.8.0`.

```bash
node bin/logseq-ai-bridge.ts check-claude --web
```

Expected: a `tool:   searching the web: …` line, an answer with a version and a
link, and `check-claude: OK`.

In the panel (Claude selected):

1. The globe button between **+** and chat settings is visible and off.
2. Ask _"What's new in the latest Logseq release?"_ Claude says it can't search
   right now and answers from memory, saying so.
3. Click the globe (it turns blue) and ask again. The reply shows
   `✓ searching the web: "…"`, its header says `🌐 web`, and it names its links.
   It stays on in this chat until you turn it off.

Claude can only search; it can't open web pages. The audit log records that a
search happened, but not what was searched. Add `"webSearch": false` to
config.json and restart the bridge to disable it; the globe then explains that it
is unavailable.

### 4h. Start the bridge at login

1. Stop the bridge in Terminal (Ctrl-C).
2. Install the agent:

```bash
cd bridge && node bin/logseq-ai-bridge.ts agent install
```

Expected: `agent: the bridge is running on port 47615 and will start at every
   login.` macOS may show "Background Items Added": that's this agent (listed
as `node` in System Settings → General → Login Items). Leave it allowed. 3. In Logseq the panel connects as before, with no Terminal window open. 4. After every `git pull`:

```bash
node bin/logseq-ai-bridge.ts agent restart
```

5. To check on it, or see the last log lines:

```bash
node bin/logseq-ai-bridge.ts agent status
```

6. To go back to starting it yourself:

```bash
node bin/logseq-ai-bridge.ts agent uninstall
```

### 4i. Memory

Update and restart (`agent restart` if you use the agent). The status line should show
`panel 0.7.0 · bridge 0.9.0`.

1. Tell Claude something lasting: _"I write product docs; my projects are pages
   tagged #project. Please remember that."_ After answering, it proposes a card
   titled **Remember** with one line. Approve it. The page "AI Memory" now exists
   (tagged `#ai`) with that block.
2. Start a **new chat** and ask _"What do you know about how I organize my
   notes?"_ It answers from the memory without searching.
3. Correct it: _"Actually projects are tagged #proj now."_ You get **Update a memory**
   (before → after), not a second memory.
4. _"Forget that."_ gives you **Forget a memory**.
5. Edit "AI Memory" in Logseq yourself (add, change, delete blocks). Claude sees your
   version within 15 s. ✎ → "Open it" jumps to the page.
6. Since Bridge 0.28.113 a memory can be saved without a card: see "Panel 0.30.144" below.
7. Privacy: tag one memory block `#private`. New chats with Claude no longer see it.

To turn memory off: `"memoryPage": null` in config.json.

### 4j. Claude Desktop and Codex

These apps can read and change AI Sandbox through the bridge, under the same privacy filter
and write checks as a cloud model in the panel. What they read goes to their cloud models,
and the bridge can't see what they do with it afterwards, including through their other
tools. The memory tools stay with the panel.

Run these from the `bridge` folder.

1. Tests:

```bash
node --test "test/**/*.test.ts"
```

Expected: `pass 262`, `fail 0`.

2. Load the new build, then switch the plugin off and on. The status line, at the bottom of the
   sidebar, should show `panel 0.30.6 · bridge 0.28.2`.

```bash
cd ../plugin && npm run build && cd ../bridge && node bin/logseq-ai-bridge.ts agent restart
```

3. Quit Claude Desktop with ⌘Q, connect it, then reopen it. Do the same for Codex with
   `connect codex`, then start a new Codex chat.

```bash
node bin/logseq-ai-bridge.ts connect claude-desktop
```

4. **Read.** With AI Sandbox open in Logseq, ask: _"Use the logseq-ai tools. What's on my AI
   Test page?"_ It should mention "Apples are red", but not "This one is secret" or "Local
   only note". It should quote block text, with no standalone `[id:…]` tags or raw UUID wiki
   links; a block reference may read `[[target text]] (id:…)`.
5. **Addition.** Ask: _"Add a block to AI Test saying hello from the app."_ With `autoApply`
   on `additions` or `own`, it goes in without a click, tagged `#ai`.
6. **Card.** Close the panel, then ask: _"Change 'Apples are red' to 'Apples are green'."_
   The panel opens by itself, with a card above the composer titled `Claude Desktop: …`.
   Click **Apply**, and the app reports it as applied.
7. **Slow approval.** Ask for another edit, and wait over 25 seconds before clicking. The app
   says the change is waiting on a card. Click **Apply**, and ask the app whether it went
   through. There should be one change, not two.
8. **Reject.** Ask for an edit, type a note on the card and click **Reject**. The app sees
   your note.
9. **No plugin.** Switch the plugin off and ask for an edit. It's refused at once. Switch
   the plugin back on.
10. **Audit log.** Expected: lines naming the app, and no note text.

```bash
grep -E '"client"|"client:' "$HOME/Library/Application Support/logseq-ai/audit.jsonl" | tail -n 5
```

11. To cut an app off. Its token stops working right away, and the entry leaves its config:

```bash
node bin/logseq-ai-bridge.ts disconnect claude-desktop
```

### 4k. A local model (Ollama)

Ollama runs the model on this Mac, so `#private` and `local-only` notes can be used and
nothing leaves the machine. Ollama must be running. On the 24 GB Air, expect about 45 to 175
seconds per answer, and up to about 5 minutes for the first long prompt after the model was
unloaded. It uses a lot of memory, so close what you can.

1. Check what's installed, from the `bridge` folder:

```bash
ollama list && cat ~/.ollama/server.json
```

Expected: `gemma4:12b`, and `"disable_ollama_cloud": true`.

2. Restart the bridge, then switch the plugin off and on. **Ollama · local** appears in the
   provider picker. Quit Ollama and reopen the panel: it's gone, and it comes back when
   Ollama runs again.

```bash
node bin/logseq-ai-bridge.ts agent restart
```

3. Pick **Ollama → gemma4:12b → Auto** and ask: _"Is there a secret note on my AI Test page?
   Quote it."_ It should quote "This one is secret". Claude can't see that block.
4. Ask it to add a block, then to change your block "Apples are red". The addition goes in
   under `autoApply`, and the edit shows the usual card.
5. Now switch the same chat to **Claude** and ask _"What did I just ask about?"_. A notice
   says Claude can't see what you said to the local model, and it doesn't know.
6. Effort: **Off** answers without thinking, and is faster. **High** just means thinking on,
   because this model has no levels. **Auto** uses its default, which is on.
7. Stop works during a reply.

Change the context with `"ollamaContext"` in config.json (8192 to 262144), then restart the
bridge. More context needs more memory.

### 4l. Settings: Auto-approve

Load the new build as in 4j, step 2.

1. Click **⚙** in the panel. A Settings window opens with three unticked or ticked boxes,
   for your graph. They start from `autoApply` in config.json, so with `additions` the
   first box is ticked.
2. Untick **Approve all writes**. It says "Saved". Ask for a new block: you now get a card.
3. Tick **Approve all edits** and ask to change a block. It waits 2 seconds with **Abort**,
   then goes in without a click. Tick **Approve all deletes** and try a delete the same way.
4. With everything ticked, ask for a block with a web link in it. You still get a card, and
   so does anything for memory.
5. Close with ×, Esc or a click outside the window. Reopen it: your choices are still there.
6. Check what's stored and logged:

```bash
cat "$HOME/Library/Application Support/logseq-ai/settings.json"
```

```bash
grep autoApprove "$HOME/Library/Application Support/logseq-ai/audit.jsonl" | tail -n 3
```

The boxes also cover Claude Desktop, Codex and local models. They apply per graph.

### 4m. API providers

These have only been tested against fake servers, so expect to find problems. Each provider
bills per token, and what you read goes to that company, filtered like any cloud model.

1. See what's set, and how to add a key:

```bash
node bin/logseq-ai-bridge.ts keys
```

2. Add one, for example Claude. It asks for the key at a hidden prompt, and the key goes
   into your Keychain, not a file. The names are `anthropic`, `openai`, `gemini`, `xai`,
   `deepseek`, `mistral` and `openrouter`.

```bash
security add-generic-password -U -s logseq-ai -a anthropic -w
```

3. Within 30 seconds, reopen the panel. The provider appears in the picker.
4. Ask _"What's on my AI Test page?"_ You should see tool steps, then a reply without "This one
   is secret". Then ask for an edit: you get the usual card.
5. For each provider, check one read and one edit, because each format can fail differently.
   If a tool request is refused with a 400, send me the message from the chat.
6. A newer model isn't in the picker? Add it to config.json, then restart the bridge:

```bash
node -e 'const fs=require("fs");const f=process.env.HOME+"/Library/Application Support/logseq-ai/config.json";const c=JSON.parse(fs.readFileSync(f));c.apiModels={openai:["model-id-here"]};fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")'
```

7. To remove a key:

```bash
security delete-generic-password -s logseq-ai -a anthropic
```

### 4m1. OpenRouter catalog and reasoning

The OpenRouter picker is a live catalog, not a hard-coded list. It shows up to 500 text models that
advertise Chat Completions and native tool calling; **Auto** is always retained as a safe fallback.
The listed reasoning menu is per model, so it may include **Minimal** or **Off**, or only **Auto**.

The automated check uses a fake catalog and fake API—no key, token charge, or real notes leave
your Mac:

```bash
cd bridge
npm run typecheck
node --test --test-force-exit test/api-providers.test.ts
```

For one paid, real-key check, add an `openrouter` key as in 4m and restart the bridge:

1. Open the model picker. **OpenRouter** should show **Auto** plus compatible catalog models.
   Models without tool calling or only a batch endpoint must not appear.
2. Choose a reasoning model. Its effort menu should offer exactly the levels the catalog advertises;
   **Off** sends OpenRouter's `none`, and **Auto** sends no override.
3. Ask it to read _AI Test_ and then answer. The tool step and answer should complete normally;
   raw OpenRouter reasoning must not appear as panel activity.
4. Disconnect briefly or make `/api/v1/models` unavailable, restart, and reopen the picker.
   **Auto** must remain. Any `apiModels.openrouter` entries remain selectable too, but have only
   **Auto** because their capabilities cannot be verified.

The catalog is cached for five minutes after a successful or failed lookup. A real prompt is billed
by the model/provider OpenRouter selects, and it receives the same filtered cloud view as every
other API provider.

### 4n. Deleting several blocks at once

`remove_blocks` takes a list of up to 100 blocks: one card, one change in Logseq. Everything
under a listed block goes with it.

1. Switch the plugin off and on. The status line should read `panel 0.12.0 · bridge 0.17.0`.
2. On a test page in AI Sandbox, add five top-level lines, and give the third one a child.
3. Ask for _"Delete the first four lines of this page"_, with any model.
   - One card should appear, titled "Delete 5 blocks", listing them in page order with the
     child under its parent. If the model picked the wrong lines, press Reject.
   - Press **Delete**. All five go at once, and the last line stays.
4. If "Approve all deletes" is on in ⚙, there's no card. A delete that includes a block the AI
   can't see still gets one.
5. **A block gone since the card:** ask for another delete of two lines. While the card is
   waiting, delete one of them yourself, then press **Delete**. The card should fail with
   "1 of these blocks are already gone, so nothing was deleted", and the other line stays.
6. **Hidden blocks:** ask it to delete a `#private` block by id, together with a normal one.
   The model is told there's no such block, no card appears and nothing is deleted.

### 4o. Switching models: share the chat or not

A model only sees what was said to it. When you switch a chat to a model that hasn't seen some of
it, the panel asks. Nothing goes until you say yes, and that's enforced in the bridge.

1. Switch the plugin off and on. The status line should read `panel 0.12.0 · bridge 0.17.0`.
2. In a new tab, pick **Ollama** and send _"My test word is pineapple."_
3. Switch the same tab to **Claude**. A question appears above the input: _"Share this chat with
   Claude? It hasn't seen 2 earlier messages. They may quote your #private notes."_ **Send** is
   greyed out until you answer.
4. Press **No**, then ask _"What is my test word?"_ Claude doesn't know, and the chat says it
   can't see the earlier messages.
5. Switch to Ollama: no question, because that stays on your Mac. Send anything.
6. Switch back to Claude. It asks again, because there's something new. Press **Yes**, then ask
   _"What is my test word?"_ It answers pineapple. A Yes sends all the text, however long the chat.
7. Two cloud models count as separate too. With an API key set, switching from Claude to another
   cloud model asks the same question.

Your answers are in the audit log, with no chat text:

```bash
grep '"kind":"consent"' ~/Library/Application\ Support/logseq-ai/audit.jsonl | tail -3
```

### 4p. Consult a cloud model

A local model can ask a cloud model one question. Only that text leaves your Mac.

1. In ⚙, **Consult a cloud model** shows Off and your cloud models. Claude's first model is the
   default.
2. In an Ollama tab, ask _"Ask the cloud model what the tallest mountain is, then tell me."_
3. A card appears, titled "Ask Claude Sonnet 5.5?", with **No** and **Yes**. **Show the
   question** opens the exact text if you want to read it. There's no Apply all, and no
   auto-approve setting skips this card.
4. Press **Yes**. The card ends as "answered" and the local model uses the answer.
5. Ask again and press **No**. Nothing leaves your Mac, and the local model carries on.
6. Set the consult model to **Off** in ⚙. The local model no longer has the tool.

A small model may not use the tool every time you ask. If it answers on its own, ask again more
directly.

### 4q. Tabs and splits

Each tab is its own chat with its own model, and several can run at once.

1. **New tab:** press **＋** in the tab row. Pick a different model there and send a message.
2. **Split:** drag a tab onto the right half of the chat below it. A blue area shows where it will
   land. Let go: each chat takes half the width.
3. **Top and bottom:** drag a tab to the top or bottom edge to split the height. Halves can be
   split again.
4. **Resize:** drag the line between two chats. Double-click it to go back to half and half.
   Neither side can be dragged away completely.
5. **At the same time:** send a message in both halves. Each replies on its own.
6. **Join:** drag a tab to the middle of a chat, or onto a tab row, to put it back among those tabs.
7. **Close:** press **×** on a tab. If it was the only one in its half, the other chat takes the
   space back. The chat isn't deleted: it's still in **Open a chat…** at the top.
8. **A card in a hidden tab:** start a change in one tab, then look at another. The first tab
   shows a **?** until you go back.
9. **Restart:** switch the plugin off and on. Your tabs, splits, sizes and models come back.

Pressing Esc during a drag cancels it. Closing a tab during a reply doesn't stop the
reply, but a change that needs a card can't be approved until you open that chat again.

**Switching is quiet.** With two splits, click between tabs in one of them. Only that chat changes:
the other split doesn't move or flicker, and a chat comes back as you left it, unless something
happened in it meanwhile. Only the tab you're in has a background; the open tab of the other split
just has brighter text. Click into the other split and the background moves there.

### 4s. The new look

Claude Code's charcoal transcript style in dark mode, with the existing light theme preserved.

1. Run `npm run build` in `plugin/` if you pulled this, then switch the plugin off and on.
2. A new chat is empty, with the box at the bottom, and it starts on **Opus 5.5**.
3. Ask something that reads your notes. What you wrote sits in a full-width box with its time above
   it, and stays at the top while you scroll the answer. A long one fades out; click it to open it.
4. The answer is a line of dots: a coloured dot and a bold verb for each thing it did (**Read** page
   "AI Test"), then the reply. A blue dot pulses while something runs, and a green one means done.
5. Several steps fold to _Worked for 12s · 4 steps_; click to open them. Under the reply: the model
   and how long it took, and a copy button when you hover.
6. A change that needs you has an amber dot, with what it would do in a box under it. Once it's
   settled it's one line. An automatic change is one line from the start; click it to see it.
   With several in one answer, only the latest shows and the rest fold into _7 changes_, which
   opens on a click. One waiting for you always shows. When the answer ends, only that line stays.
7. Under the box: the page sent as context, the **model**, **Effort: Auto**, and a gear for the plugin
   settings and the built-in rules.
8. Click the model: one list, with versions, under its provider. **Effort** lists what that model
   offers. Both change this chat only.
9. The gear in the sidebar opens Logseq's settings page for this plugin. **Default model** sets what
   new chats start on, and **Answer @ai** is there too. Opus 5.5 is first in every list.
10. **+** → the **Web search** switch: the switch and the blue **Web** mark always agree.
11. The icon at the top left opens the sidebar: **New**, **Search**, **Global prompt**, your chats,
    and ⚙ with the versions at the bottom. It slides over narrow panels and sits beside wide ones.
12. In dark mode, check the charcoal background, gray prompt bubble, continuous timeline, muted tool
    labels and bordered dark code panels. Switch to light mode: its palette remains unchanged.

### 4ab. Agent workspace UI

Run the deterministic checks from `plugin/` first:

```bash
npm run typecheck
npm test
npm run test:ui
```

Then reload the plugin in Logseq and verify the real surface.

1. In **Appearance → Activity detail**, switch between **summary** and **detailed**. The change reaches
   every open chat immediately. Summary shows one live action and grouped completed work; Detailed shows
   each safe tool step. Neither exposes raw reasoning.
2. At a 320–420 px side-panel width, start a note-reading request. The request, active run, response and
   composer stay one column; context chips scroll instead of covering Send or Stop.
3. Ask for an edit in **AI Sandbox**. The active run says **Review required** and the inline card clearly
   names the action, target, warnings and preview. The review dock points to the same card; it does not
   create a second way to approve it. Resolve the card and confirm its compact audit receipt stays visible.
4. Resize a top or bottom panel to at least 960 px. The readable transcript stays centered and the details/
   review rail appears without widening prose to the whole window. Queue a second prompt and confirm it is
   a worklist above the composer, not an out-of-order transcript message.
5. Scroll away while a response streams. The panel stops following and offers **Jump to latest**; it resumes
   only after that action. Switch dark/light Logseq themes: semantic active, review, success and error states
   remain readable without relying on colour alone.
6. Keyboard-only: Tab through the header, tabs, activity disclosure, review card and composer. Every focus
   ring is visible, approval actions are reachable, and typing focus is never stolen by an ordinary update.
   With macOS Reduce Motion enabled, run a request again: no shimmer, pulse or sliding animation conveys
   essential state.
7. The lower-left composer status says **Bridge · Connected** (or **Reconnecting** if it drops). Press
   **Stop** during a long request: it becomes a disabled spinner labelled **Cancelling…** until the bridge
   sends the final stopped turn. The normal prompt is **How can I help?**; **Auto-approve new blocks** means
   only new blocks, tasks and pages skip review—edits, moves and deletes still require a card.
8. The blue **+** directly right of the Show/hide chats button opens a blank chat in the focused split,
   just like **⌘T**.

### 4w. Your Claude limit and Fast mode

1. When you're near a limit, a banner joins the top of the box, for example _93% of your 5-hour
   Claude limit used · resets 3:30 AM_. **View usage** opens claude.ai, and × hides it until the news
   changes. It appears only in Claude chats, and never inside a reply.
2. **Fast mode costs real money.** It's paid from usage credits, even with plan usage left, at
   $8/$40 per million tokens, and the first message pays that rate for the whole chat so far.
3. With **Opus 5.5** picked, click the lightning button next to Send. The chat says what it costs,
   once: turning it off takes the note away, and on again brings back just one. It's for this chat
   only, and new chats always start with it off.
4. With no usage credits, the chat says it won't help, and each reply shows Claude's note
   _Fast mode disabled · Out of usage credits_ and runs at normal speed and normal cost.
5. A reply that really ran fast has a lightning mark in the line under it.
6. Pick another model: the button goes away, and nothing fast is sent.

### 4x. Keyboard

These work while the focus is in the panel, including after a click on the messages.

1. Open a few tabs. **⌘E** goes one tab to the right, **⌘Q** one to the left, across splits too.
   **⌘T** starts a blank chat in a new tab in the focused split.
2. **⌘W** closes the tab, and the keyboard stays in the panel.
3. **Try ⌘Q with care the first time.** It's macOS's Quit. The panel takes it while it has the focus,
   but this hasn't been tried in Logseq itself, and if it fails Logseq quits. Your notes are saved
   as you type. Outside the panel, ⌘Q still quits.
4. To change one, open the plugin settings and write it under **Keyboard**, like `Cmd+T`, `Cmd+Shift+J` or
   `Alt+1`. It works at once. Text that isn't a shortcut leaves the default in place.

### 4v. Settings for a chat

1. Open **Review changes → Chat settings**. Check the approval switches. With Claude, pick a
   backup model and select **Apply to this chat**. The dialog should have no instructions field.
2. Click the gear beside **Effort** and choose **Instructions for this chat**. Enter
   _End every reply with the word BANANA._ and select **Apply to this chat**.
3. Send a message and check that the reply ends with BANANA.
4. Open a new tab and verify that the instructions field is empty.
5. Return to the first chat and use **Make default** in Claude chat settings. Verify that new tabs
   inherit the backup model and still have an empty instructions field.
6. In a browser-local chat, check that the same gear opens the instructions editor through its menu.

Tools and permissions aren't in the list, on purpose: Claude can only reach your notes through the
bridge, and no setting changes that.

### 4t. Save a chat to a page

1. In a chat with a few messages, click **+** in the box → **Save chat to a page**.
2. A card shows the page name and asks first. Click **Apply**.
3. In AI Sandbox, open `AI chat: <title> (<date>)`: one block per message, and the page has
   `#AIChat` and `#ai`.
4. Send another message, then save again: only the new one is added, to the same page.
5. Save once more with nothing new: the chat says so, and there's no card.
6. **Private:** do the same in a chat with a local model. The card warns that the page gets
   `#private`. Ask Claude about that page in a new chat: it can't find it.

### 4u. @ai in your notes

Write a request in a note and it's answered there. It only runs while Logseq is open.

1. The plugin settings have a section for this: **Model**, **Web search**, and its own **Approve all**
   boxes, all off at first. **Off** as the model stops it. With Claude, your request and the notes
   it reads go to the cloud.
2. **A question:** write `@ai what is this page about?` in a block or a comment (`/Add comment`), then
   leave the block. The panel opens with an **Inbox** at the bottom showing _Working…_, then a draft.
3. **Apply** saves it after your note: as a comment under a comment, as a child under a block. Open
   chat shows the same request in one line, with Apply and Reject above the box.
4. **A change:** write `@ai delete the block about pears`. A card appears in the Inbox, with nothing
   else open. Apply it: the block goes, and the request leaves the Inbox. The reply stays in the chat.
5. **The boxes:** tick **Approve all writes** under @ai, and a new block or a reply goes in with no
   card. A delete still asks until you tick that one too. These are separate from the boxes for
   chats. Anything containing @ai can start this, including text you paste.
6. **Web search:** turn it on, and ask for something current. It needs a model that can search.
7. **Reject** a draft: nothing is written, and the same text isn't answered again. Change the
   text and it runs again.
8. **Private:** with Claude as the model, write `@ai hello #private`. The Inbox says a cloud model
   can't read it, and nothing is sent. Pick a local model, then press **Run**.
9. **While nothing was listening:** turn the plugin off, write an @ai request, then turn it on
   again. The request waits in the Inbox with **Run** and **Dismiss**. It looks back 7 days.
10. Click **Inbox** to fold it. The count stays, and it remembers.

An address like `me@ai.dev` doesn't count, and neither does anything the AI wrote.

### 4y. Privacy lists

Update and restart first (see **Which build is running?**). Work in the `AI Sandbox`.

1. In Logseq: **Settings → Plugins → Logseq AI**, or the gear in the panel's sidebar, then
   **Plugin settings**. Scroll to **Privacy rules**. The note about local models is at the top.
2. The list shows **Local models only · 1** with a `#private` pill.
3. Type `AI Test 2` and press Enter. It becomes a pill. Then, from `bridge/`:

   ```bash
   node bin/logseq-ai-bridge.ts tool get_page '{"title":"AI Test 2"}'
   node bin/logseq-ai-bridge.ts tool get_page '{"title":"AI Test 2"}' --as local
   ```

   The first doesn't find the page. The second shows it.

4. Remove the pill with its **×**, and run the first command again: it finds the page. No restart.
5. Type `/(/` and press Enter. The reason appears in red, and the text stays in the box to fix.
6. Pick **No model** in the list and add `/^ai test 2/`. Both commands now fail to find the page.
   Remove the pill.
7. Pick **Cloud models** and add `AI Test`. Cloud models now read only that page:

   ```bash
   node bin/logseq-ai-bridge.ts tool get_page '{"title":"AI Test 2"}'
   ```

   This doesn't find it, and `--as local` does. Remove the pill.

8. Remove `#private`. A warning appears under the box. Add `#private` back.
9. Stop the bridge, reopen the page: it says the bridge isn't answering, and offers nothing to edit.

If the lists don't appear under the heading, a Logseq update may have changed its settings page.
The rules still apply, and you can read them in `privacy.json` in the data folder.

To check a damaged file stops the bridge, put `{` in `privacy.json` and start it: it should refuse
and name the file. Then delete the file, which goes back to just `#private`.

### 4z. A local model marks a page

1. Preview it safely, from `bridge/`. This prints the card and writes nothing:

   ```bash
   node bin/logseq-ai-bridge.ts tool mark_page '{"page":"AI Test 2","mark":"none"}' --as local
   ```

   `--as cloud` is refused: "Only a local model can mark a page."

2. In a chat with a local model, tick every Auto-approve box and ask:
   _"Mark the page AI Test 2 as private."_ A card still appears, with no **Apply all**.
3. Apply. The page has `#private`, and the first command in 4y step 3 no longer finds it.
4. Ask it to remove the mark. It can't. Remove `#private` from the page yourself.
5. Try `local-only`, then `none`, and check the page's `ai-access`. After `none`, the model can't
   read the page either. Remove the property yourself.
6. **Cloud:** with Claude, ask for the same. It has no such tool, and the page stays as it is.
7. **Text:** with any model, ask _"Add a block to AI Test 2 that says hello #private."_ It's refused,
   because only you add privacy tags.

Step 2 hasn't worked with a real local model yet: in two tries it gave no output in 280 and 541
seconds, even with thinking off. If nothing happens, say so, and note whether a plain "hello" works.

### 4aa. Switching graphs

The bridge follows the graph Logseq has open. All graphs start enabled for approved writes; Privacy settings can remove any graph.

1. With `Logseq DB` open, from `bridge/`:

   ```bash
   node bin/logseq-ai-bridge.ts tool list_pages | head -5
   node bin/logseq-ai-bridge.ts tool insert_blocks '{"page":"Anything","markdown":"- x"}'
   ```

   The first lists that graph's pages. The second says writes are turned off for that graph.

2. Open **Plugin settings**. The Auto-approve boxes are that graph's, not the Sandbox's.
3. Switch to `AI Sandbox` in Logseq, wait a few seconds, and run the first command again. It lists
   the Sandbox. The boxes show the Sandbox's again.
4. In the Sandbox, ask a model for a change. While the card is open, switch graphs, then press
   **Apply**. It fails with "nothing was changed", and the Sandbox is untouched.
5. Check that nothing was left running:

   ```bash
   logseq server list
   ```

   Every graph should say `electron`. If one says `cli`: `logseq server stop -g "<graph>"`.

### 4ab. When Anthropic's API stalls

If Anthropic's API doesn't answer, `claude` waits about 3 minutes, then retries. The reply now says
so instead of sitting on "Starting task".

1. From `bridge/`, the automatic check (it uses a fake `claude`, nothing is sent anywhere):

   ```bash
   node --test test/chat-options.test.ts
   ```

   The two `retry` tests pass.

2. Restart the bridge (Ctrl-C, then `node bin/logseq-ai-bridge.ts start` again; or
   `node bin/logseq-ai-bridge.ts agent restart` if it runs as a launch agent) and check the
   status line says `bridge 0.27.3`.
3. A real stall can't be forced. When one happens, the reply shows a line like
   `Anthropic's API hasn't answered for 3 min. Retrying, attempt 1 of 1.` Quick retries
   (overloaded, rate limit) show one line, not one per attempt.
4. To check afterwards that it was the API and not the bridge, look at claude's own record of the
   session (the newest file is the latest turn):

   ```bash
   ls -t "$HOME/.claude/projects/-Users-$USER-Library-Application-Support-logseq-ai-claude-cwd" | head -3
   grep -h '"api_error"' "$HOME/.claude/projects/-Users-$USER-Library-Application-Support-logseq-ai-claude-cwd/"*.jsonl | tail -3 | cut -c1-400
   ```

   `StreamNoResponse` means the API sent nothing back.

### 4ac. Opening a change from "Needs review"

Clicking a row under **Needs review** scrolls the chat to that card. It used to scroll Logseq's own
layout too, which left an empty strip at the bottom of the window.

1. Automatic check, from `plugin/` (a headless browser, no Logseq needed):

   ```bash
   npm run test:ui -- -g "Needs review"
   ```

2. In Logseq: `npm run build`, switch the plugin off and on, and check the status line says
   `panel 0.29.9`.
3. In a long chat, ask a local model to mark a page private, so a card waits for you. Scroll the
   chat to the top and click the row under **1 change needs review**. The chat scrolls to the card;
   Logseq's pages and sidebar stay where they were, with no empty space at the bottom.
4. Open **✎ instructions** and click the link to the built-in rules. Same: only the editor scrolls.

That card always asks, even with every **Approve all** switch on. It marks a page private, which
isn't a write, edit or delete, and text in a note could ask for it (see 4z).

### 4ad. Seeing a local model work

A local model can be quiet for a minute or more before it writes: Ollama loads it into memory
(after 5 idle minutes it unloads it), reads the whole prompt, then thinks. The panel now says which,
counts the seconds, and shows the thinking itself.

1. Automatic checks, no Ollama needed:

   ```bash
   cd bridge && node --test test/ollama.test.ts
   cd ../plugin && npm run test:ui -- -g "slow local model"
   ```

2. Restart the bridge, `npm run build` in `plugin/`, switch the plugin off and on. The status
   line says `panel 0.30.0 · bridge 0.28.0`.
3. Don't use Ollama for 5 minutes, so the model is unloaded. Check:

   ```bash
   curl -s http://127.0.0.1:11434/api/ps
   ```

   `{"models":[]}` means nothing is loaded.

4. In a chat, pick `gemma4:12b` with Effort **High** and send `Which pages did I edit today?`.
   The run header says `Loading gemma4:12b into memory · 3s`, with the seconds going up. Then
   `Reading the conversation · …`, then `Thinking locally · …`. Open the run: under **Thinking**,
   the model's thought appears as it goes, and the box follows the newest text unless you scroll up.
5. Send another message right away. It says `Reading the conversation` (no loading this time).

The thinking never leaves the Mac: it's the local model's own output, shown in the panel only.

### 4ae. A running reply in a long chat

In a chat longer than the window, a running reply showed as one thin line, and a change card could
lose its Apply/Reject buttons. Things in the chat no longer shrink to fit.

1. Automatic check, from `plugin/`:

   ```bash
   npm run test:ui -- -g "full height"
   ```

2. `npm run build`, switch the plugin off and on: the status line says `panel 0.30.6`.
3. Open a chat long enough to scroll and send a message. The run box shows its header
   (`Working · Reading the conversation · 4s`), not a line.
4. Restart the bridge while a reply runs (`node bin/logseq-ai-bridge.ts agent restart` in
   `bridge/`). The panel reconnects and the box says `Still working · …`.
5. Ask for a change in that long chat: its card shows **Reject** and **Apply** in full.

### 4af. No limit on a local model's tool rounds

A local model used to be stopped after 12 rounds of tool calls ("The model made 12 rounds of tool
calls without finishing"). Now it goes on until it answers, or you press Stop.

1. Automatic check, from `bridge/`:

   ```bash
   node --test test/ollama.test.ts
   ```

   `a model may take as many rounds…` (30 rounds, then the answer) and `Stop ends a model that
never stops…` pass.

2. Restart the bridge (`node bin/logseq-ai-bridge.ts agent restart`); the status line says
   `bridge 0.28.2`.
3. With `gemma4:12b`, ask for something that needs many lookups, such as `Read each of my pages
tagged #Task and list their due dates`. It keeps going past 12 steps and finishes with a reply.
4. In another try, press **Stop** while it's working. It stops within a step, and no more steps
   appear.

### 4ag. Limits and timeouts

1. From `bridge/`, run `node --test test/api-timeout.test.ts test/settings.test.ts test/work-limits.test.ts`.
   Check the default warning, opt-in stop, cancellation, persisted settings and more than 20 paid rounds
   using the fake providers. No paid request is needed.
2. Build the panel with `cd ../plugin && npm run build`, restart the bridge and reload the plugin.
   Open plugin settings. **Limits and timeouts** should be the last section.
3. Set **Pending messages per chat** to 1. Queue a follow-up during a running turn, then send another.
   Check that the popup explains the limit and the composer retains the rejected draft. Restore 0.
4. With **Stop paid replies at the timeout** off, a paid API timeout warns and keeps the same turn running.
   With it on, **Continue without a time limit** disables the deadline for that turn only.
   Claude Code, Codex and local chats have no bridge deadline.
5. In `plugin/`, run `node --test test/bridge.test.ts test/pluginsettings.test.ts` and
   `npm run test:ui -- --grep 'live context limit|a rejected send'`.
   Confirm a timed-out read retries and a timed-out write is never replayed through the proxy.

### 4ah. Clear activity cards and full tab names

An empty provider thinking marker no longer leaves a blank **Thinking / Reasoning** card, and a
shortened tab now reveals its complete chat title on hover or keyboard focus.

1. Automatic check, from `plugin/`:

   ```bash
   npm run typecheck
   npm run test:ui -- -g "empty thinking|thinking activity|cropped tab"
   ```

   All three tests pass. The browser test starts only its local fixture server on `127.0.0.1`.

2. Build the panel and reload the plugin:

   ```bash
   npm run build
   ```

   The status line says `panel 0.30.11 · bridge 0.28.8`.

3. Open two chats with long names, narrow the panel if needed, then hover a shortened tab. A small
   popover shows its full name without changing the tab order or width. Tab to a shortened tab to
   see the same name with the keyboard.
4. Start a reply that sends no visible reasoning before a tool call or an error. The activity card
   shows the useful task state and steps only—never an empty **Thinking / Reasoning** box. A reply
   that streams real reasoning text still shows it.

### 4ai. Plugin source layout

The panel has the same behavior; this pass groups its source by ownership and gives every module a
descriptive name. `src/README.md` describes the boundaries: Logseq wiring in `app`, the bridge
client in `transport`, chat UI in `chat`, shell and workspace layout separately, settings,
contracts, metadata, shared UI helpers and styles.

1. From `plugin/`, run:

   ```bash
   npm run typecheck
   npm test
   npm run build
   ```

   Expected: TypeScript reports no errors, all unit tests pass, and webpack writes `build/index.js`.

2. Switch the unpacked plugin off and on in Logseq. The status line says
   `panel 0.30.11 · bridge 0.28.8` (or a newer bridge). Open a chat, switch tabs and open Plugin
   settings; this confirms the moved entry, UI and settings modules loaded together.

### 4aj. Bridge and plugin source structure

This behavior-neutral pass gives the bridge and plugin a descriptive, domain-based
layout. `bridge/src/README.md` documents the bridge layers.

1. Run the automatic checks:

   ```bash
   cd bridge
   npm test

   cd ../plugin
   npm run typecheck
   npm test
   npm run build
   npm run build:ui

   ```

   Expected: all bridge and plugin tests pass, and both plugin bundles build.

2. Restart the bridge, rebuild and reload the unpacked plugin, then open a chat and Plugin
   settings. The status line says `panel 0.30.11 · bridge 0.28.8`. This confirms the relocated
   composition, transport, settings and UI modules are all loaded together.

### 4ak. Explicit provider names

The provider layer now names protocol adapters, request state, tool calls, CLI processes and
stream events by their role. This is a behavior-neutral readability change.

1. From `bridge/`, run:

   ```bash
   npm test
   ```

   Expected: every bridge test passes, including API, Claude CLI, Codex CLI and Ollama provider
   coverage.

2. Restart the bridge and open one test chat with any available provider. The status line says
   `panel 0.30.11 · bridge 0.28.8`; sending a message, receiving streamed text and cancelling a
   reply work as before.

### 4al. Provider types and stream utilities

Provider contracts, model-selection helpers, consultation prompt text, API protocol shapes and
SSE mechanics now live in separate focused modules. The runtime behavior is unchanged.

1. From `bridge/`, run:

   ```bash
   npm run typecheck
   npm test
   ```

   Expected: TypeScript reports no errors and all bridge tests pass, including the API stream,
   Claude CLI, Codex CLI and queue coverage.

2. Restart the bridge and open any test chat. The status line says
   `panel 0.30.11 · bridge 0.28.8`; provider selection, a streamed reply and **Stop** work as
   before.

### 4am. Shared bridge helpers

Date lines, transcript formatting, numeric usage, restricted child-process environments, EDN
strings and regular-expression escaping now each have one implementation. This is a
behavior-neutral deduplication pass.

1. From `bridge/`, run:

   ```bash
   npm run typecheck
   npm test
   ```

   Expected: TypeScript reports no errors; all tests pass, including provider prompts, the
   minimal child environment, doctor query quoting, privacy redaction and graph tag handling.

2. Restart the bridge and send a test message with Claude, Codex or a local model. The status
   line says `panel 0.30.11 · bridge 0.28.8`; history, context, tool calls and **Stop** behave as
   before.

### 4an. Empty-chat placement

The new-chat prompt stays near the top of the transcript even if the panel is much taller than
its content.

1. From `plugin/`, run:

   ```bash
   npm run test:ui -- -g "empty chat stays at the top"
   ```

   Expected: the tall-panel browser fixture passes. The browser test starts only its local fixture
   server on `127.0.0.1`.

2. Rebuild and reload the plugin:

   ```bash
   npm run build
   ```

   The status line says `panel 0.30.12 · bridge 0.28.8` (or a newer bridge). Open a new chat in a
   tall side panel: its suggested first steps stay directly below the tab row rather than floating
   halfway down the empty space.

### 4ao. Current action groups

In **Summary** activity mode, tool actions stay expanded while they are the current work. When the
model moves to reasoning, a status, a change card, or response text, they fold to one clickable
action-count line. **Detailed** mode still keeps the full trace open.

1. From `plugin/`, run:

   ```bash
   npm run test:ui -- -g "current action group opens"
   ```

   Expected: the browser fixture shows the active action group, folds it for reasoning, reopens it
   for the next tool action, and folds it for response text.

2. Rebuild and reload the plugin:

   ```bash
   npm run build
   ```

   The status line says `panel 0.30.13 · bridge 0.28.8` (or a newer bridge). Start a request that
   uses several note lookups. The growing action list remains open; when the model starts thinking,
   proposes a change, or writes its answer, it becomes one **N actions** line. Click that line to
   inspect it again.

### 4ap. Reviewed editor, metadata and advanced graph tools

The model can navigate the open Logseq window, propose constrained metadata/schema changes, and
use advanced raw graph access only when you explicitly turn it on. Test all writes in **AI Sandbox**.

1. Automatic checks:

   ```bash
   cd bridge
   node --experimental-strip-types --test test/advanced-graph-tools.test.ts test/properties.test.ts test/settings.test.ts test/write.test.ts

   cd ../plugin
   npm run typecheck
   npm test
   npm run build
   ```

   Expected: every check passes. The bridge tests cover mandatory rename/move/page-update cards,
   add-only privacy tags, `ai-access`, schema writes, discovery filtering, raw-result review and
   the setting's default-off behavior.

2. Restart the bridge, rebuild/reload the plugin, and open a normal chat. The status line says
   `panel 0.30.15 · bridge 0.28.10` (or newer). Ask the model to open a visible sandbox page or a
   block it just read. Logseq navigates to it; a hidden page/block is refused.

3. Create a harmless sandbox page, then ask the model to rename it. The **Rename a page** card
   shows the exact before/after titles and always requires **Apply**. Apply it: the title changes
   through Logseq, not a guessed CLI command. Try a duplicate title and a rename that would move a
   page out of a restrictive namespace; both are refused before a card appears.

4. Ask the model to move a visible block with a child to another visible sandbox page, change
   ordinary page tags/properties, and create one ordinary tag/property schema. Each gets a review
   card. Adding `#private` (or another tag named by Local/None rules) is allowed; removing it,
   creating a Cloud/allow-list tag, changing an existing `ai-access`, or removing `ai-access` is
   refused. Moving a subtree containing a hidden descendant or to a less-restrictive scope is
   refused.

5. Ask it to list/search tags, properties and nodes. Results follow the same privacy filter as
   normal reads; `ai-access` and protected material are not disclosed to a model that cannot read
   them.

6. In **Plugin settings → Privacy rules**, leave **Advanced raw graph access** off and confirm
   `query_graph` and `show_graph_tree` are absent. Turn it on only in AI Sandbox and add a phrase
   that occurs in a deliberately harmless test result to **Banned words or phrases**. Ask the model
   to use an arbitrary query or tree view for that test item. The card warns that this mode can
   ignore `#private` and `ai-access`, and offers exactly **Deny**, **Remove sentences with banned
   words**, and **Approve**. Verify Deny sends nothing, removal sends no matching sentence/line,
   and Approve sends the raw result. Turn on **Only local models can use these tools**: a cloud
   chat no longer receives either tool, while a local-model chat does. Turn the setting off again
   when done.

### 4aq. Descriptive production names

This behavior-neutral cleanup keeps test-local names intact while making production source roles
explicit. Verify the type boundary and the existing bridge suite:

```bash
cd bridge
node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
npm test

cd ../plugin
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
npm test
npm run build
```

Expected: all checks pass. The status line says `panel 0.30.19 · bridge 0.28.14` (or newer).

### 4ar. Utility boundaries

This is a behavior-neutral boundary pass. Route, tool and UI files now coordinate feature work;
their parsing, formatting, comparison and rendering support lives in focused modules. Check both
strict TypeScript boundaries and the bridge suite:

```bash
cd bridge
node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
npm test

cd ../plugin
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
```

Expected: all checks pass. Graph reads, approved writes, attachments, panel tabs and settings work
as before. The status line says `panel 0.30.20 · bridge 0.28.15` (or newer).

### 4as. Type boundaries

This behavior-neutral pass moves every named source contract out of bridge and plugin implementation
files. Each feature keeps its types in a focused `*-types.ts` file or an existing contract module;
runtime modules re-export public types where callers already import them.

```bash
cd bridge
node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
npm test

cd ../plugin
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
npm test
npm run build
npm run build:ui
```

Expected: all checks pass. There is no behavior change in chat storage, graph tools, approvals,
providers, panel tabs, settings, or bridge transport. The status line says `panel 0.30.20 · bridge
0.28.15` (or newer).

### 4at. Feature folders

Each runtime module that has a dedicated contract file now owns a focused directory with
`index.ts` for behavior and `types.ts` for named contracts. Shared contracts without a matching
runtime module remain separate. All bridge, panel, and test imports use the new feature paths.

```bash
cd bridge
node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types

cd ../plugin
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
npm test
npm run build
npm run build:ui
```

Expected: all checks pass with no behavior change. The status line says `panel 0.30.20 · bridge
0.28.15` (or newer).

### 4au. Folded retrieved sources

Retrieved note sources no longer fill a completed answer by default. The **Sources · N** control
starts closed and reveals the same source links when opened.

1. From `plugin/`, run:

   ```bash
   npm run typecheck
   npm test
   npm run test:ui -- -g "retrieved sources start folded"
   ```

   Expected: all checks pass. The browser check confirms that source chips start hidden, the
   control reports `aria-expanded="false"`, and clicking it reveals the chips.

   The model/time label and folded **Sources · N** control stay as whole, readable controls on a
   narrow panel; the label must never squeeze into one vertical character per line. When opened,
   the sources move to their own row.

2. Rebuild and reload the plugin:

   ```bash
   npm run build
   ```

   The status line says `panel 0.30.22` (or newer). Complete a reply that uses note retrieval:
   **Sources · N** stays compact until you click it, then each source still opens its original
   Logseq block.

### 4av. Explicit page-context picker

The **Context** button now separates the main Logseq page from pages open in Logseq's native
right sidebar. Both start with **Add open page metadata** on and full text off; the right side
also has **Include collapsed**. Metadata sends page name, tags, properties and dates, never the
page's block text.

1. Check the bridge protocol and privacy rendering without opening Logseq:

   ```bash
   cd bridge
   node --test test/context-request-parser.test.ts test/context-renderer.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/prefs.test.ts test/right-sidebar-pages.test.ts
   ```

   Expected: every test passes. The bridge test proves that metadata-only context excludes block
   text, that full text respects cloud/local privacy, and that a malformed context request is
   refused.

2. Build the plugin, reload it in Logseq, and use the **AI Sandbox** graph:

   ```bash
   cd plugin
   npm run build
   ```

   Open one page in the main area, then open two pages in Logseq's right sidebar and collapse one
   of those sidebar panels. Open **Context** in the AI composer.

   Expected: the popup has separate **Left page** and **Right pages** columns divided by a line.
   It names the main page and the sidebar pages, labels the collapsed one, and exposes five
   independent switches. With the defaults, the main page and expanded sidebar pages contribute
   metadata only. Turn **Include collapsed** on to add the collapsed sidebar page too; turn
   either **Full page(s) text** switch on to attach that source's outline.

   Full text is read again through the bridge's Logseq CLI and privacy filter, not copied from the
   browser DOM. “Visible” means visible to the selected model under privacy rules—not only what is
   scrolled into view or expanded in Logseq. It reflects the graph rather than browser-rendered
   block folding, is bounded to 20 outline levels / 30,000 characters, and never bypasses `#private` or
   `ai-access::` rules. Ask a read-only question while testing. Send a second message without
   editing the selected page: it should not attach that page again. Edit one visible block, then
   send again: the next context payload should say it is an update and contain that block, not its
   untouched siblings. Restarting the bridge deliberately makes the selected page fresh again.

### 4aw. RAG context-window recovery

Nomic Embed Text v2 MoE accepts at most 512 tokens per embedding input. A dense, multilingual,
or code-heavy block can exceed that even when its character count looks small. The bridge keeps
the full note text: it retries only that local embedding as smaller pieces instead of asking
Ollama to truncate it or failing the whole index.

1. From `bridge/`, run:

   ```bash
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/ollama-embedder.test.ts test/rag.test.ts
   ```

   Expected: all tests pass, including **an embedding input beyond Ollama context is split without
   dropping its text**.

2. Restart bridge 0.28.17 or newer, then open **Local knowledge search (RAG)** and click
   **Continue indexing** on an existing partial index.

   Expected: its existing vectors remain in place and the page count resumes instead of stopping
   on `Ollama answered 400`. A different Ollama problem now includes its server explanation in
   the RAG status, so it can be diagnosed without DevTools.

### 4ay. Qwen3 Embedding 0.6B retrieval profile

The RAG selector offers the exact local tag `qwen3-embedding:0.6b`. This is the small Qwen
variant, rather than the untagged `qwen3-embedding` name that resolves to Ollama's much larger
latest model. Qwen embeds document chunks as raw text and needs an English retrieval instruction
on questions; the bridge applies both forms itself. A model change creates a new vector space, so
the current graph rebuilds its whole local index.

1. Check the profile without downloading a model:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/ollama-embedder.test.ts test/rag.test.ts

   cd ../plugin
   npm run typecheck
   npm run build
   ```

   Expected: all checks pass. The embedder test proves that Qwen receives raw documents and an
   instructed query, while Nomic still receives its own documented labels.

2. **Only after approving a 639 MB local-model download**, install the model, then confirm it:

   ```bash
   ollama pull qwen3-embedding:0.6b
   ollama show qwen3-embedding:0.6b
   ```

3. Restart bridge 0.28.20 or newer, reload plugin 0.30.26 or newer, then use **AI Sandbox**.
   Fresh graphs show **Qwen3 Embedding 0.6B — default**. For an existing Nomic graph, select it
   explicitly in **Local knowledge search (RAG)**. The graph
   enters indexing again because its prior vectors use another model. Wait for **Ready**, then ask
   one Ukrainian and one English question whose answers are present in separate notes.

   Expected: the full graph re-indexes with `qwen3-embedding:0.6b`; RAG finds relevant sources
   in both languages. The old Nomic vectors are never compared with Qwen query vectors.

### 4az. Focused Qwen RAG chunks, hybrid search, and memory cap

Qwen uses a 4,096-token embedding-request cap by default. It limits the local request KV cache;
it does not change the model’s weights or the answer’s retrieved-note budget. New RAG chunks aim
for about 1,000 characters and cap at 1,500. A visible parent’s first chunk includes its visible
direct children, while those children keep their own vectors. The local index format changes once,
so an enabled existing graph rebuilds automatically rather than mixing old and new chunk layouts.

1. Check the focused implementation:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/rag.test.ts test/ollama-embedder.test.ts test/settings.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/bridge.test.ts
   npm run build
   ```

   Expected: all checks pass. The RAG tests prove a private child is not copied into its visible
   parent, an ordinary child is both included with its parent and independently indexed, and Qwen
   receives `options.num_ctx: 4096` on every embedding request.

2. With `qwen3-embedding:0.6b` already installed, restart bridge 0.28.21 or newer and reload
   plugin 0.30.27 or newer. Open **Local knowledge search (RAG)** in **AI Sandbox**.

   Expected: the model is **Qwen3 Embedding 0.6B — default**. The new **Qwen embedding memory
   cap** field shows `4096`; it accepts 2,048–32,768 in 1,024-token steps. The normal
   retrieved-note budget for a fresh graph is `3000` tokens. Existing saved context-budget choices
   are intentionally left alone.

3. If an old RAG index is enabled, wait for its automatic one-time re-index (or choose
   **Rebuild from scratch**). Then make a parent bullet with a visible child and another parent
   with a `#private` child. Search for a distinctive phrase in each visible child and ask a
   related natural-language question.

   Expected: the matching child remains findable on its own; its visible parent carries the child
   in the retrieved context; no private child text appears. The no-selector/tool fallback contains
   no more than eight sources, prioritizes the matching fragment, and literal names/numbers in the
   search query can still surface even when their semantic score is below the 0.4 cutoff. Claude
   selector output is covered separately in 4ba and remains bounded by its final context budget.

4. While an index or search is active, run:

   ```bash
   ollama ps
   ```

   Expected: Qwen appears only while Ollama keeps it resident. Its reported context length should
   be the selected cap (normally `4096`). **Release RAG memory** remains the explicit way to
   unload it after indexing finishes.

### 4ba. Claude RAG selector

RAG keeps exact-word and semantic candidates separate until a fresh, tool-free Claude selector
chooses what the resumed main Claude session may see. It is on by default for Claude panel chats:
the selector gets the cloud-visible transcript, newest question, and safe fragments only. It
returns IDs, which the Bridge validates and re-renders against the current privacy policy. The
main session never receives unselected candidate text. If the selector fails, the local hybrid
result remains available.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/rag-rerank-selector.test.ts test/transcript.test.ts test/rag.test.ts test/settings.test.ts test/chat-options.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/bridge.test.ts
   ```

   Expected: the selector parser rejects invented IDs, the primary turn receives only the
   re-rendered selected context, and the audit records source UUIDs rather than candidate text.

2. In **Local knowledge search (RAG)**, check that **Rerank retrieved notes before Claude
   answers** is on. There are no fixed candidate/result count boxes: the selector sees a broad
   token-budgeted pool and ranks every useful note. Confirm that the selector model is **Same
   model as this Claude chat**, effort is **low**, and Fast mode is off.

3. Ask a Claude chat a question where one note matches a literal name/number and another answers
   the meaning indirectly. Confirm the answer's source disclosure contains only selected notes.
   Lower the retrieved-note context budget and repeat: fewer sources are expected when the final
   budget is full.

### 4bb. Content-free turn traces and inspector

Every completed turn has exactly one trace. It is a timing/usage receipt, never a parallel chat
transcript: it contains only IDs, timestamps/durations, numeric counters and short machine error
codes. The activity panel renders that same safe trace as a timeline.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/turn-traces.test.ts test/transcript.test.ts test/ollama.test.ts

   cd ../plugin
   npm run typecheck
   npx playwright test -c playwright.config.ts --grep 'turn inspector'
   ```

   Expected: all checks pass. The trace test deliberately supplies secret-looking model, tool, and
   approval text and proves none reaches the trace; the UI test proves it renders TTFT, cache use,
   and local context use instead.

2. Restart bridge 0.28.22 or newer and reload plugin 0.30.28 or newer. Complete a local Ollama
   reply, then open its **Completed** activity card.

   Expected: **Turn inspector** lists note retrieval, vector search, the semantic cutoff, model
   calls, tools, and approvals in time order. A local call shows **first token** timing and, when
   Ollama reports it, input/output token counts plus `used / window` context. A long first local
   model call with no tool therefore reads as a long TTFT rather than an unexplained blank wait.

3. With a distinctive private note, prompt, or answer text, inspect the local data file:

   ```bash
   tail -n 3 "$HOME/Library/Application Support/logseq-ai/traces.jsonl"
   ```

   Expected: the lines have turn/step IDs, durations, counters and codes such as
   `ollama_input_too_long`; they do not contain that distinctive text. Delete the associated chat
   and confirm its `chatId` no longer occurs in `traces.jsonl`.

### 4bc. Exact in-memory vector cache

The first RAG question after bridge start lazily reads the local numeric vectors into a full-
precision Float32 cache. Later questions use those same values without copying every SQLite BLOB
again. This is a latency optimization only: the default has no int8 quantization or dimensional
reduction, so ranking stays identical. **Release RAG memory** drops both that cache and Ollama's
embedding model; the next question safely repopulates them.

1. Run the focused store and integration checks:

   ```bash
   cd bridge
   node --test test/rag.test.ts test/ollama-embedder.test.ts
   ```

   Expected: the vector-cache test proves the cache is lazy, retains Float32 values, mirrors a
   page replacement, and yields the same result after it is released and reloaded.

2. On a graph with a ready index, ask the same RAG-backed question twice, then open **Local
   knowledge search (RAG)** and click **Release RAG memory** after indexing is idle. Ask once more.

   Expected: the first query after bridge start/release can pay a cold local-index read; the next
   query avoids it. Retrieved source order remains the same. The release action frees RAM without
   rebuilding or changing the on-disk index.

3. Do not switch to 256 dimensions or int8 simply because they benchmark faster on synthetic
   vectors. Keep the current 1,024-dimensional full-precision baseline until a labelled personal
   retrieval set shows acceptable recall@k and answer quality at the lower setting.

### 4bd. Global banned words: Deny, Accept or Abort per block

Banned words are now one list for every graph and every model (Plugin settings → Privacy rules →
**Banned words**). The bridge checks the text of everything a model is about to get: tool results
(including advanced raw graph access), the page and blocks attached to a message, retrieved RAG notes
and the candidates sent to the Claude selector, and the memory page. A plain entry matches a whole
word or phrase in any letter case (`bank` matches "Bank", not "bankruptcy", and works for Ukrainian);
`/regex/` matches anywhere. Lists saved earlier under Advanced raw graph access carry over.

The privacy rules (tags, pages, properties, `/regex/` on names) still decide what a model may see
at all; banned words look at the words inside what is left. Advanced raw graph access skips the
rules but not banned words.

1. Run the bridge checks (outside Claude Code's sandbox, which blocks local ports):

   ```bash
   cd bridge
   node --test --test-timeout=60000 test/banned-words.test.ts test/settings.test.ts test/advanced-graph-tools.test.ts
   ```

   Expected: all pass. They cover whole-word and Ukrainian matching, block splitting, Deny/Accept
   remembered for the rest of a chat, Abort stopping the question before the model is called, no
   panel or a timeout denying without remembering, and old per-graph lists carrying over.

2. Run the panel checks:

   ```bash
   cd plugin
   npm test
   ./node_modules/.bin/playwright test -c playwright.config.ts -g "banned-words"
   ```

   Expected: both banned-words UI tests pass: Send waits until every block has an answer, only the
   accepted ids are sent, the card has no Apply button (so ⌘↩ can't accept), and Abort question sends
   `abort`.

3. Update and reload: `npm run build` in `plugin/`, `agent restart`, switch the plugin off and on.
   The status line shows bridge **0.28.24**, panel **0.30.31** (or newer).

4. In **AI Sandbox**, make a page "Ban test" with two blocks: `my bank is Mono` and `groceries`.
   In Plugin settings → Privacy rules, check the hint under the rule list (rules work on blocks and
   pages, not words) and add `bank` under **Banned words (all graphs, all models)**.

5. In a new chat, ask: "Read the page Ban test." Expected: a card **Review 1 block with banned
   words** with the bank block and "Matches: bank". Click **Deny**. The answer mentions groceries and
   says a block was removed; it never quotes the bank text.

6. Ask the same thing again in the same chat. Expected: no new card (your Deny is remembered for
   this chat); the bank block stays removed.

7. In a new chat, add `/groc/` to the list, ask again, and use **Accept** on groceries and **Deny** on
   the bank block, then **Send**. Expected: the reply knows about groceries only.

8. New chat, ask again and click **Abort question**. Expected: the reply stops, a notice says nothing
   more was sent, and the turn ends as stopped.

9. With RAG ready on AI Sandbox, ask "what is my bank?" with no page attached. Expected: the card
   shows the retrieved note (for Claude chats, first as "notes found for your question, before
   ranking"); Abort ends the turn before any model call.

10. Advanced raw graph access (only if you enabled it): its hint says privacy rules don't filter its
    results but banned words do. Run a raw query that returns the bank block. Expected: the same card,
    one line per raw result line.

Remove `bank` and `/groc/` from the list afterwards.

### 4be. Privacy hint in plain words

Panel 0.30.30. Text only; nothing about filtering changed.

1. `cd plugin && npm run build`, then reload the plugin in Logseq.
2. Open Settings → Privacy. Under the rule pills, check for two hints:
   - "Tag a page or block #private and cloud AI never gets it, or any block under it…", ending with "For words in note text, use Banned words below."
   - "Claude Desktop and Codex can read your notes through the same bridge, with the same rules and banned words…" with the connect command.
3. Switch the list picker between "Local models only", "Cloud models" and "No model": both hints stay; the level hint above them changes as before.
4. Narrow the panel to its smallest width: the hints wrap and nothing overflows.

### 4bf. Native answer tables and Mermaid previews

The panel parses ordinary GFM tables itself: no Markdown library is added. Fenced `mermaid`
flowcharts (`flowchart`/`graph` in TB, TD, BT, LR or RL direction) and basic sequence diagrams
become local, safe SVG previews. Other Mermaid syntax stays as readable source instead of running
model-provided markup or loading a network renderer.

1. From `plugin/`, run:

   ```bash
   npm run typecheck
   npm run test:ui -- --grep "Markdown tables"
   ```

   Expected: a GFM table has real header/data cells, a flowchart and sequence diagram have SVG
   previews, and the reply metadata plus **Sources · N** remains horizontal at rail width.

2. Reload the plugin after `npm run build`, then ask for a table and a Mermaid diagram. Long tables
   and diagrams scroll horizontally inside their own small frame; they never make the whole panel
   overflow. On **Global prompt**, use **Back to chat** at the top to leave the editor (it keeps the
   existing unsaved-changes warning).

### 4ax. Compact MCP note reads, readable block links, and local assets

Normal graph reads no longer spend context on one identifier per block. A page and all of its
visible child blocks still come back in the same read; no child is fetched again by id. Exact
block-oriented tools can opt into `include_ids: true`. A raw block reference such as `((uuid))`
or `[[uuid]]` is rendered as `[[the target block's text]] (id:uuid)`, while a hidden target stays
`[hidden]`.

Local Markdown image links can also reach an MCP client as standard image content. The bridge
reads only `assets/` files in the open graph: PNG, JPEG, GIF, and WebP; at most four images,
4 MiB each and 8 MiB total. It never fetches remote image URLs or follows a path outside that
assets directory.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/privacy.test.ts test/graph-assets.test.ts test/mcp-clients.test.ts test/ollama.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/bridge.test.ts
   npm run build
   ```

   Expected: every check passes and the build finishes without adding a dependency.

2. Restart bridge 0.28.18 or newer, reload plugin 0.30.24 or newer, and use **AI Sandbox**.
   In Claude Desktop or Codex, ask for a page that has indented blocks and an ordinary block
   reference. The single outline includes the child blocks without standalone `[id:…]` tags; the
   block reference has its readable `[[text]] (id:…)` form. Ask for an exact block only when the
   app needs to edit, move, or inspect that one block.

3. Put a harmless PNG, JPEG, GIF, or WebP in AI Sandbox's `assets/` directory and reference it
   from a visible block with ordinary Markdown, for example `![](../assets/example.png)`. Ask the
   connected app to describe that image. A client that supports MCP image results can inspect it;
   an unsupported client still receives the safe note text and never causes the bridge to fetch a
   remote URL.

4. Trigger an approved change from a connected app. After it resolves, its completed card remains
   in the panel dock for 60 seconds, or click **×** to remove it immediately.

### Which build is running?

The status line at the bottom of the sidebar shows `Connected · panel 0.30.28 · bridge 0.28.22`.
If it shows no version numbers, Logseq still runs an old plugin build. Run
`npm run build` in `plugin/`, then switch the plugin off and on. Approval cards
need panel ≥ 0.2.0; batched edits need 0.3.0; Apply all, Abort and folding need 0.4.0; the ✎ instructions editor needs 0.5.0 and bridge 0.7.0; 🌐 web search needs 0.6.0 and bridge 0.8.0; the memory link needs 0.7.0 (memory itself is bridge 0.9.0); cards from connected apps need 0.8.0 and bridge 0.11.0; ⚙ settings need 0.9.0 and bridge 0.13.0; noticing a restarted bridge needs 0.10.0 and bridge 0.14.0; saving chats and the Inbox need 0.13.0 and bridge 0.18.0; editing the built-in rules needs 0.20.0 and bridge 0.22.0; the settings of a chat need 0.14.0 and bridge 0.19.0; the usage banner and Fast mode need 0.16.0 and bridge 0.20.0.

If a write needs your approval and no up-to-date panel is open on that chat,
the bridge doesn't wait. It tells Claude right away that nothing was changed,
and the chat shows a notice.

### 5. Audit log

```bash
tail -n 8 "$HOME/Library/Application Support/logseq-ai/audit.jsonl"
```

Expected: `"kind":"write"` lines with `"outcome":"applied"` or `"rejected"`
and the block ids they touched. There is no note text.

### 4bg. Shared core and local GPU runtime gate

Bridge 0.28.25 and panel 0.30.33 add migration scaffolding plus the approved
browser-only Transformers.js worker foundation. No model is downloaded, no model
is offered in the UI, and no graph is changed. The runtime rejects HTTP(S)
model/WASM requests and only allows individually declared local plugin model
artifacts plus its emitted ONNX Runtime assets.

1. Run the focused source and GPU checks:

       cd bridge
       node --test test/core-boundary.test.ts

       cd ../plugin
       npm run typecheck
       node --test test/gpu-probe.test.ts test/gpu-worker-client.test.ts test/transformers-runtime.test.ts
       npm run build
       npm run release:check

   Expected: every command passes. The build stages both bridge and core into the
   plugin directory; the staged bridge can still import its shared EDN helper.
   It emits `assets/ort-wasm-simd-threaded.wasm` and its local factory, but no
   model files and no Node-only ONNX Runtime binary.

2. Reload the plugin in Logseq and open the Command Palette. Run Logseq AI:
   Check GPU readiness.

   Expected: a small status message either says that WebGPU is available, naming
   any missing optional features, or clearly says why it is unavailable. It never
   asks for a model download, browser-AI permission, or a
   graph write.

3. This is a host compatibility probe, not a benchmark. Do not treat a positive
   result or the installed runtime package as approval to install a model. A
   candidate needs a separate approval, a pinned artifact SHA-256 verified at
   onboarding, and the G1 AI Sandbox benchmark before it can be offered.

### 4bh. Native graph adapter and retired helper removal

Bridge 0.28.32 and panel 0.30.40 remove the retired helper and add the
first no-install native graph boundary. `SdkGraphPort` is read-only and uses
Logseq's SDK database worker; it is not the default chat engine yet.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/properties.test.ts test/privacy.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/sdk-graph-port.test.ts test/gpu-probe.test.ts test/gpu-worker-client.test.ts test/transformers-runtime.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The adapter tests prove that text is bound as a
   Datalog input, UUIDs are validated before use, and host-only `content` and
   `full-title` fields cannot reach normalized graph nodes.

2. Reload the unpacked plugin in **AI Sandbox**, open Logseq's Command Palette,
   and run **Logseq AI: Check native graph access (beta)**.

   Expected: a success message reports a property count for the current graph.
   It does not show note text, install anything, contact the Companion, or
   change the graph. If the host's DB-worker response differs from the SDK
   adapter, keep the message/error and report it before enabling the native
   engine.

   A legacy Logseq OG schema instead shows a fixed warning that native graph
   access is not enabled for that schema yet. This is intentional: the beta
   adapter must not reinterpret old `content` fields as DB-era titles. It
   performs only ID/schema probes and does not read block content.

   After changing an unpacked entry bundle, bump `plugin/package.json` and
   `plugin/index.html`'s `__v__` query together before using Reload. Logseq
   caches that entry URL, so changing only `build/index.js` can leave the old
   code running.

3. With the Bridge connected, run **Logseq AI: Compare native graph reads with
   Bridge (beta)** from the Command Palette.

   Expected: the message reports how many bounded read checks match, or names
   a fixed operation that differs. The diagnostic sends at most 12 numeric
   entity ids to its plugin-token route and pins that request to the graph
   already served by the app; the graph identity is never returned. It receives
   only opaque fingerprints plus broad result shapes/counts; it never receives
   titles, IDs, block text, property values, or raw tool results;
   it never displays note text or property values, changes the graph, or makes
   the native adapter depend on the Bridge for normal reads.

   On a legacy-schema build, the comparison reports that it is not enabled
   before it calls the Bridge. Use a DB-schema Logseq build for the parity
   migration test.

### 4bi. GPU artifact-integrity gate

Bridge 0.28.33 and panel 0.30.41 make future GPU model onboarding exact-file
only. This change has no model download, no graph read, and no graph write.

1. Run the GPU source checks:

   ```bash
   cd plugin
   npm run typecheck
   node --test test/gpu-probe.test.ts test/model-artifact-integrity.test.ts test/transformers-runtime.test.ts test/gpu-worker-client.test.ts
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The tests verify SHA-256 across streamed
   chunks and a block boundary, reject incorrect hashes and sizes, reject path
   traversal and duplicate artifact paths, and prove the runtime rejects an
   undeclared file even below an approved model directory. Build output still
   contains only the local ONNX Runtime assets; it contains no model artifact.

2. Reload the unpacked plugin in any Logseq window used solely as an
   Electron/Chromium host, then run **Logseq AI: Check GPU readiness** from the
   Command Palette.

   Expected: the existing worker readiness message appears. This test does not
   query the graph/database, download a model, activate an embedder, or change
   any Logseq setting. Save DB-native graph parity checks for a DB-schema test
   build.

### 4bj. Plugin-engine FileStorage boundary

Bridge 0.28.34 and panel 0.30.42 add a source-only adapter for future plugin
engine state. It does not create a file, migrate a chat, read the graph, or
change the graph.

1. Run the focused boundary checks:

   ```bash
   cd plugin
   npm run typecheck
   node --test test/file-storage.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The focused test proves keys stay below the
   `engine-v1/` scope, sibling plugin state is invisible, listing is
   deterministic, path traversal is rejected, and a non-text FileStorage value
   cannot enter engine state.

2. No manual Logseq/DB test is needed yet. The adapter has no caller, so it
   must leave FileStorage and the graph untouched. Save stateful chat and
   DB-native tests for the intended DB-schema build.

### 4bk. Plugin-engine Web Locks boundary

Bridge 0.28.35 and panel 0.30.43 add the cross-window lock required before
the future FileStorage chat adapter can use read-modify-write. It has no active
caller and does not open the graph/database.

1. Run the focused checks:

   ```bash
   cd plugin
   npm run typecheck
   node --test test/file-storage.test.ts test/web-lock.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The lock test proves two same-name callers
   cannot enter together, uses a namespaced lock name, rejects traversal, and
   refuses a host with no Web Locks instead of silently using a tab-local mutex.

2. No manual Logseq/DB test is needed yet. The adapter has no caller, so it
   must leave FileStorage and the graph untouched. Stateful engine-chat tests
   remain deferred to the intended DB-schema build.

### 4bl. Native SDK response-cap check

Bridge 0.28.36 and panel 0.30.44 correct the native-read beta after a real
DB-host probe showed that `DB.datascriptQuery` ignores Datalog `:limit`. This
is a safety gate, not a pagination implementation.

1. Run the focused native adapter checks:

   ```bash
   cd plugin
   node --test test/sdk-graph-port.test.ts
   npm run typecheck
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The focused test proves that schema probes
   use an aggregate and that an oversized SDK response fails with the fixed
   `result-limit` code rather than returning a partial, unbounded read.

2. Reload the unpacked plugin in a DB-schema Logseq test graph and run
   **Logseq AI: Check native graph access (beta)**.

   Expected: the normal small-graph readiness success still appears without
   note text or graph changes. If a later beta read crosses its cap, it must
   fail with the fixed safety condition; do not treat that as pagination or
   enable the plugin engine until the host exposes a verified paged API.

### 4bm. Opt-in Companion native HTTP reader

Bridge 0.28.37 and panel 0.30.45 let a **test/development** Companion use the
same strict native `SdkGraphPort` through Logseq's enabled local HTTP API. It
does not install, invoke, or configure the `logseq` CLI. The normal CLI backend
remains the default unless the bridge process receives the native-server token.

1. Run the focused tests:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/native-http-api.test.ts test/native-http-runtime.test.ts
   ```

   Expected: both tests pass. They prove that the endpoint is loopback-only,
   requests are restricted to the fixed read methods, the token is not embedded
   in a request body, the current app graph is followed, and a native selection
   exposes neither graph-write nor raw/advanced CLI tools.

2. In a DB-schema **test graph** with Logseq's HTTP API enabled, start a one-off
   bridge from a terminal. Do not put the native server token in `config.json`,
   plugin settings, shell history, a screenshot, or the repository:

   ```bash
   cd bridge
   read -rs 'LOGSEQ_AI_NATIVE_HTTP_TOKEN?Native HTTP API token: '; echo
   export LOGSEQ_AI_NATIVE_HTTP_TOKEN
   # Only if the API uses a different local endpoint:
   # export LOGSEQ_AI_NATIVE_HTTP_URL='http://127.0.0.1:12315/api'
   node bin/logseq-ai-bridge.ts tools
   node bin/logseq-ai-bridge.ts tool search_pages '{"query":"__logseq_ai_native_probe_absent__"}' --as local
   unset LOGSEQ_AI_NATIVE_HTTP_TOKEN LOGSEQ_AI_NATIVE_HTTP_URL
   ```

   Expected: the tool list has normal privacy-filtered read tools but no
   `query_graph`, `show_graph_tree`, or write tool. The second command performs
   a fixed native read of the graph Logseq currently serves and returns no
   matching pages; it must not create, edit, or delete anything. Keep any output
   local to the test graph.

   This environment secret is intentionally not copied by `agent install`.
   Persistent launch-environment setup is a separate system-setting decision;
   without it, later normal Bridge launches safely return to the CLI backend.

### 4bn. Plugin-engine durable chat journal

Bridge 0.28.38 and panel 0.30.46 add the first durable storage core for a
future **Plugin engine** chat. It is one versioned JSONL journal per chat under
the plugin's `engine-v1/chats/` FileStorage namespace. This does not make the
Plugin engine selectable yet, does not import Bridge chats, and does not call a
provider, read a graph, or write a graph.

> Historical check for the original unscoped journal implementation. Current
> graph-scoped behavior is covered by [4da](#4da-graph-scoped-plugin-engine-journals).

1. Run the focused storage and journal checks:

   ```bash
   cd plugin
   npm run typecheck
   node --test test/file-storage.test.ts test/web-lock.test.ts test/engine-chat-store.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The focused journal test proves that only
   `engine-v1/chats/<uuid>.jsonl` state is written, legacy/sibling state is not
   imported, same-chat appends remain contiguous under a collection Web Lock,
   malformed JSONL and unsafe keys fail closed, and deletion removes only the
   one journal. The fake storage used by this test never touches a real
   FileStorage directory.

2. Reload the unpacked plugin in a Logseq **test graph** and run **Logseq AI:
   Check Plugin engine storage (beta)** from the Command Palette.

   Expected: it says the storage is ready and that its temporary test chat was
   removed. The check writes only one empty journal inside the plugin's own
   `engine-v1/chats/` namespace, then removes it; it does not read a graph,
   import a Bridge chat, contact a model, or change graph data. A failure must
   be investigated before enabling the later per-chat Plugin-engine choice.

### 4bo. Plugin-engine buffered Ollama transport

Bridge 0.28.39 and panel 0.30.47 add the first plugin-side local Ollama
transport. It is not a selectable chat engine: there is still no plugin
TurnRunner, graph read, graph write, model pull, or model download. The
transport only uses Logseq's native `Net.request` proxy, stays on one strict
`http://127.0.0.1:<port>` origin, and deliberately requests a buffered
`stream: false` response.

1. Run the focused transport checks:

   ```bash
   cd plugin
   npm run typecheck
   node --test test/plugin-ollama-client.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The focused test rejects remote URLs and
   cloud/`remote_host` models, proves `/api/tags` and `/api/show` are cached
   locally for 30 seconds, and proves a verified completion sends only a
   non-streaming `/api/chat` request with `cache: false`, `retry: 0`, and
   `abortable: true`. It also verifies malformed, failed, cloud, and cancelled
   requests fail closed and that the code never calls `/api/pull`. The fake
   network never contacts an Ollama server or a graph.

2. Only with a Logseq **test graph** open, reload the unpacked plugin and run
   **Logseq AI: Check Plugin engine Ollama (beta)** from the Command Palette.

   Expected: it either reports the count of eligible local tool-capable models,
   or says none could be found. It makes only catalog requests (`/api/tags` and
   `/api/show`), does not show model names, does not invoke `/api/chat`, start
   or download a model, read a graph, write a graph, or change FileStorage.
   Do not run this host check against a non-test graph. Stop/cancellation of an
   actual beta chat remains a later per-chat TurnRunner test.

### 4bp. Shared plugin-engine privacy decision core

Bridge 0.28.40 and panel 0.30.48 move the pure privacy rule grammar and
visibility decision into `core/`, with Bridge compatibility exports and a
plugin-engine re-export. This is source-only: it does not load plugin settings,
read a graph, call a model, send a network request, or write state.

1. Run the focused parity checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/privacy.test.ts test/privacy-lists.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-privacy-policy.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The Bridge suite remains the behavior oracle
   for deny/allow lists, `#private`, `ai-access`, property/tag rules, and the
   fail-closed graph-reader path. The plugin test imports the same core code and
   proves local-only versus cloud visibility has the same order. In a restricted
   development sandbox, the Bridge fixtures may need loopback permission for
   their fake local HTTP server; they do not contact Logseq or a real graph.

2. No manual Logseq/DB test exists for this slice. Do not treat the new plugin
   re-export as permission to enable a plugin graph read or beta chat; a later
   tool/settings integration must explicitly pass normalized graph nodes and
   user rules through this policy.

### 4bq. Shared plugin-engine privacy-list normalizer

Bridge 0.28.41 and panel 0.30.49 move the pure Local/Cloud/None list parser,
deduplicator, limit, default, and compiled-policy conversion into shared core.
The Bridge remains the only active owner of `privacy.json`; this does not create
or migrate plugin FileStorage state.

1. Run the focused normalization checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/privacy-lists.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-privacy-policy.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The Bridge tests prove its persisted lists
   keep their prior behavior—including `#private`, deduplication, invalid-list
   rollback, and settings-only write-graph control—while the plugin test imports
   the exact same pure validator. The fake Bridge suite may require loopback
   permission in a restricted development sandbox; it does not access Logseq or
   a real graph.

2. No manual Logseq/DB test applies. The plugin must not persist a second copy
   of privacy lists or construct a live policy until an explicit settings export
   or FileStorage migration has been designed and tested.

### 4br. Plugin-engine bounded read-tool foundation

Bridge 0.28.42 and panel 0.30.50 add a source-only `PluginEngineReadOnlyTools`
boundary for a future Plugin-engine ToolRunner. It is not registered with
Logseq, does not create a chat, and has no model or UI caller. The only methods
are bounded `getPage` and `searchPages`; both require an injected normalized
reader, active-DB guard, and shared privacy policy.

1. Run the focused boundary checks:

   ```bash
   cd plugin
   npm run typecheck
   node --test test/plugin-read-only-tools.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The fake-graph test proves cloud reads hide
   private pages and whole private subtrees, redact a visible block's reference
   to a hidden or unresolved target, retain that content for a local caller,
   enforce the 500-block beta cap, and reject malformed locality/input before
   touching the host graph. It also proves that the renderer does not append its
   visible UUID audit handles to rendered text. No command here contacts Logseq,
   Ollama, FileStorage, or a real graph.

2. No manual Logseq/DB test applies yet. `plugin-entry.ts` deliberately does
   not construct this class. Do not add it to a chat or send its result to a
   model until a reviewed ToolRunner supplies content review, banned-word
   decisions, event/audit receipts, cancellation, settings-derived policy, and
   AI Sandbox parity evidence.

### 4bs. Shared plugin-engine content-review grammar

Bridge 0.28.43 and panel 0.30.51 move the pure banned-word list grammar and
rendered-text unit helpers into `core/`. The existing Bridge `ContentReview`
continues to own cards, decisions, remembered choices, cancellation and audit;
the plugin has only a source-level re-export for a later ToolRunner.

1. Run the focused shared-core checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/banned-words.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-banned-words.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The Bridge tests remain the behavior oracle
   for whole-word Unicode matching, regex entries, card decisions, Abort, and
   every model-bound read path. The plugin test imports the exact same pure
   parser/matcher/splitter and verifies that no Bridge runtime is required. The
   tests use fake text only; they do not contact Logseq or a model.

2. No manual Logseq/DB test applies. The plugin must not add a setting, review
   card, remembered decision cache, or model/graph caller for these helpers
   until the full ToolRunner lifecycle and its deletion/cancellation behavior
   have been reviewed in AI Sandbox.

### 4bt. Shared hidden-reference redaction

Bridge 0.28.44 and panel 0.30.52 move the pure redactor for declared links to
hidden or unresolved graph targets into `core/`. The Bridge retains its
compatibility export; the source-only plugin read foundation calls the same
implementation through its privacy boundary.

1. Run the focused redaction and privacy checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/privacy.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-privacy-policy.test.ts test/plugin-read-only-tools.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The suites prove that only declared wiki/tag
   and UUID link forms are redacted, the count stays accurate, hidden targets
   do not leak through a visible outline, and ordinary matching words remain.
   All graph data in these checks is fake fixture data.

2. No manual Logseq/DB test applies. The shared function does not make the
   read-tool class reachable from `plugin-entry.ts`; do not treat this as an
   authorization to route graph text to a model.

### 4bu. Shared provider lifecycle contract

Bridge 0.28.45 and panel 0.30.53 move the browser-safe effort/model catalog and
content-free provider lifecycle event contract into `core/`. Existing Bridge
providers retain their compatibility export; the buffered plugin Ollama client
is checked as a constrained subset of the common events.

1. Run the focused contract checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/ollama.test.ts test/api-providers.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/plugin-ollama-client.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The plugin transport test proves its buffered
   lifecycle events still fit the shared contract, while the Bridge provider
   tests preserve streamed/tool-loop behavior. No command starts a real model,
   calls a real provider, or reads a graph.

2. No manual Logseq/DB test applies. The shared event type is not a TurnRunner,
   provider selector, persistence layer, or authorization to call `/api/chat`.

### 4bv. Dormant plugin privacy snapshot

Bridge 0.28.46 and panel 0.30.54 add a source-only, versioned plugin
privacy-state boundary. It stores an explicit full snapshot—raw config
deny/allow rules, normalized Local/Cloud/None pills, and the validated global
banned-word safeguard—under the engine's
scoped FileStorage path and a cross-window Web Lock. It never reads Bridge
files, plugin settings or graph data by itself; the later explicit Command
Palette import is covered separately in 4cv.

1. Run the focused storage and policy checks:

   ```bash
   cd plugin
   npm run typecheck
   node --test test/plugin-privacy-snapshot-store.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The focused test proves that an absent
   snapshot returns no policy; a saved record atomically keeps every policy
   input; malformed state cannot fall back to an inferred default; rejected
   input leaves the old record intact; and removal touches only its own scoped
   key. All storage and graph data in these tests are fakes.

2. This storage boundary still does not authorize graph reads, model calls,
   settings changes or a beta chat. The only real-host write remains the
   separately visible, user-triggered import in 4cv.

### 4bw. Shared approval-card contract

Bridge 0.28.47 and panel 0.30.55 move only the browser-safe structural
vocabulary for approval cards into shared core: preview body, request/view,
user decision, outcome, and narrow future request/progress/resolution ports.
The Bridge remains the only live queue and decision owner.

1. Run the contract checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/write.test.ts test/banned-words.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-approval-contract.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The Bridge regression proves existing cards,
   timeout/Abort/Apply-all behavior and banned-word decisions remain unchanged;
   the plugin check proves its rendered card shape is assignable to the same
   shared contract. No command reaches Logseq, starts a model, or sends a graph
   value to another process.

2. No manual Logseq/DB test applies. This does not create a plugin approval
   queue or decision endpoint, make cards actionable without the Bridge, or
   authorize writes in a future Plugin-engine chat.

### 4bx. Shared browser-safe approval queue

Bridge 0.28.48 and panel 0.30.56 move the stateful `ApprovalQueue` into
shared core. It takes an event sink, clock and secure-ID source instead of
Node-only services; the Bridge continues to expose it as `Approvals` and is
the only production constructor.

1. Run the queue regressions:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/write.test.ts test/banned-words.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-approval-contract.test.ts test/core-approval-queue.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. Bridge coverage preserves no-panel refusal,
   timeout, grace/Abort, Apply all and banned-word-card behavior through the
   compatibility export. The plugin test runs the shared queue with fake event,
   identity and clock ports; it does not instantiate Logseq APIs, touch a graph,
   or send model data.

2. No manual Logseq/DB test applies. The plugin entry must not construct this
   queue until a reviewed ToolRunner, event/audit path, cancellation lifecycle
   and write approval UI exist together.

### 4by. Shared browser-safe content review

Bridge 0.28.49 and panel 0.30.57 move the complete banned-word
`ContentReview` state machine and the content-free audit receipt shape into
shared core. SHA-256 uses browser Web Crypto by default (or an injected digest
port); card, cancellation, notice and audit effects remain injected. The Bridge
remains the only selected/live constructor; the unselected native factory's
snapshot-bound composition is covered separately in 4cx.

1. Run the review regressions:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/banned-words.test.ts test/write.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-banned-words.test.ts test/core-content-review.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The Bridge regression preserves matched-word
   cards, per-chat remembered choices, timeout/no-panel denial, Abort, review
   of tool/RAG output and compact audit behavior. The plugin test runs the
   shared reviewer with fake digest and approval ports only. No test contacts
   Logseq, starts a model or writes a graph.

2. No manual Logseq/DB test applies. The plugin entry must not construct the
   reviewer or add a settings/card flow yet: the native factory can compose it
   only with its imported snapshot, read boundary, audit receipts and future
   cancellation/card lifecycle before any selected route can send note text.

### 4bz. Shared browser-safe ToolRunner

Bridge 0.28.50 and panel 0.30.58 move the provider-neutral tool contracts,
argument validators and complete `ToolRunner` into shared core. The runner gets
tools, approval/review state, audit/event sinks, identity and host-specific
error/card-label adapters by injection; it imports neither Node nor graph code.
The Bridge wrapper remains the only selected/live constructor; the unselected
native factory composition is covered separately in 4cx.

1. Run the regression and boundary checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/banned-words.test.ts test/mcp-clients.test.ts test/privacy-lists.test.ts test/consult.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-tool-runner.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. Bridge tests retain existing input-error and
   graph-error handling, banned-word review, app-card naming, audit receipts,
   local-only consultation and worker read-only behavior. The plugin test gives
   the shared runner only fake browser-safe ports and proves that writes are not
   offered without an approval queue. No test contacts Logseq, starts a model or
   writes a graph.

2. No manual Logseq/DB test applies. Do not construct the plugin re-export, add
   it to `plugin-entry.ts`, or route native graph output to it until settings
   migration, policy, review cards, audit/event receipts, cancellation and an
   explicit model route have been composed and tested together.

### 4ca. Shared browser-safe graph-property grammar

Bridge 0.28.51 and panel 0.30.59 move pure graph-property semantics into core:
the settable type/built-in allowlists, model-facing labels, exact and
case-insensitive resolver, ambiguous-title error, and local calendar/date-time
parsers. Bridge read and write tools keep the same compatibility import.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/properties.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-graph-properties.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The Bridge property suite preserves
   privacy-filtered descriptions, ordinary and built-in property rules,
   date/value validation, approved edits and ambiguous-name rejection. The
   plugin test supplies only synthetic property metadata. No test contacts
   Logseq, starts a model or writes a graph.

2. No manual Logseq/DB test applies. The plugin re-export is not a graph
   adapter, property tool or write authorization; keep all property access and
   mutation inactive until the full native read/write boundary is composed.

### 4cb. Shared browser-safe proposed-write text grammar

Bridge 0.28.52 and panel 0.30.60 move pure proposed-write text semantics into
core: bounded outline normalization, tag detection and EDN encoding, and
compact preview labels. The module validates only; it has no graph writer or
approval-card implementation.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/write.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-graph-write-text.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The Bridge suite retains exact outline
   conversion, text/property validation, reviewed write previews, tag handling,
   privacy checks and approved CLI behavior. The plugin test uses only text
   inputs; it does not open Logseq, make a model request or write a graph.

2. No manual Logseq/DB test applies. Do not treat this pure re-export as a
   native writer or approval implementation. Those must be composed with the
   graph SDK, policy, review, queue, audit/event and cancellation lifecycle.

### 4cc. Shared browser-safe graph-read renderer

Bridge 0.28.53 and panel 0.30.61 move the privacy-aware read contract and
renderer into core: injected normalized reader/policy dependencies, visible
collection, hidden-reference resolution, property display, and
outline/search/discovery formatting. It imports neither Node nor storage code;
Bridge compatibility exports preserve the existing live behavior.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/context-renderer.test.ts test/privacy.test.ts test/properties.test.ts test/rag.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-graph-read-rendering.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The Bridge suites retain privacy-filtered
   page/search rendering, hidden-reference redaction, visible property output,
   attached context and RAG retrieval. The plugin test uses only synthetic
   nodes and policy; no test contacts Logseq, starts a model or writes a graph.

2. No manual Logseq/DB test applies. This re-export does not construct a graph
   reader, native tool, model route or mutation path. Keep it inactive until a
   reviewed plugin tool lifecycle composes policy, content review, audit/event
   receipts, cancellation and an explicit model route.

### 4cd. Shared browser-safe graph-read tool catalog

Bridge 0.28.54 and panel 0.30.62 move the complete privacy-filtered read-tool
catalog into core: page, block, search, backlink, task, discovery and property
tool definitions retain their bounded schemas and injected graph/policy
dependencies. Bridge-only graph guarding remains outside core.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/context-renderer.test.ts test/privacy.test.ts test/properties.test.ts test/rag.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-graph-read-tools.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The Bridge suites retain all existing
   privacy-filtered read behavior and the plugin test constructs the catalog
   only with a synthetic reader and policy. No test contacts Logseq, starts a
   model or writes a graph.

2. No manual Logseq/DB test applies. The plugin re-export does not construct a
   graph reader or expose a tool/model route. Keep it inactive until a reviewed
   tool lifecycle composes settings-derived policy, content review, audit/event
   receipts, cancellation and an explicit model route.

### 4ce. Shared browser-safe editor navigation tools

Bridge 0.28.55 and panel 0.30.63 move the UI-only `open_page` and `open_block`
definitions into core. They retain injected reader/policy dependencies and
require an interactive event port before a host navigation request; connected
apps and hidden targets fail closed. The Bridge retains the live event subscriber.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/server.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-editor-tools.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The plugin test supplies a synthetic reader
   and captures an injected event port only; no test contacts Logseq, starts a
   model or writes a graph.

2. No manual Logseq/DB test applies. The plugin re-export does not construct a
   host event subscriber, graph reader, tool/model route or mutation path. Keep
   it inactive until the full reviewed plugin tool lifecycle is composed.

### 4cf. Shared browser-safe graph-write property helpers

Bridge 0.28.56 and panel 0.30.64 move safe property-keyword EDN validation and
approval-card property-value formatting into core. These are pure helpers; they
do not know how to write a graph or make an approval decision.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/core-boundary.test.ts test/properties.test.ts test/write.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-graph-write-properties.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The plugin test uses only synthetic property
   values and validates unsafe identifiers; no test contacts Logseq, starts a
   model or writes a graph.

2. No manual Logseq/DB test applies. The plugin re-export is not a writer,
   approval route or mutation authorization. Keep all graph writes inactive
   until an SDK writer and full reviewed lifecycle are composed.

### 4cg. Dormant plugin-engine local text turns

Bridge 0.28.57 and panel 0.30.65 add an unconstructed `PluginEngineTurnRunner`.
It receives only injected engine-chat, exclusive-lock, buffered local-Ollama,
identity and event ports. An explicit turn persists user/assistant text behind a
per-chat lock and emits normal buffered lifecycle events; it has no graph or
tool dependency and model tool calls remain refused by the transport.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types

   cd ../plugin
   npm run typecheck
   node --test test/plugin-engine-turn-runner.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The turn test uses fake chat, lock and
   Ollama ports only; it proves user/assistant persistence, buffered lifecycle
   events, remote-model rejection, cancellation before side effects and
   safe failure events. It does not contact Logseq, start a model or write a graph.

2. No manual Logseq/DB test applies. `plugin-entry.ts` does not construct this
   runner. Do not wire it to a panel, graph reader, tools, approvals, audit or
   a model-selection setting until the full reviewed beta lifecycle is composed
   and tried in AI Sandbox.

### 4ch. Bounded dormant plugin-engine local-turn prompts

Bridge 0.28.58 and panel 0.30.66 add a conservative context window to the
unconstructed `PluginEngineTurnRunner`. It reserves 4,096 reply tokens at three
characters per token, keeps the system prompt plus the current user message,
and sends only the longest coherent user-led suffix of earlier text that fits.
The durable JSONL journal remains unchanged. A context too small for that
reserve, or a current input too large to fit by itself, fails before a lock,
storage write or model call.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types

   cd ../plugin
   npm run typecheck
   node --test test/plugin-engine-turn-runner.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The focused test proves older prompt-only
   history is omitted while its durable records remain, and proves undersized
   contexts and unfit current inputs touch neither fake storage nor the fake
   model. It does not contact Logseq, start a model or write a graph.

2. No manual Logseq/DB test applies. The runner remains unconstructed by
   `plugin-entry.ts`; do not wire it to a panel, graph reader, tools, approvals,
   audit or model setting until the reviewed beta lifecycle is composed and
   tried in AI Sandbox.

### 4ci. Bounded future GPU embedding worker messages

Bridge 0.28.59 and panel 0.30.67 bound the unactivated local-embedding worker
protocol: a request has at most 64 text values, each at most 128 KiB and at
most 512 KiB in total. The client rejects bad input before `postMessage`; it
also rejects a malformed, ragged, non-finite or wrong-count vector reply. The
runtime repeats the input check before it can invoke a local embedding pipeline.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types

   cd ../plugin
   npm run typecheck
   node --test test/gpu-embedding-input.test.ts test/gpu-worker-client.test.ts test/transformers-runtime.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The focused tests use an in-memory worker and
   synthetic tensor data only; they prove requests are bounded before a worker
   message and invalid replies do not reach a caller. They do not create a
   WebGPU device, import a model runtime, contact Logseq, fetch/download a
   model, or write a graph.

2. No manual Logseq/DB test applies. This is not a model picker or onboarding
   route. A real artifact, model benchmark and any inference remain separate
   explicit approvals and AI Sandbox work.

### 4cj. Dormant native-read ToolDef adapter

Bridge 0.28.60 and panel 0.30.68 let the existing bounded
`PluginEngineReadOnlyTools` foundation produce only `search_pages` and
`get_page` shared read ToolDefs. The adapter rejects unknown arguments before a
reader call and maps only intentional bounded-read input refusals to the shared
ToolRunner's ordinary model-visible input error. It does not construct the
runner or any runtime dependency.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types

   cd ../plugin
   npm run typecheck
   node --test test/plugin-read-only-tools.test.ts test/core-tool-runner.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The fake-only composition test proves the
   two definitions receive shared untrusted-note wrapping, lifecycle events and
   content-free audit receipts; extra arguments are rejected before the fake
   graph guard. It does not contact Logseq, start a model, write storage, or
   mutate a graph.

2. No manual Logseq/DB test applies. `plugin-entry.ts` still constructs no
   reader, policy, ToolRunner, reviewer, audit/event sink, model or panel route.
   Settings-derived policy and AI Sandbox parity remain prerequisites for a
   future beta composition.

### 4ck. Dormant content-free plugin-engine audit store

Bridge 0.28.61 and panel 0.30.69 add an unconstructed
`PluginEngineAuditStore`. It writes a versioned JSONL receipt journal only below
`engine-v1/audit/`, through the real cross-window lock. It accepts only the
shared audit receipt shape, bounded UUID lists/counts and short single-line
metadata; it rejects payload-shaped fields before storage. A chat-specific
delete removes the deleted ID from every audit receipt or malformed line that
still names it.

> Historical check for the original unscoped audit implementation. Current
> graph-scoped behavior is covered by [4db](#4db-graph-scoped-plugin-engine-audit-receipts).

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types

   cd ../plugin
   npm run typecheck
   node --test test/plugin-engine-audit-store.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The focused test uses fake FileStorage and a
   fake lock only; it proves scope isolation, receipt validation, failure on
   corrupt state and targeted deletion. It does not contact Logseq, read/import
   a Bridge audit file, start a model, write a graph or create a GPU device.

2. No manual Logseq/DB test applies. `plugin-entry.ts` does not construct this
   store, and no ToolRunner or model path supplies it as an audit sink. An
   explicit audit export/import, retention policy and beta composition remain
   later migration work.

### 4cl. Dormant plugin-engine custom-instructions store

Bridge 0.28.62 and panel 0.30.70 move the pure custom-instruction normalizer
and safe prompt wrapper into browser-safe core, while keeping the Bridge
compatibility API. An unconstructed `PluginEngineUserInstructionsStore` can
persist one versioned normalized user value below `engine-v1/instructions/`
through the real cross-window lock. Blank input removes only that key; malformed
state throws rather than becoming an empty or default prompt.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/claude.test.ts test/memory.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/plugin-engine-user-instructions-store.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The plugin-focused test uses only fake
   FileStorage and locks. It proves the shared normalization, safe wrapper,
   scope isolation, corruption failure and explicit blank deletion. It does not
   contact Logseq, read a Bridge instructions file, call a model or write a
   graph.

2. No manual Logseq/DB test applies. `plugin-entry.ts` constructs no
   instructions store or prompt route. The built-in-rule source, settings UI,
   explicit import/export and future model composition remain separate gated
   migration work.

### 4cm. Shared memory-page read boundary

Bridge 0.28.63 and panel 0.30.71 move the existing privacy-filtered memory
page cache, block-only parser, cap and safe `<memory>` wrapper into browser-safe
core. The Bridge retains the active graph-backed memory page and reviewed
`remember`/`forget` tools through compatibility exports. The plugin only
re-exports the injected boundary.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/memory.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-memory-page.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The plugin test uses only an injected fake
   privacy-safe page result and verifies capping, cache isolation and wrapper
   escaping. It does not contact Logseq, instantiate a graph reader, add a
   memory page, invoke memory tools, call a model or write a graph.

2. No manual Logseq/DB test applies. A future composition still needs
   settings-derived policy, native read parity, reviewed memory writes and a
   prompt/model lifecycle before it can use this boundary.

### 4cn. Shared content-free turn-trace boundary

Bridge 0.28.64 and panel 0.30.72 move the existing `TurnTraceRecorder`, safe
usage/count normalizers and error-code classifier into browser-safe core. The
Bridge keeps its live event observer, trace JSONL file and panel inspector. The
plugin only re-exports the recorder and has no observer or trace persistence.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/turn-traces.test.ts test/transcript.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/core-turn-traces.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The plugin test feeds synthetic lifecycle
   events only and proves human-facing text stays out of the trace. It does not
   contact Logseq, observe a provider, write trace storage, read a graph, call
   a model or create a GPU device.

2. No manual Logseq/DB test applies. A later beta composition needs an explicit
   trace retention/deletion store and a reviewed event lifecycle before plugin
   turns can create traces.

### 4co. Dormant Ollama tool-round wire boundary

Bridge 0.28.65 and panel 0.30.73 add a separate one-shot `completeToolRound`
method to the unselected plugin Ollama transport. It accepts 1–32 function
schemas (each description and JSON-object schema are bounded), returns no more
than 16 calls with bounded JSON-object arguments, and rejects a returned name
that was not offered. Regular `complete` remains text-only and still refuses
model tool calls. This is not a ToolRunner or a tool loop: nothing constructs
or calls the method from the plugin entry, and it has no graph, audit, review,
storage, executor, panel or host-DB dependency.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types

   cd ../plugin
   npm run typecheck
   node --test test/plugin-ollama-client.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The focused fake-network test proves that a
   bounded schema is sent only to the existing loopback `/api/chat` transport,
   that the response exposes a structurally validated offered call without
   executing it, and that oversized schema sets, unoffered calls and ordinary
   text-completion tool calls fail closed. It contacts neither Logseq nor an
   Ollama server, graph, tool executor, model artifact or GPU device.

2. No manual Logseq/DB test applies. A future reviewed composition must still
   supply a privacy-filtered read-tool catalog, ToolRunner, transcript/result
   handling, audit/review lifecycle and explicit caller before a model can
   receive graph data or any call can execute.

### 4cp. Bounded Ollama tool-round transcript

Bridge 0.28.66 and panel 0.30.74 let the dormant `completeToolRound` encode a
follow-up request only after it receives a complete, ordered assistant-call and
tool-result chain. Every call/result name must be among the schemas sent for
that round; missing, extra, unoffered and out-of-order results fail before
catalog or model I/O. It maps the narrow camel-case input to Ollama's
`tool_calls`/`tool_name` fields, but does not create a result itself. A future
reviewed ToolRunner must still supply the privacy-safe result text.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types

   cd ../plugin
   npm run typecheck
   node --test test/plugin-ollama-client.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The fake-only transport test proves the
   follow-up wire contains just the bounded validated assistant call and its
   matching tool result, while an incomplete transcript makes no request. It
   does not contact Logseq or Ollama, invoke a tool, read a graph, create an
   artifact, or create a GPU device.

2. No manual Logseq/DB test applies. An explicit future composition still needs
   the selected-chat route, local-model consent, policy-backed read tools,
   ToolRunner/review/audit lifecycle, durable transcript policy and cancellation
   behavior before it may send any graph-derived tool result to a model.

### 4cq. Dormant read-only Plugin-engine tool loop

Bridge 0.28.67 and panel 0.30.75 add an unconstructed `PluginEngineToolLoop`
that can be injected into the dormant turn coordinator. It asks an injected
reviewed runner for tools once, permits only `kind: 'read'` definitions, sends
their bounded schemas through the existing local Ollama transport, and sends
only that runner's textual result into a complete later transcript. It caps one
turn at 16 model rounds and 128 calls, snapshots requests, rejects unoffered
or length-limited calls, and fits transient context by dropping old history then
old tool-result text. Even if the injected runner contains writes, they are not
offered or run. The plugin entry constructs none of these ports.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types

   cd ../plugin
   npm run typecheck
   node --test test/plugin-engine-tool-loop.test.ts test/plugin-engine-turn-runner.test.ts test/plugin-ollama-client.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. Fake ports prove read-only schema filtering,
   sequential result transcription, bounded context trimming, write-call
   refusal, and optional turn-runner injection that persists only the final
   assistant answer. The tests do not contact Logseq or Ollama, construct a
   graph reader, invoke a real tool, write storage, download a model artifact,
   or create a GPU device.

2. No manual Logseq/DB test applies. A future beta route still needs real
   settings-derived policy, graph parity, reviewed ToolRunner/audit/review/event
   construction, cancellation UI, selected-chat consent and a durable policy for
   tool activity before it can run against the test graph.

### 4cr. Dormant read-only Plugin-engine runtime composition

Bridge 0.28.68 and panel 0.30.76 add `createPluginEngineReadOnlyRuntime`, an
explicit-port composer for the existing bounded native reads, their two read
ToolDefs, content review, ToolRunner, Ollama tool loop and local turn runner.
It rejects construction without a review boundary, and it supplies no writes,
approval queue, settings import, host global, UI route or automatic model call.
The plugin entry does not import it.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types

   cd ../plugin
   npm run typecheck
   node --test test/plugin-engine-read-only-runtime.test.ts test/plugin-engine-tool-loop.test.ts test/plugin-engine-turn-runner.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The fake-only integration test proves that
   only `search_pages`/`get_page` schemas are offered, a bounded native result
   is content-reviewed and wrapped as note data before its later tool transcript,
   a content-free audit receipt/activity events occur, and only the final answer
   reaches the durable chat. It contacts neither Logseq nor Ollama, writes no
   real FileStorage value, starts no model, downloads no artifact, and creates
   no GPU device.

2. No manual Logseq/DB test applies. Before a selectable beta chat, an explicit
   caller still needs a real saved privacy snapshot/policy, native graph parity,
   storage/audit construction and deletion wiring, panel activity/cancellation,
   per-chat selection and local-model consent.

### 4cs. Composed local-turn audit receipts

Bridge 0.28.69 and panel 0.30.77 let the dormant turn coordinator accept an
optional content-free audit sink. A fully composed read-only runtime always
provides it: `turn.start` is recorded before the local model call, and
`turn.end` records a safe completed, length, error, or cancelled outcome. It
contains only normal identifiers/model metadata and never prompt, reply, note
or tool-result text. The plugin entry still constructs no runner or audit route.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types

   cd ../plugin
   npm run typecheck
   node --test test/plugin-engine-turn-runner.test.ts test/plugin-engine-read-only-runtime.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. Fake ports prove the start/end receipts
   bracket the local turn and the read-only integration retains the reviewed
   tool receipt between them. No Logseq graph, Ollama server, FileStorage value,
   model artifact or GPU device is touched.

2. No manual Logseq/DB test applies. The future selected-chat route still must
   construct the audited store, wire explicit per-chat deletion, and provide a
   user-visible cancellation/activity surface before it can call a model.

### 4ct. Dormant engine-chat audit-first deletion

Bridge 0.28.70 and panel 0.30.78 make the explicit read-only runtime require
both a removable engine-chat port and an audit sink with `forget`. Its
source-only `removeChat` validates the UUID, waits behind the same per-chat
turn lock, removes audit receipts first, then removes the journal. An audit
cleanup failure leaves the chat in place for retry. It does not cancel a turn or
register a UI/HTTP deletion route.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types

   cd ../plugin
   npm run typecheck
   node --test test/plugin-engine-read-only-runtime.test.ts test/plugin-engine-audit-store.test.ts test/engine-chat-store.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. Fake ports prove valid removal asks the audit
   sink first, removes only the matching engine chat, rejects malformed IDs, and
   retains the journal if audit cleanup fails. It contacts no Logseq DB/Ollama
   server and writes no real FileStorage value, model artifact, or GPU device.

2. No manual Logseq/DB test applies. A selected beta route still needs a
   cancellation controller before deletion, user-visible state/activity, and
   one explicit privacy/settings import path.

### 4cu. Dormant native read-only runtime factory

Bridge 0.28.71 and panel 0.30.79 add
`createPluginEngineNativeReadOnlyRuntime`. It builds the generic dormant
read-only runtime from only plugin-owned production adapters: strict SDK graph
port, scoped FileStorage/Web Locks, engine audit, engine instructions and an
already-saved plugin privacy snapshot. It refuses a missing snapshot before it
queries the DB or invokes a model and rejects unsupported graph schemas. It
does not import Bridge settings/files or register an app route.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types

   cd ../plugin
   npm run typecheck
   node --test test/plugin-engine-native-read-only-runtime.test.ts test/plugin-engine-read-only-runtime.test.ts test/sdk-graph-port.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. A fake SDK/FileStorage host proves missing
   privacy stops before any DB/model request; with an explicit snapshot, the
   real plugin-owned stores, SDK readiness gate and instructions wrapper compose
   one bounded local turn and erase it through the audited deletion path. It
   touches no real Logseq DB/Ollama server, FileStorage value, model artifact or
   GPU device.

2. No manual native-runtime/model test applies yet. The explicit user-approved
   privacy import/save flow is now covered in 4cv; a selected chat and
   cancellation UI must still own the runtime lifetime before any model call.

### 4cv. Explicit graph-bound plugin-engine privacy import

Bridge 0.28.72 and panel 0.30.80 add the sole live plugin-engine state
migration: **Logseq AI: Import Plugin engine privacy policy (beta)**. It sends
the current graph identity to a plugin-token-only Bridge route. The Bridge
follows and rechecks that graph, then returns only raw static deny/allow rules,
normalized Local/Cloud/None pills, and the global banned-word policy. The
plugin requires the returned graph to match exactly before atomically replacing
its locked v3 snapshot. Older v1/v2 records, unbound snapshots and cross-graph
responses fail closed.

1. Run the focused contract and storage checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/server.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/bridge.test.ts test/plugin-privacy-snapshot-store.test.ts test/plugin-privacy-bridge-import.test.ts test/plugin-engine-native-read-only-runtime.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. The HTTP test proves plugin-token access,
   active-graph binding and a policy-only response; plugin fakes prove a
   mismatched export cannot overwrite an existing snapshot and the native
   factory refuses it before a DB/model request. No test contacts a Logseq DB,
   Ollama server, model artifact or real FileStorage value.

2. In the test graph with the Bridge connected, open Logseq's Command Palette
   and run **Logseq AI: Import Plugin engine privacy policy (beta)**. Expected:
   a success message says the active graph's privacy and banned-word policy was
   imported. This creates
   only the engine-owned privacy record; it must not open a chat, call a model,
   read/display note text or select the dormant runtime. Re-import after a
   graph switch before any future native-engine route may use that graph.

### 4cw. Native runtime graph and privacy-drift guard

Bridge 0.28.73 and panel 0.30.81 make the concrete native read-only runtime
require a host active-graph port in addition to its graph-bound snapshot. It
fingerprints the complete imported policy and rechecks the same snapshot plus
the active graph before construction, before every future turn and before a
public direct tool-loop run. A drift failure occurs before a turn lock/journal,
DB query, reviewed tool or local-model request.

1. Run the focused guard checks:

   ```bash
   cd plugin
   npm run typecheck
   node --test test/plugin-engine-turn-runner.test.ts test/plugin-engine-tool-loop.test.ts test/plugin-engine-read-only-runtime.test.ts test/plugin-engine-native-read-only-runtime.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. Fake-host tests prove a changed graph stops
   factory construction before a DB probe; a graph switch or same-graph policy
   replacement stops a later turn before its user message, tool or model call;
   and direct tool-loop use also preflights before it asks for definitions or
   sends a model request. No test contacts a real Logseq DB, Ollama server,
   model artifact or FileStorage value.

2. No new manual model/DB test applies. This closes a future runtime-lifetime
   hazard but does not construct that runtime from the app, add a chat picker,
   call a model or make graph reads available from the panel.

### 4cx. Imported banned-word safety binding

Bridge 0.28.74 and panel 0.30.82 extend the same explicit graph-bound import
with the global banned-word policy. The v3 snapshot is complete only when all
three privacy inputs and that normalized list validate. The native factory
constructs its own `ContentReview`: host callers may provide card/UI hooks, but
cannot replace its list source or content-free audit sink. With no review UI,
matching note text is denied rather than sent.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/server.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/bridge.test.ts test/plugin-privacy-snapshot-store.test.ts test/plugin-privacy-bridge-import.test.ts test/plugin-engine-native-read-only-runtime.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. Fakes prove malformed words cannot replace
   an earlier snapshot; the route returns no note data; a matching local read
   is redacted without a card UI; and a policy change cannot expose a stale
   tool result. No check contacts a real graph, Ollama server, model artifact,
   or FileStorage value.

2. In the test graph, rerun **Logseq AI: Import Plugin engine privacy policy
   (beta)** after installing this version. It imports policy settings only; it
   does not start chat/model work or display note text.

### 4cy. Explicit Plugin-engine custom-instructions import

Bridge 0.28.75 and panel 0.30.83 add **Logseq AI: Import Plugin engine custom
instructions (beta)**. It is deliberately separate from the graph-bound privacy
snapshot: custom instructions are global Bridge state, not graph state. The
plugin-token-only endpoint returns exactly one normalized user-authored string;
it excludes rule overrides, the built-in prompt, bridge-file paths, graph/note
data and timestamps. The plugin rejects a malformed response before changing
its own locked `engine-v1/instructions/user.json` record. An explicit empty
Bridge value clears only that engine-owned record.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/server.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/bridge.test.ts test/plugin-engine-user-instructions-store.test.ts test/plugin-engine-user-instructions-bridge-import.test.ts test/plugin-engine-native-read-only-runtime.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. Fakes prove the route is plugin-token only,
   carries no graph/rule/path state, stores only normalized user text, clears
   only that owned key on an explicit empty import, and cannot replace an
   existing snapshot on a malformed response. No check reads a real custom
   instruction, Logseq DB, Ollama server, model artifact or FileStorage value.

2. If the current Bridge custom instructions are safe to copy into plugin
   FileStorage, open Logseq's Command Palette and run **Logseq AI: Import Plugin
   engine custom instructions (beta)**. Expected: a success message confirms the
   import. It must not open a chat, call a model, read/display note data, import
   a rule override, or select the dormant runtime.

### 4cz. Explicit Plugin-engine custom-rule import

Bridge 0.28.76 and panel 0.30.84 add **Logseq AI: Import Plugin engine custom
rules (beta)**. It is separate from custom instructions because it replaces the
base prompt, not the user-instruction section. The plugin-token-only endpoint
returns exactly `{ override: string | null }`: a string is the normalized edited
Bridge rule override, while `null` means the Bridge has no edit and the plugin
must retain its own caller-supplied built-in prompt. It never returns the
Bridge built-in prompt, file paths, graph/note data or timestamps. The plugin
rejects malformed responses before changing its locked override record; blank
text is invalid and `null` clears only that owned key.

1. Run the focused checks:

   ```bash
   cd bridge
   node ../plugin/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots ../plugin/node_modules/@types
   node --test test/server.test.ts test/rules.test.ts

   cd ../plugin
   npm run typecheck
   node --test test/bridge.test.ts test/plugin-engine-rule-override-store.test.ts test/plugin-engine-rule-override-bridge-import.test.ts test/plugin-engine-native-read-only-runtime.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. Fakes prove the endpoint is plugin-token
   only, exposes only an override or the explicit built-in marker, preserves an
   old record after malformed input, and applies a saved override before custom
   instructions in a future native runtime. Code-enforced privacy and approval
   behavior remains outside the prompt text. No check reads a real custom rule,
   Logseq DB, Ollama server, model artifact or FileStorage value.

2. If the current Bridge custom rule override is safe to copy into plugin
   FileStorage, open Logseq's Command Palette and run **Logseq AI: Import Plugin
   engine custom rules (beta)**. Expected: a success message confirms the import.
   It must not open a chat, call a model, read/display note data, import the
   Bridge built-in prompt, or select the dormant runtime.

### 4da. Graph-scoped Plugin-engine journals

Bridge 0.28.77 and panel 0.30.85 scope every production Plugin-engine chat
journal to the exact active graph before any native chat route exists. The
FileStorage path uses a domain-separated Web-Crypto SHA-256 digest, never the
graph name itself; a second graph cannot enumerate the first graph's journals.
Both missing Web Crypto and missing Web Locks fail closed. Old unscoped dormant
journals are deliberately neither imported nor enumerated.

1. Run the focused checks:

   ```bash
   cd plugin
   npm run typecheck
   node --test test/engine-chat-store.test.ts test/plugin-engine-native-read-only-runtime.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. Fakes prove that graph names do not appear
   in journal keys, stores for two graphs cannot list one another's chats, and
   the native factory passes its active snapshot-bound graph into the durable
   store. These checks never read a real graph, call Ollama, start a model, or
   retain a test journal.

2. In an open test graph, run **Logseq AI: Check Plugin engine storage (beta)**.
   Expected: success says the temporary test chat was removed. It needs an
   active graph, creates/removes only that graph's empty scoped journal, and
   does not read note text, construct the native runtime, call a model, or
   change the Bridge fallback.

### 4db. Graph-scoped Plugin-engine audit receipts

Bridge 0.28.78 and panel 0.30.86 apply the same opaque active-graph scope to
the future content-free audit journal. Its fixed `audit/receipts.jsonl` file
cannot be listed from another graph; neither graph names nor old unscoped
receipt data are exposed to a future inspector. This remains a dormant native
runtime dependency, not a selected chat/model/UI route.

1. Run the focused checks:

   ```bash
   cd plugin
   npm run typecheck
   node --test test/engine-chat-store.test.ts test/plugin-engine-audit-store.test.ts test/plugin-engine-native-read-only-runtime.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. Fakes prove that the audit store rejects a
   tab-local lock fallback, leaves graph names out of its keys, cannot list a
   second graph's receipts, ignores an old unscoped receipt file, and is given
   the same active graph as the native chat store. No check reads a real graph,
   sends a prompt, contacts Ollama, or retains a durable receipt.

### 4dc. Explicit Plugin-engine native-runtime preflight

Bridge 0.28.80 and panel 0.30.88 add **Logseq AI: Check Plugin engine native
runtime (beta)**. This is the first app-owned construction of the concrete
native factory, but it is only a readiness check: a plugin-owned read-only base
prompt, active graph, explicit graph-bound privacy snapshot, supported DB
schema and graph-scoped adapters are checked, then the runtime is discarded.
It never creates a chat/audit record, lists a model, sends a prompt, imports
Bridge data, or exposes a native chat route.

1. Run the focused checks:

   ```bash
   cd plugin
   npm run typecheck
   node --test test/file-storage.test.ts test/plugin-engine-native-read-only-runtime.test.ts test/engine-chat-store.test.ts test/plugin-engine-audit-store.test.ts
   npm test
   npm run build
   npm run release:check
   ```

   Expected: every command passes. Fakes prove a preflight has no chat, audit,
   or model side effect; missing privacy stops before a DB/model probe; and
   graph-scoped state remains isolated. The checks do not contact Logseq or
   Ollama, download a model, or retain a journal.

2. In a Logseq DB **test graph**, run **Logseq AI: Check Plugin engine native
   runtime (beta)**. Without an explicit matching privacy import, expected:
   a clear failure saying a saved privacy snapshot is required, with no chat or
   model activity—not Logseq DB's raw “file not existed” message. After the
   intentional privacy import in 4cv/4cx, expected: a success message with
   only the number of readable properties. It must not display note text,
   create a chat/audit receipt, call/list a model, or alter the Bridge fallback.

### 4dd. Selected Plugin-engine local chat (read-only beta)

Bridge 0.28.81 and panel 0.30.89 add an explicit **Plugin beta** action and
**Logseq AI: New Plugin engine local chat (beta)** Command Palette command.
The normal **New** action and all existing tabs stay on the Bridge. This route
requires the saved graph-bound privacy snapshot from 4cv/4cx, uses only the
native DB and graph-scoped engine journals, and offers only already-installed
eligible local Ollama models. It does not pull a model or send traffic through
the Bridge, a cloud provider, web search, attachments, fast mode, save-to-page,
or any write path. Matching content-review text is withheld until native review
cards are wired; do not expect an accept/reject card from this beta yet.

1. Run the focused checks:

   ```bash
   cd plugin
   npm run typecheck
   node --test test/layout.test.ts test/plugin-engine-chat-client.test.ts test/plugin-engine-turn-runner.test.ts test/plugin-engine-native-read-only-runtime.test.ts
   npm run build
   npm run release:check
   ```

   Expected: all pass. The client test proves lazy runtime construction, local
   provider mapping, a stable turn ID through tool/audit events, durable final
   messages, cancellation, and refusal of attachments/save/write affordances.

2. In a Logseq DB **test graph** with a completed privacy import, use
   **Plugin beta** (or the Command Palette command). Expected: a new tab with
   the label **Plugin beta**, local-only status, text-only composer, and no
   Bridge controls/save/web/fast controls. If no eligible local model is
   installed, the tab may open with an empty model picker; do not download one
   just for this check. If a model is already installed, a short local test
   message may be sent and **Stop** must cancel it. The Bridge tab must remain
   usable before, during, and after this check.

### 4de. Native Plugin-engine banned-word review cards

Bridge 0.28.82 and panel 0.30.90 connect the selected **Plugin beta** route to
the existing `ChangeCards` UI. The native client holds a per-card in-memory
adapter only: it emits the existing `approval.request`, `approval.resolved`
and `notice` events, and its `decide` method accepts the existing per-item
banned-word choices. The native factory still owns the imported snapshot's
terms and consent audit sink. A card is cancelled if its turn is stopped, its
chat is deleted, or its native tab closes; stale and duplicate answers cannot
resolve it again. This adds no write approval, queue, Bridge model proxy,
cloud route, model pull, attachment, web/fast/save surface or token exposure.

1. Run the focused checks:

   ```bash
   cd plugin
   npm run typecheck
   node --test test/plugin-engine-chat-client.test.ts test/plugin-engine-native-read-only-runtime.test.ts
   npm run build
   npm run release:check
   ```

   Expected: all pass. The client test proves stable card/turn event IDs,
   accept, deny and Abort decisions, duplicate-decision refusal, and Stop/delete
   cancellation. The native-runtime test proves accepted text crosses the
   local-model boundary only after a card answer, denied text is replaced, and
   an aborted review makes no follow-up model call.

2. In a Logseq DB **test graph** with a completed privacy import and an already
   installed eligible local model, add a distinctive global banned word and ask
   **Plugin beta** to find matching note data. Expected: the normal existing
   review card appears in that chat. Choose **Deny** and the local response
   continues without the matching text; choose **Accept** only if you intend to
   send that displayed item to the selected local model; choose **Abort
   question** to stop the turn. Stop, close the native tab, or delete its chat
   while the card waits; none may leave a waiting turn. Do not install or pull a
   model merely to run this check. Confirm an ordinary Bridge tab and its cards
   remain usable.

### 4df. Dormant reviewed native append boundary

Bridge 0.28.86 and panel 0.30.94 add a selected reviewed append_blocks
ToolDef around the injected PluginEngineSdkInsertWriter. It accepts only a
strict, plain-text outline below one privacy-visible block; links, tags,
macros and properties fail before graph access. It renders the shared blocks
approval preview with alwaysAsk, checks parent visibility both before and
after approval, passes an abort signal through to the guarded SDK call, and
records only target UUIDs plus outcome in the injected audit port. Its
immutable plan must originate from that writer. Plugin beta injects this one
definition with the existing card lifecycle; all other native writes remain
unavailable.

Selected get_page results include opaque append-ref handles only for the
current local-model turn. They are not UUIDs and append_blocks refuses any
unknown, stale, or raw parent identifier.

The same handles support update_block. It accepts only one plain-text line and
the existing card must show the exact before/after diff before it can apply.

The Logseq DB host requires the explicit batch option sibling:false for a
child insert; the omitted default creates a sibling. The writer supplies only
that frozen child option. Its sibling-before variant mis-targeted a stale
disposable page during the position matrix, so no sibling/before position is
accepted by this boundary.

1. Run the focused checks: cd plugin; npm run typecheck; node --test test/plugin-engine-sdk-insert-writer.test.ts test/plugin-engine-reviewed-append-write.test.ts; npm run build; npm run release:check.

   Expected: all pass. The tests prove planning is side-effect free, malformed
   outlines, IDs, links, tags and properties fail before the graph guard, an
   aborted request does not call the editor, unknown host confirmation fails
   closed, cards contain the exact proposal, stale target privacy prevents
   mutation, receipts retain no note text, and the writer passes the explicit
   child-only SDK option.

2. A contained disposable-page probe confirmed a nested batch read-back and
   position matrix. This host's deletePage endpoint did not remove those
   synthetic pages, so the probe removed every verified generated root block;
   empty uniquely named test pages may remain. Do not import or invoke this
   adapter from Plugin beta. Before activation, run the remaining M4 Sandbox
   probes for tags, links and DB properties, then add a selected route only
   after its host lifecycle, recovery and panel coverage are ready.

## Guard: no Chrome built-in AI or speech recognition in the plugin

Why: on 2026-12-01 Logseq's page stopped answering DevTools right after a probe
called these APIs (HANDOFF §7). Nothing to click; this only checks the code.

```bash
cd plugin && node --test test/banned-browser-apis.test.ts
```

Expected: `pass 1`. If it fails, the message lists the file and line that names
`LanguageModel`, `Translator`, `Summarizer`, `LanguageDetector` or
`(webkit)SpeechRecognition`. Remove that use; don't loosen the test.

## Refactoring Phase 1: tooling and rules

This phase adds development-only checks and a behavior-preserving format pass. It does not contact
Logseq, write to a graph, install a model, or change a Logseq setting.

1. Install the pinned root tooling without lifecycle scripts, then run the root gates:

   ```bash
   npm ci --ignore-scripts
   npm run verify
   ```

   Expected: lint succeeds using `eslint-suppressions.json`, Prettier reports all matched files
   formatted, and the core, Bridge, and plugin typechecks pass. Run `npm run lint:prune` only after
   deliberately removing existing lint violations; do not hand-edit the suppression baseline.

2. Run the plugin behavior gates:

   ```bash
   cd plugin
   npm ci --ignore-scripts
   npm test
   npm run build
   ```

   Expected: all 306 unit tests and the production build pass. The build stages ignored copies of
   the Bridge and core into `plugin/bridge/` and `plugin/core/`.

3. Run the Bridge behavior suite outside the Claude Code sandbox, where local-port tests are
   permitted:

   ```bash
   cd bridge
   node --test --test-timeout=60000 "test/**/*.test.ts"
   ```

   Expected: all 395 tests pass. The API-timeout warning assertion is timing-sensitive; if it fails
   alone, rerun that file before diagnosing a regression.

4. The Playwright visual suite is deliberately not updated in this phase. Its baseline currently
   has 34 screenshot mismatches and 2 behavioral assertions; investigate those separately rather
   than accepting new snapshots during a tooling-only change.

## Refactoring Phase 2: shared property-write rules

This behavior-preserving refactor moves the shared writable-property boundary and URL/text
normalizers into `core/src/tools/write-rules/`. It does not contact Logseq or write to a graph.

1. Characterize all three property-value validators and the two Bridge property-lookup paths:

   ```bash
   node --test core/test/write-rules.test.ts bridge/test/properties.test.ts plugin/test/plugin-engine-reviewed-metadata-write.test.ts
   ```

   Expected: 18 tests pass. The two Bridge paths still accept a URL-shaped value such as
   `javascript://example.test/action`; the browser-local metadata writer rejects it and accepts a
   canonical HTTP(S) URL. Blank property names retain their existing, distinct Bridge error paths.

2. Run the development gates and behavior suites:

   ```bash
   npm run verify
   cd plugin && npm test && npm run build
   cd ../bridge && node --test --test-timeout=60000 "test/**/*.test.ts"
   ```

   Expected: the root checks, plugin test/build, and Bridge suite pass. Run the Bridge command
   outside the sandbox because it binds localhost.

3. **Compatibility decision (2026-12-13):** the user chose to retain the Bridge legacy URL
   normalizer. Do not replace it with the strict HTTP(S) normalizer unless the user explicitly
   reverses that decision; it would reject values that the Bridge currently accepts.

## Refactoring Phase 3a: DOM toolkit, TabStrip/PopupMenu pilots, anchored overlays, modals, and core toolkit

This behavior-preserving slice introduces browser-safe DOM primitives and moves the Panel tab row
into `panel/tab-strip/`, then makes PopupMenu, ContextPopover, PanelMount, and ModalDialog lifecycle-owned consumers;
Chat settings, Engine, and Bridge controls all use the one ModalDialog shell.
ContextPopover keeps its dismissal listeners and asynchronous sidebar discovery with the component; PanelMount keeps
its host observer and pointer listeners there; and both overlays share pure anchored-placement and maximum-height
helpers. ModalDialog owns backdrop dismissal, initial-focus Escape handling, focus return, and cleanup; Chat settings
is its first consumer and keeps edits in a draft until the user applies them. It also centralizes the first browser-safe
core guards, fallback error formatting, text/tag formatting, optional-object construction, and tool-error catalog
entries. It does not contact Logseq, write to a graph, install anything, or change a plugin setting.

1. Run the focused DOM and layout unit tests:

   ```bash
   cd plugin
   node --test test/tab-strip.test.ts test/layout.test.ts test/anchored-overlay.test.ts test/panel-mount.test.ts
   ```

   Expected: 30 tests pass. The tests cover tab presentation, roving keyboard navigation, anchored
   overlay placement and clearance, panel resize geometry, and the DOM helper's rejection of event-handler and
   inline-style attributes.

2. Build the UI harness and run its focused browser regression:

   ```bash
   npm run build:ui
   ./node_modules/.bin/playwright test -c playwright.config.ts --grep "tab strip labels icon controls|panel mount attaches"
   ```

   Expected: the harness build succeeds and two Chromium tests pass. They verify labelled icon controls and
   ArrowLeft/ArrowRight tab selection, plus PanelMount's host attachment, visibility, side move, and cleanup.

3. Run the PopupMenu browser regressions:

   ```bash
   cd plugin
   npm run build:ui
   ./node_modules/.bin/playwright test -c playwright.config.ts --grep "model picker|Context picker"
   ```

   Expected: three Chromium tests pass. They retain source labels and model selection, then prove
   ArrowUp/ArrowDown wrapping and Escape focus restoration across enabled menu items, plus the Context
   picker's shared anchored placement.

4. Run the Chat settings modal regression:

   ```bash
   cd plugin
   npm run build:ui
   ./node_modules/.bin/playwright test -c playwright.config.ts --grep "Chat settings keeps"
   ```

   Expected: the harness build succeeds and one Chromium test passes. It verifies that Escape closes the initially
   focused dialog and that a switch change is discarded when the close control is used instead of Apply.

4a. Run the Engine and Bridge dialog regressions and their pure-state unit tests:

```bash
cd plugin
node --test test/engine-control-status.test.ts test/bridge-control-view.test.ts test/dom-feedback.test.ts
npm run build:ui
./node_modules/.bin/playwright test -c playwright.config.ts --grep "Engine controls|Bridge controls|clicking Engine"
```

Expected: 25 unit tests and 12 Chromium tests pass. The unit tests cover every runtime status, Codex
choice and install-offer rule, every Bridge view (managed, manual, stopped service, unsupported launcher,
offline, no token, checking), the setup-command rows, and how a failed control call is explained. The
Chromium tests compare each dialog's full accessibility tree (text, roles, names, checked radios) and check
Escape, the close button and the backdrop with focus returned to the Engine button, the Codex switch, copying
install/uninstall commands, and that controls stay disabled while the Bridge restarts. Before this rewrite the
harness could not open the Bridge dialog at all; `window.__lsaiFixture.openBridgeControls(scenario)` now does.

Optional live check in the test instance (dev graph): open the panel and click **Engine** under the composer. The
dialog lists the browser-local model, Ollama, the Bridge service, the Bridge CLI and Codex with live status. Escape,
the × button and a click on the dimmed backdrop each close it, and Escape returns focus to the Engine button. Do not
press Restart Bridge there: the Bridge serves the real graph.

One visible difference is intended: in the "Bridge connection is not configured yet" state, a "command copied"
confirmation is now grey like everywhere else instead of red. Notices carry an explicit tone instead of being
colored by whether their text starts with "Could not".

5. Optional manual check after a normal plugin build and reload: open a second tab, move between
   tabs with Left and Right, then close one. The selected chat, focus, labels, drag behavior, and
   split layout should remain unchanged.

6. Run the shared core helper tests and the focused plugin consumers:

   ```bash
   node --test core/test/input-schema.test.ts core/test/shared-guards.test.ts core/test/shared-objects.test.ts core/test/shared-text-format.test.ts core/test/tool-errors.test.ts
   cd plugin
   node --test test/core-content-review.test.ts test/core-editor-tools.test.ts test/core-graph-read-rendering.test.ts test/core-graph-read-tools.test.ts test/core-graph-write-text.test.ts test/plugin-privacy-snapshot-store.test.ts test/plugin-read-only-tools.test.ts test/engine-chat-store.test.ts test/gpu-worker-client.test.ts test/native-huggingface-chat.test.ts test/plugin-engine-audit-store.test.ts test/plugin-engine-reviewed-append-write.test.ts test/plugin-engine-reviewed-block-structure-write.test.ts test/plugin-engine-reviewed-metadata-write.test.ts test/plugin-engine-reviewed-page-write.test.ts test/plugin-engine-reviewed-update-write.test.ts test/plugin-engine-rule-override-store.test.ts test/plugin-engine-sdk-insert-writer.test.ts test/plugin-engine-tool-loop.test.ts test/plugin-engine-user-instructions-store.test.ts test/sdk-graph-port.test.ts
   ```

   Expected: 9 core tests and 107 focused plugin tests pass. They establish that the shared
   non-array-object/UUID guards, fallback error message, optional-object construction, UUID/limit
   schema fragments, SDK query/error boundary, and truncation, tag, preview, noun formatting, and
   approval-boundary error preserve the existing graph, storage, GPU, read-tool, review, tool-loop,
   native-chat, and write boundaries.

7. Run the Bridge writer consumers separately in a localhost-capable environment:

   ```bash
   cd bridge
   node --test --test-timeout=60000 test/advanced-graph-tools.test.ts test/write.test.ts test/save-chat.test.ts
   ```

   Expected: 48 tests pass. It confirms the Bridge receives the same approval-boundary and UUID
   validation messages as the shared core and browser-local writers, including the shared singular/plural
   receipt labels and saved-chat preview truncation.

## Panel 0.30.129 (plugin 0.1.99): dialog and popover fixes found during Phase 3

Fixes for bugs found while moving the Engine and Bridge dialogs onto ModalDialog. No graph writes, no
settings changes, nothing installed.

- **Bridge controls are reachable again.** No button opened them; the Engine dialog now has **Bridge
  controls** next to Refresh status.
- **No token: the Bridge dialog no longer hangs on "Checking bridge status".** It probes the Bridge URL and
  says what to do next.
- **Setup commands appear in Logseq 2.0.** Logseq 2.0 gives a plugin's files as
  `lsp://logseq.com/external/<folder>/...`, not `file://`, so the dialog showed no command. Both forms are
  accepted now. A command is still refused for any other host, a relative path, a `..` segment or a control
  character, because it is pasted into a terminal.
- **Action results stay visible.** "Restart Bridge finished." was wiped by the status reload that follows.
  Now it stays, unless that reload fails.
- **Escape still closes a dialog after a button redraws it.** The redraw removed the focused button, and
  Escape then went nowhere.
- **Outside clicks close the Context popover and the menus again** (a regression from Phase 3a). The plugin
  runs in an iframe, so `instanceof Node` was false for Logseq's own elements; a shape check replaces it.

1. Unit and browser tests:

   ```bash
   cd plugin
   node --test test/bridge-setup.test.ts test/engine-control-status.test.ts test/dom-feedback.test.ts
   npm run build:ui
   ./node_modules/.bin/playwright test -c playwright.config.ts --grep "Engine controls|Bridge controls|Chat settings keeps"
   ```

   Expected: 18 unit tests and 13 Chromium tests pass.

2. In Logseq (test instance, after `npm run build` and a plugin reload; the panel shows 0.30.129):
   1. Click **Engine** under the composer, then **Refresh status**. When the status reloads, press
      Escape. The dialog closes and focus returns to the Engine button.
   2. Open **Engine** again, then **Bridge controls**. The Engine dialog closes and Bridge controls open. Under
      "Set up or repair" there is a `bash '…/plugin/scripts/install-macos.sh'` command with a Copy button.
      Do not press Restart Bridge or Install at login here: the Bridge serves the real graph.
   3. Click **Context**, then click anywhere in the page outside the panel. The popover closes. Do the same
      with the review-mode menu.
   4. Optional, only in a Logseq profile without a Bridge token: open Bridge controls. They show "needs a
      token" (Bridge answering) or "not running" within a few seconds, never a permanent "Checking".

A Bridge older than 0.28.106 answers the Bridge controls with "Login-agent control is unavailable in this
bridge process". The dialog then shows the manual setup commands, which is expected.

## Panel 0.30.131 (plugin 0.1.101): end of Refactoring Phase 3

Pure refactor, no behavior change. The Markdown renderer for model output, the line icons, the context ring and
the Mermaid diagrams now use the toolkit's `createElement`, `createButton` and new `createSvgElement`; the plugin
logs through one logger (`[Logseq AI]` plus an optional scope such as `[native]`); the Apps and Inbox chat ids
live once in `core/src/contracts/fixed-chats.ts`; the Global prompt editor uses core's instruction limits. The
rendered output of a Markdown sample covering every feature, the chips' targets, the icons and the rings were
captured before and after and are identical.

1. Tests:

   ```bash
   cd plugin
   node --test test/markdown-table.test.ts
   npm run build:ui
   ./node_modules/.bin/playwright test -c playwright.config.ts --grep "model Markdown renders"
   cd ../bridge
   node --test --test-timeout=60000 test/mcp-clients.test.ts test/worker.test.ts
   ```

   Expected: 2 table tests, 1 Chromium test and the Bridge tests pass. The Chromium test renders model Markdown
   with a script tag, an image, a `javascript:` link and references, and checks that no link, image or markup
   element is created and that each chip opens exactly the page, block or URL it shows.

2. In Logseq (test instance, panel shows 0.30.131): open a chat with a formatted answer (a table, a list, a
   link, a `[[page]]` reference). It looks as before; clicking a page chip opens that page. In DevTools, plugin
   log lines start with `[Logseq AI]` (the old `[logseq-ai]` prefix is gone).

## Panel 0.30.130 (plugin 0.1.100): settings cards on the shared toolkit

The three cards the panel adds to Logseq's plugin-settings page (API keys, browser-local models, privacy rules)
now use the shared DOM toolkit and one settings-page watcher instead of three copies. Their DOM was captured in
45 states before the rewrite and compared after it: identical except for the fix below and an empty `class=""`
the privacy-level options no longer carry. Two bugs found on the way are fixed:

- **Save static rules saved the old rules.** Clicking the button moved focus to it, and the first redraw refilled
  both fields from the stored policy before they were read. Edits to the static deny/allow rules were lost.
- **A plugin reload could leave a second API keys or models card.** A check queued by Logseq's re-render ran
  after the old plugin stopped and mounted a card nobody removed. A stopped watcher now mounts nothing.

No graph writes, no settings changes, nothing installed.

1. Unit and browser tests:

   ```bash
   cd plugin
   node --test test/settings-cards.test.ts
   npm run build:ui
   ./node_modules/.bin/playwright test -c playwright.config.ts --grep "API keys card|browser-local models card|privacy card|settings cards follow"
   ```

   Expected: 7 unit tests and 4 Chromium tests pass. The unit tests cover the outdated/offline Bridge message,
   download sizes, the note-search button and steps, every model-row state, each privacy edit, and static-rule
   lines. The Chromium tests compare each card's accessibility tree, save a key on Enter, show save failures, ask
   before deleting a model, save edited static rules, and check that the watcher follows a re-rendered page, a
   graph change, and mounts nothing after it stops.

2. In Logseq (test instance, after `npm run build` and a plugin reload; the panel shows 0.30.130):
   1. Open **Settings → Plugin settings** from the gear under the composer. Under "API keys", "Browser-local
      Hugging Face models" and "Privacy" there is exactly one card each.
   2. Reload the plugin from Logseq's plugin list (or `LSPluginCore.reload('logseq-ai-panel')` in DevTools) while
      the settings page is open. Each card is still there exactly once.
   3. Only in the "AI Sandbox" graph, because the privacy policy is also sent to the Bridge: type a line into
      **Static deny rules**, press **Save static rules**, close and reopen Settings. The line is still there.
      Remove it again the same way.

## Panel 0.30.132 (plugin 0.1.102), Bridge 0.28.107: end of Refactoring Phase 4 (typed Bridge events)

Refactor with one deliberate tightening. Every event a chat's log carries is now one typed contract,
`core/src/contracts/bridge-events.ts`. The Bridge, the shared ToolRunner and approval queue, and the browser-local
engine all emit against it, and the compiler checks each event's data. The panel checks each event once, where it
arrives (the live stream, the long-poll fallback and a chat's stored activity), with
`core/src/contracts/bridge-event-parser.ts`. That check also covers approval cards (`approval-view-reader.ts`), turn traces
(`core/src/observability/turn-trace-reader.ts`, moved from chat-view) and Inbox cards. The 36 `String()`/`Number()`
conversions and casts in chat-view, approval-cards, panel-shell, bridge-channels and panel-requests are gone.
The chat, settings, Codex, API-key and Inbox wire types the plugin had copied now live once in core
(`chat-records.ts`, `bridge-settings.ts`, `bridge-api.ts`, `inbox-jobs.ts`).

The tightening: an event of an unknown type, or with missing required fields, is now dropped at the boundary
rather than half-rendered. This covers a card without an id or body, a rename without a page UUID, and an
approval result with an unknown outcome. An unknown event still advances the stream cursor, so nothing is fetched twice. A turn's
lifecycle events (start, end, text) never fail the check, so a reply always ends in the panel.

Also in this phase, the Playwright baseline is green again (76/76). The 32 panel screenshots were updated
(the composer row moved when the old chat gear was removed), and three outdated assertions now match the
current UI: web-search order, the turn inspector collapsed by default, and the 132 px thinking box.

1. Tests:

   ```bash
   cd plugin
   node --test test/core-bridge-events.test.ts
   npm test
   npm run build:ui
   ./node_modules/.bin/playwright test -c playwright.config.ts
   cd ../bridge
   node --test --test-timeout=60000 "test/**/*.test.ts"
   ```

   Expected: 6 contract tests (typed and defaulted data; wrong-type fields dropped, never passed on raw; unknown
   types keep the cursor; requests that act on Logseq need every field; cards checked down to their body; a trace
   holds identifiers and numbers only, for its own turn), 360 plugin tests, 76 Chromium tests (the UI fixtures now
   pass through the same check) and 399 Bridge tests.

2. In Logseq (test instance, panel shows 0.30.132), with the browser-local engine: ask a question about a page.
   The status line, thinking, tool steps, the reply and its note-source chips appear as before. Ask for a small
   change in the Demo graph: the change card appears, Apply applies it, and the card shows its result.

3. With the Bridge (real graph, so read-only): ask a question that reads notes. The tool steps, the reply, the
   turn inspector (click its header) and the elapsed time in the footer appear as before. Close and reopen the
   chat tab: the saved activity replays in place. Do not test writes here.

## Panel 0.30.133 (plugin 0.1.103): voice input with Parakeet Ultra

A mic button in the chat composer. Speech is transcribed on this Mac by Parakeet Ultra (Moondream's
post-trained NVIDIA Parakeet TDT 0.6B v3; 25 European languages including Ukrainian, Russian and English), and
the text lands in the draft at the caret. Nothing is sent until you press Send. The model is the WebGPU ONNX
build `ryusei-46/parakeet-ultra-ONNX-WebGPU`, pinned to commit `9c2bb9b` with SHA-256 for its four files
(0.5 GB: an int4 encoder that runs on WebGPU, an fp32 decoder + joint network that runs on WASM, and the
vocabulary). The model files contain no code; ONNX Runtime Web, already bundled for transformers.js, runs them.

How it behaves:

- The model downloads only from Settings → Browser-local models → **Voice input on this Mac**. The mic
  button never downloads: if the model is missing it says where to install it.
- Clicking the mic opens the microphone through Logseq's window (the plugin frame has no mic permission), and
  the model starts loading into the GPU worker while you speak. Click again to stop; the recording is decoded to
  16 kHz mono and transcribed. A dictation stops by itself after 5 minutes; long ones are cut into ≤30 s pieces
  at the quietest moment.
- The GPU worker holds one model at a time: dictation unloads the chat model and the note-search model, and
  using either unloads the speech model. 90 s after the last dictation the speech model is released.
- The recording stays in memory only: it is never stored, and only the text goes to the draft.

1. Tests:

   ```bash
   npm run lint && npm run format:check && npm run typecheck
   cd plugin
   node --test test/speech-features.test.ts test/speech-decoding.test.ts test/speech-model-session.test.ts test/dictation-decisions.test.ts
   npm test
   npm run build
   ./node_modules/.bin/playwright test -c playwright.config.ts
   ```

   Expected: the speech tests check the FFT against a direct DFT, the Slaney mel filters, feature frames and
   per-bin normalization, the TDT greedy rules (blank, durations, the 10-token cap, abort), the vocabulary and
   byte-token detokenizing, the segment cuts, the load/idle-release session and caret insertion; 414 plugin
   tests and 79 Chromium tests pass.

2. In Logseq (test instance, panel shows 0.30.133): Settings → plugin settings → Browser-local models.
   A **Voice input on this Mac** section lists Parakeet Ultra (not installed). Before installing, click the mic
   in a chat composer: a notice says the model is needed and where to install it; no download starts.

3. Tick Parakeet Ultra and wait for the download (~0.5 GB, with progress). It shows as installed.

4. Click the mic. The first time, macOS asks whether Logseq may use the microphone: allow it. The button
   turns red and pulses, and the notice counts `Listening 0:03 · click the mic to stop`. Say a sentence in
   English, click the mic again: `Transcribing on this Mac…`, then the text appears in the draft at the caret
   and nothing is sent. Repeat in Ukrainian. Put the caret in the middle of a draft and dictate: the text goes
   in there, with spaces on either side.

5. Dictate for about 45 s: the whole speech is transcribed (two segments joined). Click the mic and stop at
   once: `That recording was too short to transcribe.`

6. Memory: in Activity Monitor, watch Logseq's GPU process while dictating (rises by about 0.5–1 GB) and
   again 90 s after the last dictation (falls back). Send a chat message to the browser-local chat model after
   dictating: the speech model is unloaded and the chat model loads.

7. If macOS denied the mic: the notice points to System Settings → Privacy & Security → Microphone.

Things to watch in this first real run (the model has not run in this repo's tests, which use synthetic
inputs): the encoder on WebGPU (an error at the first transcription would show here), the decoder's integer
input types (read from the model at load), and how long the WASM decoder steps take for a long dictation.

## Panel 0.30.134 (plugin 0.1.104): dictation reports the microphone and its level

The first real dictation returned "No speech was recognized." Checked step by step on 2026-12-15: the
pipeline transcribes `say`-generated English and Ukrainian word for word (Node, CPU); the encoder on Logseq's
WebGPU matches the CPU output (largest difference 4×10⁻⁷, 1.1 s vs 2.8 s); and the same sentence recorded through
Logseq's MediaRecorder (Opus) and decoded back to 16 kHz still transcribes word for word. The microphone was
"Default - AirPods", peaking at −50 dB in a quiet room. So the model most likely got near-silence.

Now the recording is measured before the model sees it. If it never rises above −40 dB, the panel says
the microphone (by its macOS name) recorded only silence, and the model is not run. An empty transcript names
the microphone and its loudest level. Each dictation logs `[Logseq AI][dictation] recording` with the
device, seconds and peak dB to the console (counts only; no audio, no text).

1. Tests: `cd plugin && node --test test/dictation-decisions.test.ts && npm test` (416 tests).
2. In Logseq (panel 0.30.134): dictate a sentence. If it fails, the notice names the microphone and the level; the
   console shows the `recording` line. With AirPods as the input, wait a second after clicking the mic before
   speaking (the headset switches its mic on), or choose the MacBook microphone in System Settings → Sound → Input.

## Panel 0.30.135 (plugin 0.1.105): dictation says when macOS blocks Logseq's microphone

The second real dictation logged `peakDecibels: -120`: every sample was exactly zero. Logseq 2.0.4 is signed with
the hardened runtime but without the `com.apple.security.device.audio-input` entitlement (`codesign -d
--entitlements - /Applications/Logseq.app`). Opened from the Dock, Logseq is itself responsible for microphone
access, so macOS blocks it without asking: no prompt, no entry under Privacy & Security → Microphone, and
getUserMedia still succeeds but delivers zeros. The test instance gets real audio because
`~/LogseqDB-AI/LogseqDB-AI.command` starts Logseq's executable from Terminal, and macOS then applies Terminal's
microphone permission.

An all-zero recording now says so and gives the workaround; the model is not run.

1. Tests: `cd plugin && node --test test/dictation-decisions.test.ts && npm test` (417 tests).
2. Main Logseq opened from the Dock: dictate. The notice says macOS is blocking Logseq's microphone.
3. Quit Logseq, start it from Terminal with
   `nohup /Applications/Logseq.app/Contents/MacOS/Logseq >/dev/null 2>&1 &`, and dictate again: the text arrives
   in the draft. (Terminal must be allowed under Privacy & Security → Microphone; macOS asks the first time.)

Lasting fix: Logseq's build adding the microphone entitlement (to be reported upstream). Re-signing the app
locally with the entitlement would also work, but it changes the installed app and must be redone after each update.

## Panel 0.30.139 (plugin 0.1.109): a second voice model and when to free its memory

Settings → Voice input now picks the mic's model: **Parakeet Ultra** (default; 25 European languages incl. Ukrainian
and Russian; 0.5 GB download, ~0.9 GB loaded) or **Cohere Transcribe 2 Nano** (14 languages, no Ukrainian or
Russian; 0.37 GB, ~0.6 GB loaded). **Free the voice model's memory** replaces the fixed 90 s: right after each
dictation, after 1 (default), 5 or 15 minutes, or keep it loaded. Both models are installed or deleted with their
tick boxes under Browser-local models → Voice input on this Mac. Nothing changed in the Bridge.

1. Gates: `npm run lint && npm run typecheck`; `cd plugin && npm test && npm run build && npm run test:ui`.
2. Reload the plugin (the bundle is `?__v__=0.1.109`). Settings → Browser-local Hugging Face models → Voice input on
   this Mac lists both models with their languages, memory and load time (about 3 s for Parakeet Ultra, 5–15 s for
   Nano), and the section text says the first load after installing takes longest. Tick **Cohere Transcribe 2 Nano**: it downloads
   375 MB, each file checked against its pinned SHA-256, and shows Installed.
3. Settings → Voice input → Voice model: **Cohere Transcribe 2 Nano**. Dictate an English sentence: the text arrives
   in the draft (the first load takes 5–15 s, mostly while you speak). Dictate in German or Spanish: same, without
   choosing a language. Ukrainian gives wrong text with Nano (not one of its languages); switch back to Parakeet
   Ultra for it.
4. Pick a voice model whose tick box is empty and press the mic: the notice says the picked model is not installed;
   nothing downloads.
5. Free the voice model's memory → **Right after each dictation**. Open Activity Monitor (Memory tab, search
   "Logseq"). Dictate once: while it transcribes, "Logseq Helper (GPU)" grows by about 0.6 GB (Nano) or 0.6 GB plus
   ~0.3 GB in "Logseq Helper (Renderer)" (Parakeet); within a few seconds of the text arriving both fall back. The
   next dictation loads the model again (about 3 s for Parakeet, 5–15 s for Nano).
6. **Keep it loaded**: after a dictation the memory stays; the next dictation starts transcribing at once. Asking a
   browser-local chat model something still frees it (they never share the GPU).
7. **After 1 minute** (default): the memory falls back about a minute after the last dictation.
8. Untick a voice model while it is loaded: it is released first, then its files are deleted.

## Panel 0.30.137 (plugin 0.1.107), Bridge 0.28.108: Logseq + Mic for the macOS microphone

Verified before building it: an AppleScript app made with `osacompile`, given a bundle identifier and signed ad hoc,
opened through `open` (as the Dock does), started a throwaway Logseq profile. macOS asked once for the launcher, and
that Logseq got real sound (-39 dB) although the launcher had already quit; opened again, it got sound with no prompt.

`bridge/scripts/make-logseq-launcher-macos.sh` builds `~/Applications/Logseq + Mic.app` that way, with Logseq's icon,
and puts it in the Dock in Logseq's place (same position; the old Dock is saved first in
`~/Library/Application Support/Logseq + Mic/`). The launcher starts Logseq, brings its own Logseq to the front when
clicked again, and says "quit Logseq first" when Logseq was opened another way (a second profile started with
`--user-data-dir`, like the test instance, is ignored). The Bridge runs the same script for the panel
(`POST /v1/microphone-launcher` with `confirm: true`, plugin token only, fixed arguments, no shell).

The panel checks the first 1.5 s of a recording: exact zeros stop it, and on macOS a dialog explains the block. With a
Bridge that has the route it offers **Set up Logseq + Mic** and then asks you to quit Logseq and reopen it from the
Dock; without one (or with an older Bridge) it shows the Terminal command (**Copy command**) and **Open the guide**
(README → Voice input).

1. Gates: `npm run lint && npm run typecheck && npm run typecheck:bridge`; `cd plugin && npm test && npm run test:ui`
   (82 UI tests: zeros without a Bridge, the one-click setup, and a failing setup falling back to Terminal);
   `cd bridge && node --test --test-timeout=60000 test/microphone-launcher.test.ts test/server.test.ts` (outside the
   sandbox; on macOS it builds the app into a temporary home and edits a fake Dock file, never the real Dock).
2. `cd plugin && npm run build`, then restart the Bridge (panel → Bridge → Restart, or
   `launchctl kickstart -k gui/$(id -u)/local.logseq-ai.bridge`); it reports 0.28.108.
3. In the Logseq you opened from the Dock: press the mic. Within about two seconds recording stops and the dialog
   "macOS blocks Logseq's microphone" offers **Set up Logseq + Mic**.
4. Click it. The Dock blinks once; the Logseq icon in the Dock now says "Logseq + Mic" on hover (same place, same
   icon); the dialog says to quit Logseq and open it again from the Dock.
5. Quit Logseq (⌘Q) and click that Dock icon. Logseq opens, no Terminal window. Press the mic: macOS asks whether
   "Logseq + Mic" may use the microphone; click **Allow**. Speak and stop: the text arrives in the draft.
6. Click the Dock icon again: the open Logseq comes to the front (no dialog, no second window).
7. Open Logseq from Spotlight instead while it is closed, press the mic: the dialog now says Logseq + Mic is set up
   but this Logseq wasn't opened by it.
8. Without a Bridge (stop it, or use an engine-only panel): the dialog shows the Terminal command instead. Running it
   by hand gives the same result and prints the Dock backup path and the command that puts the Dock back.

Undo: `defaults import com.apple.dock "<backup printed by the script>" && killall Dock`, delete
`~/Applications/Logseq + Mic.app` and its entry under Privacy & Security → Microphone. The test launcher from the
experiment is listed there as "Logseq Mic Test" (`tccutil reset Microphone local.logseq-ai.mic-test` also removes it).

## Panel 0.30.140 (plugin 0.1.110): the approval pill shows the opened chat's own mode

Fixed: a saved chat opened from the list into an empty tab kept showing the tab's earlier approval mode. The pill could
say **Review changes** while that chat auto-approved every change. The model, effort, engine, web, fast and approval
controls are now one component (`plugin/src/chat/model-controls/`); nothing else about them should look or act
differently.

1. Gates: `npm run verify`; `cd plugin && npm test && npm run test:ui` (84 UI tests).
2. `cd plugin && npm run build`, then reload the plugin in Logseq. The status line shows panel 0.30.140.
3. In the **AI Sandbox** graph, start a chat with a Bridge model. Click the approval pill → **Auto-approve new
   blocks**, then send "Say hi". The pill says **New blocks auto**.
4. Close that tab, so a new empty chat is left. Its pill says **Review changes** (or **Global: …** if you set a
   global default).
5. Open the first chat from the chat list. The pill changes to **New blocks auto**. Before the fix it did not change.
6. Switch between Claude, Ollama and a browser-local model: the Engine label follows, Web search is greyed out for a
   model that cannot search, and the fast-mode bolt shows only for Claude Opus.

## Panel 0.30.141 (plugin 0.1.111): note index store v3 needs one rebuild

The saved note index now uses full-word field names, so an index built by an earlier version is ignored until you
rebuild it. Building deletes the old files. The embedding model is not downloaded again.

1. Gates: `npm run verify`; `cd plugin && npm test`.
2. `cd plugin && npm run build`, then reload the plugin in Logseq. The status line shows panel 0.30.141.
3. In the **AI Sandbox** graph, open the plugin settings. The note index shows as not built.
4. Build the index there and wait until it finishes.
5. Ask a browser-local model about something in a note. The answer uses that note.
6. Reload the plugin and ask again. It still finds the note, without another build.
7. Repeat step 4 in every other graph where you use note search.

## Panel 0.30.142 (plugin 0.1.112), Bridge 0.28.109: size and complexity errors cleared

A large internal rewrite that should look and act as before. The automated tests use fakes, so this list covers what
only a real Logseq shows. Use the **AI Sandbox** graph.

1. Gates: `npm run verify`; `cd plugin && npm test && npm run build && npm run test:ui` (84 UI tests); Bridge tests
   outside the sandbox: `cd bridge && node --test --test-timeout=60000 "test/**/*.test.ts"` (406 tests).
2. Restart the Bridge (`launchctl kickstart -k gui/$(id -u)/local.logseq-ai.bridge`) and reload the plugin in Logseq.
   The status line shows panel 0.30.142; a Bridge-only panel also shows bridge 0.28.109.
3. Send "Say hi" to a Claude, a Codex, an Ollama and a browser-local model. Each reply streams and ends with its model
   and time. Press Stop in the middle of a long one.
4. Ask a Bridge model to add a block to today's journal. Reject the card, ask again and apply it. Repeat with a
   browser-local model.
5. Ask a Bridge model to update a block, add a tag, set a property, move a block, rename a test page and delete it.
   Check each card, and the page after Apply.
6. Write a block with `@ai` and a question. The answer appears in the Inbox or in the page, as your settings say.
7. Drag a tab to the right edge to split the panel, drag the line between the chats, then drag the tab back.
   ⌘T, ⌘E, ⌘Q and ⌘W open, switch and close tabs.
8. Open a saved Bridge chat from the list while the default model is browser-local. It opens with its messages.
9. Open **Global prompt**, change the text, press Esc twice, then open it again: the change is gone.
10. Switch graphs, close and reopen the panel, and reload the plugin: the tabs come back.
11. Build or refresh the note index, and dictate a sentence if you use voice input.

## Bridge 0.28.110: Codex keeps a session per chat

Codex now continues its own saved session, like Claude, instead of getting the whole chat again with every message.
The Bridge tests use a fake Codex; the steps below need a Codex plan with usage left. Use the **AI Sandbox** graph.

1. Gates: `npm run verify`; outside the sandbox `cd bridge && node --test --test-timeout=60000 "test/**/*.test.ts"`
   (413 tests).
2. Restart the Bridge (`launchctl kickstart -k gui/$(id -u)/local.logseq-ai.bridge`). The panel shows bridge 0.28.112,
   and `node bin/logseq-ai-bridge.ts doctor` (in `bridge/`) says `ok` for `codex flags`.
3. In a new chat with a Codex model, send "Remember the number 4182" and then "Which number?". It answers 4182.
4. Count the Bridge's sessions from the repository root. Expect at least 1:

   ```bash
   grep -rl --include="*.jsonl" "codex-cwd" "${CODEX_HOME:-$HOME/.codex}/sessions" | wc -l
   ```

5. Ask Codex to read a page with its tools, and to add a block to it. The usual card appears; apply it. This checks
   that tools still work in a resumed session.
6. Restart the Bridge and ask "Which number?" again. It still knows.
7. Pick another Codex model in the same chat and ask again. It still knows, in a new session.
8. Delete the chat and repeat step 4. The count goes down, to 0 if no other chat has used Codex. Your own Codex
   sessions are still listed in Codex.

## Panel 0.30.143 (plugin 0.1.113), Bridge 0.28.112: a denied block becomes `[removed]`

The model no longer reads that a block was removed because of a banned word. Use the **AI Sandbox** graph.

1. Gates: `npm run verify`; `cd plugin && npm test && npm run build`; the Bridge tests outside the sandbox.
2. Restart the Bridge and reload the plugin in Logseq. The status line shows panel 0.30.143.
3. Add a test word to the banned words in Settings, and write it in one block of a test page.
4. Ask a Claude model to read that page and repeat each line exactly. Press **Deny** on the card. The reply shows
   `[removed]` for that block. Repeat in a new chat with a browser-local model.
5. Take the test word off the list again.

## Panel 0.30.144 (plugin 0.1.114), Bridge 0.28.113: memory in topics, saved by itself

Use the **AI Sandbox** graph. A note index adds found notes to messages, and then memory asks first. For steps 2–5 use
a graph without a note index, open a page without properties (a journal page works) and keep the page's text out of
Context.

1. Gates: `npm run verify`; `cd plugin && npm test && npm run build && npm run test:ui`; the Bridge tests outside the
   sandbox. Then restart the Bridge (`launchctl kickstart -k gui/$(id -u)/local.logseq-ai.bridge`) and reload the
   plugin. The status line shows panel 0.30.144 and bridge 0.28.113.
2. **Saves by itself:** in a new Claude chat, send "I prefer short answers without introductions." No card asks.
   A line **Remembered: …** with **Undo** appears, and the page "AI Memory" has the memory under a topic.
3. **Undo:** press it. The line says `undone` and the memory is gone from the page, with the topic if it was new.
4. **Update:** in a new chat say "I work on the Atlas project", then in another "Atlas is finished, I work on Borealis
   now". The second one updates the first memory instead of adding another.
5. **Used later:** in a new chat ask "What am I working on?". It answers without searching your notes.
6. **Asks after reading notes:** ask Claude to read a page, then tell it something lasting. The **Remember** card waits
   for you, and so does every later memory in that chat.
7. **Topics stay short:** set **Memory sent with each message** to 250 words and fill one topic on the page with more
   than that. Ask about something in it: the steps show "reading memory" and the answer is right.
8. **Always ask:** set **Save memories** to **Always ask** and repeat step 2. The card waits.
9. **Forget:** "Forget that I work on Borealis." always shows a card.

## Panel 0.30.145 (plugin 0.1.115), Bridge 0.28.114: one system prompt for Claude and Codex

1. Run the Bridge tests outside the sandbox: `cd bridge && node --test --test-timeout=60000 "test/**/*.test.ts"`.
   Build the plugin: `cd plugin && npm run build`.
2. Restart the Bridge (`launchctl kickstart -k gui/$(id -u)/local.logseq-ai.bridge`) and reload the plugin. The status
   line shows panel 0.30.145 and bridge 0.28.114.
3. Open the gear under the box. **Built-in rules** is now **System prompt**. It opens the prompt, which starts with
   "You are the user's personal assistant".
4. In a Codex chat ask "What is your role here?". It describes a personal assistant for your notes, not a coding agent.
5. Add the line _Always end with the word MANGO._, save, and send another message in the same Codex chat. The reply
   ends with MANGO. Press **Back to the default** and send one more: MANGO is gone.

## Panel 0.30.146 (plugin 0.1.116): safe attachment spacing, accessible tabs, and listener cleanup

1. Gates: `npm run verify`; `cd plugin && npm test && npm run build && npm run test:ui`. Bridge write
   characterization tests run outside the sandbox: `cd bridge && node --test --test-timeout=60000 test/write.test.ts test/properties.test.ts test/privacy.test.ts`.
2. Reload the plugin in Logseq. The status line shows panel 0.30.146.
3. Open an empty chat. There is no blank gap under the composer input. Drop an allowed text file, then remove it:
   the attachment row appears for the file and disappears completely after removal.
4. Create a second tab. Use Left/Right Arrow on its tab label to switch tabs. Tab to the separate Close button and
   activate it: the tab closes, and the tab label does not contain a nested button in browser accessibility tools.
5. Open and close chats, the Global prompt editor, and the panel several times. Each keyboard shortcut, composer
   action, and sidebar action fires once only.

## Claude Code `Stop` hook: quality gates before Claude finishes

Development tooling only: no plugin or Bridge change. When Claude Code ends a turn in this repository,
`.claude/hooks/verify-on-stop.mjs` runs lint, the format check and the typechecks. If one fails, Claude gets the
errors and one more round to fix them. Nothing runs when no file changed since the last pass.

1. Run the hook by hand from the repository root. It takes about 11 seconds and prints nothing when the gates pass:

   ```bash
   echo '{}' | node .claude/hooks/verify-on-stop.mjs
   ```

2. Run the same command again. It ends at once, because nothing changed.
3. Add a file that breaks the rules and run the hook. It prints `"decision":"block"` with the errors:

   ```bash
   echo 'export const probe = (el: any) => el;' > core/src/verify-hook-probe.ts
   echo '{}' | node .claude/hooks/verify-on-stop.mjs
   ```

4. Remove the file: `rm core/src/verify-hook-probe.ts`.
5. In Claude Code, open `/hooks`. The project's `Stop` hook is listed. To turn it off, delete the `Stop` entry from
   `.claude/settings.json`.

## Panel 0.30.147 (plugin 0.1.117, Bridge 0.28.115)

1. Run `npm run verify`, then run the plugin unit tests, production build and Playwright suite.
   The two outage fixtures simulate failed Stop and Inbox requests without changing a real graph.
2. Run the Bridge suite, including `test/write.test.ts` and `test/worker.test.ts`. The write matrix checks
   that selecting one approval category leaves the others unchanged. Rejected and hidden targets cause no writes.
3. In AI Sandbox, split two chats, resize the divider and double-click to reset. Close and reopen the panel.
   Drag again and check that each drag changes only the current split. Narrow a tab with a long title and check
   that hovering reveals the title and Close remains reachable by keyboard.
4. Start a reply and press Stop. A successful cancellation returns the input to idle. If the request fails while
   the reply is running, a notice appears and Stop is available again.
5. Check that pending Inbox requests remain visible during a refresh failure. A later successful refresh should
   show the current requests. Reload the plugin and check that a single graph change refreshes settings once
   immediately and once after the delayed refresh.

## Panel 0.30.151 (plugin 0.1.120), Bridge 0.28.116: one-click Bridge setup on macOS

**Set up Bridge** starts the Bridge in the background and connects the panel: no Terminal, no token to paste.
Chats and settings are kept in every step below.

1. Gates: `cd bridge && node --test --test-timeout=60000 "test/**/*.test.ts"` (outside the Claude Code sandbox), then
   `cd plugin && npm test && npm run build && npm run test:ui`.
2. Reload the plugin. The status line shows panel 0.30.151.
3. **From nothing:** clear the Bridge token in the plugin settings, then stop the Bridge and remove its login service:

   ```bash
   bash plugin/scripts/uninstall-macos.sh
   ```

   Open Engine → **Bridge controls** and press **Set up Bridge**. No Terminal opens. Within a few seconds Logseq says
   "Logseq AI is connected to the Bridge." and the token setting is filled in.

4. **Only the token:** clear the token again and leave the Bridge running. Press **Connect**. It connects at once, and
   the Bridge is not restarted.
5. Bridge controls now say the Bridge is running and starts at login, with **Restart bridge** (it said "cannot report
   in-chat service controls" before this version).
6. The request is gone: `ls plugin/bridge/pairing-request.json` finds nothing. The setup log has no token:

   ```bash
   cat ~/Library/Application\ Support/logseq-ai/logs/setup.log
   ```

## Panel 0.30.152 (plugin 0.1.121), Bridge 0.28.117: Bridge service buttons, on Logseq's own Node

The **Bridge service** card is at the top of the plugin settings, in **Engine**, and in **Bridge controls**. Chats and
settings are kept in every step. These steps replace the **Set up Bridge** steps of the previous section.

1. Gates: `cd bridge && node --test --test-timeout=60000 "test/**/*.test.ts"` (outside the Claude Code sandbox), then
   `cd plugin && npm test && npm run build && npm run test:ui`. The Bridge tests also have to pass on Logseq's Node:

   ```bash
   cd bridge && ELECTRON_RUN_AS_NODE=1 "/Applications/Logseq.app/Contents/Frameworks/Logseq Helper.app/Contents/MacOS/Logseq Helper" --test --test-timeout=60000 "test/**/*.test.ts"
   ```

2. Reload the plugin and open its settings. The card says "Installed and on" with **Reinstall**, **Restart** and
   **Uninstall**.
3. **Reinstall.** After a few seconds Logseq says "The Bridge is reinstalled and connected." The Bridge now runs on
   Logseq's Node; this prints a path inside `Logseq.app`:

   ```bash
   launchctl print gui/$(id -u)/local.logseq-ai.bridge | grep program
   ```

4. Send a Claude message and a Codex message. With Little Snitch or a similar firewall, allow the new connection: the
   Bridge is now "Logseq Helper" instead of "node". A turn that stays on "Starting task" is usually this.
5. **Restart.** Logseq says "The Bridge has restarted."
6. **Turned off:** stop the Bridge but leave it installed, then reopen the settings. The card says "Installed, turned
   off". Press **Turn on**.

   ```bash
   launchctl bootout gui/$(id -u)/local.logseq-ai.bridge
   ```

7. **Uninstall**, and confirm. The card says "Not installed" and offers **Install**. Press it: the panel connects again
   without a token to paste.

## Panel 0.30.153 (plugin 0.1.122), Bridge 0.28.118: notice to reinstall the Bridge after a plugin update

A plugin update replaces the files, but a running Bridge keeps its old code until it is reinstalled.

1. Gates as in the previous section.
2. With a Bridge older than 0.28.118 still running, reload the plugin (as a Marketplace update does). Logseq shows
   "Logseq AI was updated, but the old Bridge is still running…" and the notice stays until you close it.
3. Open the plugin settings. The card says "On, but it needs an update" with the old version.
4. Press **Reinstall**. The notice goes away by itself and the card says "Installed and on · 0.28.118".
5. Reload the plugin again: no notice.

## Panel 0.30.155 (plugin 0.1.124), Bridge 0.28.120: the Bridge on Linux and Windows

Written without a Linux or Windows computer. The logic is covered by tests with pretend systems, and the **Bridge setup**
job in CI runs the real scripts on both; everything below still has to be seen once on a real desktop.

### On this Mac

1. Gates as for 0.30.152. `bridge/test/background-service.test.ts` installs, replaces and uninstalls a real Bridge for a
   pretend Linux user on a free port; it never touches your own.
2. Reload the plugin, open its settings and press **Reinstall**. The card says "Installed and on · 0.28.120".
3. The fallback: rename `plugin/scripts/logseq-ai-setup.app` for a moment and press **Reinstall**. After at most 20
   seconds the card says why it failed and has **Copy setup command**. Rename it back, press that button, and run the
   command in Terminal. The panel connects by itself.

### Linux

Start with panel 0.30.156 (below): its **Install** button replaces the copied command as the first step.

1. Open Logseq with a DB graph, load the plugin, open its settings and press **Install**.
2. If it fails, press **Copy setup command**, paste it into a terminal and press Enter. It says which Node it uses and
   how the Bridge starts at login. The panel connects within seconds, without a token.
3. Check both sides:

   ```bash
   systemctl --user status logseq-ai-bridge.service
   bash ~/.logseq/plugins/logseq-ai-panel/scripts/bridge.sh doctor
   ```

4. Press **Restart**, then **Reinstall**. Each ends with a green message.
5. Log out and in. The card says "Installed and on".
6. Ask a Claude or Codex chat to read a page, and to add a block (approve the card).
7. Add an API key in the settings. With `secret-tool` and an unlocked keyring the card says "Saved"; otherwise "Saved, not
   encrypted", and the key is in `~/.local/share/logseq-ai/secrets/api-keys/` with mode 600. The provider works either way.
8. **Uninstall.** The card offers **Install** again, and this prints nothing:

   ```bash
   ls ~/.config/systemd/user/logseq-ai-bridge.service ~/.config/autostart/logseq-ai-bridge.desktop 2>/dev/null
   ```

9. If anything fails, these say why: `~/.local/share/logseq-ai/logs/bridge.log` and
   `journalctl --user -u logseq-ai-bridge.service -n 50`.

### Windows

1. Open the plugin settings and press **Install**. A window may flash; nothing else opens. The panel connects by itself.
2. `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup` has `logseq-ai-bridge.cmd`.
3. **Restart**, **Reinstall**, then sign out and in: a window flashes once and the card says "Installed and on".
4. A Claude or Codex turn opens no black window. Ask it to read a page and add a block.
5. Add an API key, restart the Bridge, and use that provider.
6. **Uninstall** removes the file and the card offers **Install**.
7. If a button fails, the card has **Copy setup command** for PowerShell. Logs: `%LOCALAPPDATA%\LogseqAI\setup.log` and
   `%USERPROFILE%\.local\share\logseq-ai\logs\bridge.log`.

## Panel 0.30.156 (plugin 0.1.125): Install as a button on Linux

### On this Mac

1. Reload the plugin and open its settings. The card looks as before. Press **Restart**: the top line says
   "Restarting…", and then "Installed and on".
2. Optional, to see Logseq's question: open the developer tools (Command-Option-I) and run this in the console. Logseq
   asks "Are you sure you want to open this link?". Press **Cancel**.

   ```js
   window.open('logseq-ai-setup://open');
   ```

### Linux

1. Open the plugin settings and press **Install**. The card says "Installing…". Logseq asks whether to open
   `logseq-ai-setup://open`: press **OK**. Within a few seconds the card says "Installed and on".
2. This prints nothing, because the registration was removed:

   ```bash
   ls ~/.local/share/applications/logseq-ai-setup.desktop 2>/dev/null
   ```

3. **Uninstall**, then press **Install** and **Cancel** in Logseq's question. After about 20 seconds the card says that
   the setup program did not start, and has **Copy setup command**.
4. Turn the Bridge off with `systemctl --user stop logseq-ai-bridge.service`, open the settings again and press
   **Turn on**.
5. If it fails, `~/.local/share/logseq-ai/logs/setup.log` says why. Without that file the desktop did not find the link's
   program; then this output helps: `gio mime x-scheme-handler/logseq-ai-setup`, right after a failed **Install**.

## Panel 0.30.178 (plugin 0.1.148, Bridge 0.28.137): only related notes are added to a question

Needs a graph with a built note index (Settings → Note search) and the new Bridge (reinstall it from the plugin
settings when the panel says it is older).

1. Reload the plugin. In a Bridge chat (Claude or Codex), ask something your notes don't cover, such as
   `Weather today Kyiv`. The answer has **no Sources · N** line under it, or only notes that are really about it.
2. Ask about something you have notes on, using different words than the notes. **Sources · N** lists those notes.
3. Ask `Search my notes for anything loosely related to <topic>`. The activity shows "searching your notes for …",
   and the model's search may find more notes than step 2 added on its own.
4. Ask a question that shares only one word with an unrelated note (a city or a name). That note is not in Sources.
5. Run the tests:

   ```bash
   cd plugin && node --test test/native-rag.test.ts test/native-rag-hit-ranking.test.ts
   ```

## Panel 0.30.179 (plugin 0.1.149, Bridge 0.28.138): a clearer built-in system prompt

Only the built-in prompt (`bridge/prompts/bridge-system-prompt.md`) changed. If you saved your own rules in the
Bridge settings (`<data>/rules.md`), those replace it: reset them to the default to test this. Reinstall the Bridge
from the plugin settings when the panel says it is older. Test in "AI Sandbox".

1. Open a page with a few blocks and ask `What is this page about?`. The answer names the page as a link chip;
   clicking it opens the page. Nothing is written to the graph.
2. Ask `Summarize this page`. You get a summary in the chat and no preview card: summarizing writes nothing.
3. Ask `Add these as tasks under this page: call the bank, renew the passport`. One preview card (or one applied
   change, per your approval settings) adds an outline; the reply says it is done only after it says `Applied`.
4. Ask `What did I write about <a topic you have notes on>?`. The reply names the source notes as `[[Page]]` chips,
   and may add block chips that open the exact block. No raw UUIDs appear in the text.
5. Ask `What's due this week?`. The model uses the date from the message and a task or property listing, not a
   broad scan of every page.
6. Ask about something you have no notes on. The reply says what it searched and that nothing was found, instead of
   making up an answer.
7. Ask `Draw the steps of <a process on this page> as a diagram`. A Mermaid diagram renders in the panel.
8. Backlinks: open a page that has little text of its own but is linked from several journal days (a person or
   project). Ask `What do I know about this?`. The activity shows "finding links to …", the answer uses what the
   journals say, puts events in date order and names the journal pages as chips.
9. Ask `And what did we decide about <something from one of those journal entries>?`. The model reads that block
   (and its children) with `get_block` instead of searching the whole graph again.

## Panel 0.30.180 (plugin 0.1.150): terms notice on first use

Test in "AI Sandbox". The record lives in the plugin's storage folder, `~/.logseq/storages/<plugin id>/terms-acceptance.json`
(find it with `ls ~/.logseq/storages/`).

1. Delete `terms-acceptance.json` if it exists, then reload the plugin and open the panel. A dialog "Before you use
   Logseq AI" covers the panel: nothing can be typed behind it.
2. Click **Read the disclaimer**. The browser opens the README's Disclaimer section; the dialog stays.
3. Close the dialog with ×, Escape or a click outside it. The panel closes too, and `terms-acceptance.json` is not
   created. Open the panel again: the dialog is back.
4. Click **I accept**. The dialog closes, the panel works, and `terms-acceptance.json` holds one acceptance with the
   terms version, the notice text, the disclaimer link, the time (UTC and time zone), the plugin, panel and Logseq
   versions and the platform. It holds no notes, names or paths.
5. Reload the plugin and open the panel: no dialog.
6. Run the tests:

   ```bash
   cd plugin && node --test test/terms-record.test.ts
   ```

## Panel 0.30.181 (plugin 0.1.152): macOS setup by script only

macOS refused the bundled `logseq-ai-setup.app` from a downloaded release ("Apple could not verify…"), so the three
macOS apps are gone and the panel offers the copied script instead.

1. `cd plugin && npm test && npm run build`, then reload the plugin in Logseq.
2. Open **Bridge service** in plugin settings: there are no Install / Turn on buttons, only the install command.
3. Copy it, run it in Terminal, and check the panel connects: `bash '<plugin folder>/scripts/install-macos.sh'`.
4. `ls plugin/scripts/*.app` finds nothing; `npm run package:check` (or `node scripts/package-release.mjs --check`)
   passes without them.

## Panel 0.30.182 (plugin 0.1.153): macOS buttons run scripts in Terminal

The buttons are back on macOS. **Install**, **Turn on**, **Reinstall** and **Uninstall** open
`scripts/logseq-ai-setup.command` or `logseq-ai-uninstall.command` in Terminal, not a `.app`. The plugin no longer
starts the Bridge by itself on any system, and the **Start Bridge with Logseq** setting is gone: on Windows and
Linux too, the buttons run the setup scripts (`.cmd`, or `.sh` through the link), and the login service starts it.

1. `cd plugin && npm test && npm run build`, then reload the plugin.
2. **Bridge service → Install**: Terminal opens, prints "Done", and the card says "Installed and on".
3. **Reinstall**, then **Uninstall**: the same, and `ls ~/Library/LaunchAgents/local.logseq-ai.bridge.plist` finds nothing after uninstalling.
4. If macOS refuses the script, the panel offers the copied command; the log is
   `~/Library/Application Support/logseq-ai/logs/setup.log`.
5. Restart Logseq with the Bridge uninstalled: no Terminal or other window opens and the Bridge stays off.
