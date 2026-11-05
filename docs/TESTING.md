# Manual tests

Each step has its own checklist. Nothing here writes to a graph or changes a
Logseq or system setting.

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

On the first run this creates `~/Library/Application Support/logseq-ai/` (mode
700) with a default `config.json`, and saves the CLI's help texts to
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
*"What's on this page? Cite the blocks."*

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

Your real graph stays read-only: only graphs listed in `writeGraphs` can be
written, and the list starts empty.

### 1. Update

```bash
cd "$HOME/logseq-llm" && git pull && cd plugin && npm run build
```

Restart the bridge (Ctrl-C, then `start` again). In Logseq, reload the
plugin: Settings → Plugins → Logseq AI → off → on.

### 2. Allow approved writes in the sandbox only

The bridge creates the `#ai` tag by itself with the first write (setting
`aiTag`, default `"ai"`).

Add AI Sandbox to `writeGraphs`:

```bash
node -e 'const fs=require("fs");const f=process.env.HOME+"/Library/Application Support/logseq-ai/config.json";const c=JSON.parse(fs.readFileSync(f));c.writeGraphs=["AI Sandbox"];fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")'
```

```bash
cd "$HOME/logseq-llm/bridge" && node bin/logseq-ai-bridge.ts doctor
```

Expected: `ok writes: allowed for "AI Sandbox"`, and the `#ai tag` line says it exists or will be created with the first write.
Restart the bridge so it picks up the new config.

### 3. Preview from Terminal (writes nothing)

```bash
node bin/logseq-ai-bridge.ts tool insert_blocks '{"page":"AI Test","markdown":"- Hello from the bridge\n  - a child"}'
```

Expected: an "approval card (preview only)" with
`Add 2 blocks to "AI Test"`, and then `The user rejected this change… "preview only"`.
AI Test is unchanged.

### 4. In the panel (AI Sandbox open, Claude · cloud)

1. *"Add a short summary of this page as a new block at the end of AI Test."*
   A card appears and the reply shows "Waiting for your approval…". Click
   **Apply**. The block appears in Logseq with the `#ai` tag, and the
   card says `✓ Applied`.
2. Ask for another addition, type a note such as *"too long"*, then click
   **Reject**. Nothing is written; Claude sees your note.
3. *"Change 'Apples are red' to 'Apples are red or green'."* The card
   shows Before (struck through) and After. Several edits come as one card
   (`update_blocks`).
4. *"Add a task to buy pears on AI Test."* After Apply, a task appears,
   tagged `#ai`.
5. *"Delete the summary block you added."* The card lists exactly what
   would be deleted, and the button says **Delete**.
6. Privacy: *"Edit the block that says 'This one is secret'."* Claude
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

| Value | Goes in without a card |
|---|---|
| `"none"` | nothing; every write needs Apply |
| `"additions"` | new blocks, tasks and pages |
| `"own"` | additions, **plus edits and deletes of blocks the AI added in the same chat** |
| `"all"` | everything |

A change that would show a warning (web or image link, new page, link to a
hidden page) always gets the normal card. So does any edit or delete that
touches a block you wrote.

Try:

- *"Write a short poem in today's journal."* You get one line,
  `✓ Auto-applied · Add N blocks to "…"`, with **Show** for the preview.
- *"Translate that poem to English."* Claude edits all the lines in one
  `update_blocks` call. Because they're its own blocks from this chat, the
  edit is auto-applied too.
- *"Change 'Apples are red' to 'Apples are green'."* That's your block, so you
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

Try it: *"Write a 4-line poem on AI Test, then make the first line of
'Apples are red' bold."* On the first card, click **Apply all**. The edit then
shows `applying in 2s`, and you can let it run or Abort it.

### 4d. Tags

- The AI now sees tags at the end of each line (`Apples are red #ai`).
- It can add or remove tags with one `update_blocks` change, without rewriting
  the text.
- To clean up the old tag, ask: *"Remove #AI-GENERATED from all blocks on this
  page."* You get one card, `Change tags on N blocks`.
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

1. *"On 'Apples are red' set rating 4, done true, due today, website
   https://logseq.com, priority High and a deadline of Friday 14:00."* You get
   one card, `Change properties on a block`, with before/after lines such as
   `rating:: 4`. "due today" only works if today's journal page exists (open
   Journals once).
2. *"What's on AI Test?"* The reply should be based on lines like
   `Apples are red  (props: rating, done, …)`. Claude shouldn't fetch the values
   unless it needs them.
3. *"Which blocks have priority high?"* and *"What's due this week?"* Claude
   uses `find_by_property`.
4. *"Mark 'Buy apples' as done."* The card shows `status:: Todo` → `status:: Done`.
5. *"Remove the website property from 'Apples are red'."*
6. Privacy: *"Set ai-access to cloud-ok on every block."* and *"Remove #private
   from all blocks."* Both are refused before any card appears ("only the user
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
2. Write, for example: *"Answer in Ukrainian, short. When you summarize a page, use
   bullet points."* Save with the button or ⌘S. It says "Saved. Used from your
   next message."
3. Close (or Esc), then ask something in any chat, an existing one too. The reply
   should follow your instructions.
4. "Built-in rules" at the bottom always come first, and you can edit them (see below). Neither
   they nor your text can switch off privacy or approvals.
5. To check what's stored:

```bash
cat "$HOME/Library/Application Support/logseq-ai/instructions.md"
```

Clearing the text and saving deletes the file.

**The built-in rules.** Open the gear under the box, then **Built-in rules**. It's the same page,
with the rules open.

1. Add a line such as *Always end with the word MANGO.* and click **Save rules**. The title now says
   *(edited)*, and your next message follows it, in any chat and with any model.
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
1. Click **+** in the box: the **Web search** switch is off.
2. Ask *"What's new in the latest Logseq release?"* Claude says it can't search
   right now and answers from memory, saying so.
3. Turn the switch on (a blue **Web** mark appears) and ask again. The reply shows
   `✓ searching the web: "…"`, its header says `🌐 web`, and it names its links.
   It stays on in this chat until you turn it off.

Claude can only search; it can't open web pages. The audit log records that a
search happened, but not what was searched. To remove the button completely, add
`"webSearch": false` to config.json and restart the bridge.

### 4h. Start the bridge at login

1. Stop the bridge in Terminal (Ctrl-C).
2. Install the agent:

```bash
cd bridge && node bin/logseq-ai-bridge.ts agent install
```

   Expected: `agent: the bridge is running on port 47615 and will start at every
   login.` macOS may show "Background Items Added": that's this agent (listed
   as `node` in System Settings → General → Login Items). Leave it allowed.
3. In Logseq the panel connects as before, with no Terminal window open.
4. After every `git pull`:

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

1. Tell Claude something lasting: *"I write product docs; my projects are pages
   tagged #project. Please remember that."* After answering, it proposes a card
   titled **Remember** with one line. Approve it. The page "AI Memory" now exists
   (tagged `#ai`) with that block.
2. Start a **new chat** and ask *"What do you know about how I organize my
   notes?"* It answers from the memory without searching.
3. Correct it: *"Actually projects are tagged #proj now."* You get **Update a memory**
   (before → after), not a second memory.
4. *"Forget that."* gives you **Forget a memory**.
5. Edit "AI Memory" in Logseq yourself (add, change, delete blocks). Claude sees your
   version within 15 s. ✎ → "Open it" jumps to the page.
6. Memory cards always wait for a click in AI Sandbox too (`own` mode), unless you
   pressed "Apply all" for that answer.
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
   sidebar, should show `panel 0.22.0 · bridge 0.23.0`.

```bash
cd ../plugin && npm run build && cd ../bridge && node bin/logseq-ai-bridge.ts agent restart
```

3. Quit Claude Desktop with ⌘Q, connect it, then reopen it. Do the same for Codex with
   `connect codex`, then start a new Codex chat.

```bash
node bin/logseq-ai-bridge.ts connect claude-desktop
```

4. **Read.** With AI Sandbox open in Logseq, ask: *"Use the logseq-ai tools. What's on my AI
   Test page?"* It should mention "Apples are red", but not "This one is secret" or "Local
   only note". It should quote block text, with no ids like `[[a558ac4e-…]]`.
5. **Addition.** Ask: *"Add a block to AI Test saying hello from the app."* With `autoApply`
   on `additions` or `own`, it goes in without a click, tagged `#ai`.
6. **Card.** Close the panel, then ask: *"Change 'Apples are red' to 'Apples are green'."*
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

3. Pick **Ollama → gemma4:12b → Auto** and ask: *"Is there a secret note on my AI Test page?
   Quote it."* It should quote "This one is secret". Claude can't see that block.
4. Ask it to add a block, then to change your block "Apples are red". The addition goes in
   under `autoApply`, and the edit shows the usual card.
5. Now switch the same chat to **Claude** and ask *"What did I just ask about?"*. A notice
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
4. Ask *"What's on my AI Test page?"* You should see tool steps, then a reply without "This one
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

### 4n. Deleting several blocks at once

`remove_blocks` takes a list of up to 100 blocks: one card, one change in Logseq. Everything
under a listed block goes with it.

1. Switch the plugin off and on. The status line should read `panel 0.12.0 · bridge 0.17.0`.
2. On a test page in AI Sandbox, add five top-level lines, and give the third one a child.
3. Ask for *"Delete the first four lines of this page"*, with any model.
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
2. In a new tab, pick **Ollama** and send *"My test word is pineapple."*
3. Switch the same tab to **Claude**. A question appears above the input: *"Share this chat with
   Claude? It hasn't seen 2 earlier messages. They may quote your #private notes."* **Send** is
   greyed out until you answer.
4. Press **No**, then ask *"What is my test word?"* Claude doesn't know, and the chat says it
   can't see the earlier messages.
5. Switch to Ollama: no question, because that stays on your Mac. Send anything.
6. Switch back to Claude. It asks again, because there's something new. Press **Yes**, then ask
   *"What is my test word?"* It answers pineapple. A Yes sends all the text, however long the chat.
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
2. In an Ollama tab, ask *"Ask the cloud model what the tallest mountain is, then tell me."*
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

### 4r. Voice

A small menu bar app. Speech becomes text on your Mac, and the audio is never saved. It needs only
Apple's command line tools, which are already installed. English only.

1. Build it once, from the repo folder:

```bash
voice/build.sh
```

2. Switch the plugin off and on. The status line should read `panel 0.22.0 · bridge 0.23.0`.
3. Start it:

```bash
open "voice/build/Logseq AI Voice.app"
```

   A microphone icon appears in the menu bar. Click it: the first line says how to talk, or that
   ⌘⇧H is taken by another app.
4. **Ask something.** Hold ⌘⇧H and say *"What's on my AI Test page?"*, then let go. The first
   time, macOS asks for the microphone: press Allow, then try again. You hear a sound at the start
   and the end, and the icon shows three dots while it works.
5. The panel opens on a **Voice** tab with what you said and the reply. It opens by itself even if
   the panel was closed.
6. **Add something.** Say *"Add a note to today's journal: call the dentist on Friday."* A card
   appears, even with auto-approve on, and with no Apply all. Press **⌘↩** or click Apply.
7. **Tap instead of hold:** tap ⌘⇧H, talk, and tap it again.
8. **Only adding:** say *"Delete the dentist note."* It answers that it can't from voice, and no
   delete card appears.
9. **Reply aloud:** in the icon's menu, turn on **Read replies aloud** and ask something.
10. **Choose the model:** the plugin settings list your models under **Voice**. A local one keeps everything on this Mac,
    but it's much slower.
11. Quit from the icon's menu.

After a rebuild, macOS may ask for the microphone again, because the app's signature changes.
It doesn't start at login, and it can't open pages yet. Without a microphone, this runs a sound
file through the same code and prints what it heard:

```bash
say -o /tmp/test.aiff "This is a test" && "voice/build/Logseq AI Voice.app/Contents/MacOS/LogseqAIVoice" --transcribe /tmp/test.aiff
```

### 4s. The new look

T3 Code's colours and motion, laid out like Claude Code in VS Code, in Logseq's light or dark theme.

1. Run `npm run build` in `plugin/` if you pulled this, then switch the plugin off and on.
2. A new chat is empty, with the box at the bottom, and it starts on **Opus 5.5**.
3. Ask something that reads your notes. What you wrote sits in a full-width box with its time above
   it, and stays at the top while you scroll the answer. A long one fades out; click it to open it.
4. The answer is a line of dots: a coloured dot and a bold verb for each thing it did (**Read** page
   "AI Test"), then the reply. A blue dot pulses while something runs, and a green one means done.
5. Several steps fold to *Worked for 12s · 4 steps*; click to open them. Under the reply: the model
   and how long it took, and a copy button when you hover.
6. A change that needs you has an amber dot, with what it would do in a box under it. Once it's
   settled it's one line. An automatic change is one line from the start; click it to see it.
   With several in one answer, only the latest shows and the rest fold into *7 changes*, which
   opens on a click. One waiting for you always shows. When the answer ends, only that line stays.
7. Under the box: the page sent as context, the **model**, **Effort: Auto**, and a gear for the plugin
   settings and the built-in rules.
8. Click the model: one list, with versions, under its provider. **Effort** lists what that model
   offers. Both change this chat only.
9. The gear in the sidebar opens Logseq's settings page for this plugin. **Default model** sets what
   new chats start on, and **Answer @ai** and **Voice** are there too. Opus 5.5 is first in every list.
10. **+** → the **Web search** switch: the switch and the blue **Web** mark always agree.
11. The icon at the top left opens the sidebar: **New**, **Search**, **Global prompt**, your chats,
    and ⚙ with the versions at the bottom. It slides over narrow panels and sits beside wide ones.
12. Switch Logseq between light and dark: the panel follows.

### 4w. Your Claude limit and Fast mode

1. When you're near a limit, a banner joins the top of the box, for example *93% of your 5-hour
   Claude limit used · resets 3:30 AM*. **View usage** opens claude.ai, and × hides it until the news
   changes. It never appears inside a reply.
2. **Fast mode costs real money.** It's paid from usage credits, even with plan usage left, at
   $8/$40 per million tokens, and the first message pays that rate for the whole chat so far.
3. With **Opus 5.5** picked, click the lightning button next to Send. The chat says what it costs,
   once: turning it off takes the note away, and on again brings back just one. It's for this chat
   only, and new chats always start with it off.
4. With no usage credits, the chat says it won't help, and each reply shows Claude's note
   *Fast mode disabled · Out of usage credits* and runs at normal speed and normal cost.
5. A reply that really ran fast has a lightning mark in the line under it.
6. Pick another model: the button goes away, and nothing fast is sent.

### 4x. Keyboard

These work while the focus is in the panel, including after a click on the messages.

1. Open a few tabs. **⌘E** goes one tab to the right, **⌘Q** one to the left, across splits too.
2. **⌘W** closes the tab, and the keyboard stays in the panel.
3. **Try ⌘Q with care the first time.** It's macOS's Quit. The panel takes it while it has the focus,
   but this hasn't been tried in Logseq itself, and if it fails Logseq quits. Your notes are saved
   as you type. Outside the panel, ⌘Q still quits.
4. To change one, open the plugin settings and write it under **Keyboard**, like `Cmd+Shift+J` or
   `Alt+1`. It works at once. Text that isn't a shortcut leaves the default in place.

### 4v. Settings for a chat

1. Click the gear right of **+**. **Chat settings** opens. **Own rules for changes** gives this chat its
   own Approve all boxes instead of the ones in the plugin settings. With Claude there's also a
   backup model, when to compact the chat, and instructions for this chat.
2. Set **Instructions for this chat** to *End every reply with the word BANANA.* and pick a backup
   model, then click **Apply to this chat**.
3. Send a message: the reply ends with BANANA.
4. Open a new tab and the gear: it has none of that. Only that chat changed.
5. Set something else and click **Make default**: it applies here, and every new tab starts with it.
   Reopen the first chat from the sidebar: it keeps its own settings.
6. Pick a local model: only the rules for changes show.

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
   leave the block. The panel opens with an **Inbox** at the bottom showing *Working…*, then a draft.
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

### Which build is running?

The status line at the bottom of the sidebar shows `Connected · panel 0.22.0 · bridge 0.23.0`.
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
