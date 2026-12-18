# Logseq AI panel (plugin)

The chat panel for Logseq DB. One Model menu offers two engines:

- **Browser-local models** run inside Logseq on WebGPU (transformers.js in a worker). They need no
  Bridge, read the graph through the Logseq SDK, and propose changes on review cards. Models are
  installed from Settings; each file is checked against a pinned size and SHA-256.
- **Bridge models** (Claude, Codex, Ollama, API providers) go through the local Bridge (`../bridge`)
  on `127.0.0.1`.

Switching a started chat to the other engine copies its text into a new chat there. The note-search
(RAG) index is also built here in the browser and serves both engines.

## Automatic Bridge startup

The desktop plugin starts and pairs the bundled Bridge on the default port. Linux may ask to open
the setup link. Disable **Start Bridge with Logseq** to skip startup on future loads. Existing
login services and custom ports are managed separately. The Bridge can keep running after Logseq
closes. For startup at OS login or if the launcher is blocked, use **Bridge service → Install**.

## Indexing in the background

**Pages scanned** counts pages read so far. **Indexed** counts pages with all their vectors ready.
The chunk counter updates during large pages. Its total grows as the scan finds more work.
Unchanged chunks reuse existing vectors.

Electron can slow timers and animations when the window is hidden. The plugin runs embedding
batches in a worker, but only Logseq controls the window's background throttling. If indexing
slows down when the window is covered, keep it visible or try this on macOS after quitting Logseq:

```sh
open -a Logseq --args --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows
```

These Chromium switches apply to the whole session and may increase battery use. They cannot
prevent system sleep or guarantee GPU speed. Restart Logseq normally to return to defaults.

## Choose page context in a Bridge chat

Open **Context** to choose which page names, tags, properties and dates to share. Claude and Codex
can use those details to decide which pages to read. To attach the permitted text once, turn on
**Full page text** for the left page or **Full pages text** for the right sidebar. The switch resets
when the Bridge accepts the next message in that tab, including a queued message. Preview leaves it on.
Privacy rules and context limits still apply.

To keep a specific passage available across messages, right-click its block in Logseq and choose
**Ask Logseq AI about this block**. This pins the block and its children to the active chat tab.
The pin stays when you navigate to another page. Click its **×** above the message box to remove it.

## Inspect a message

Write a draft and choose **+ → Preview context**. Expand a section to read its text. A preview leaves
the draft intact. The panel checks the graph and retrieval results again on Send. Blocks awaiting
content review stay out of the preview. For a browser-local model that has not loaded yet, the final
tokenizer pass can trim notes and history.

After sending, click the token counts beside **Activity** or **Inspect turn context** when no counts
are available. Recent receipts hold the initial text prepared by the app in memory for up to 15 minutes
(32 turns or eight million characters per engine, whichever fills first). The breakdown estimates four
characters per token. Provider totals can include earlier session context, cached input, tools and media.
The inspector excludes binary data, provider internals and later tool calls.

Click the gear beside **Effort** and choose **Instructions for this chat**. Enter your instructions
and select **Apply to this chat**. To remove them, clear the field and apply again.

## Build

```bash
npm ci --ignore-scripts && npm run build
```

Then load the folder in Logseq: Settings → Plugins → Load unpacked plugin (Developer mode must be
on). Setup and checks are in `../docs/TESTING.md` §2. `npm run build` stages the Bridge and
`../core` into `bridge/` and `core/` here (generated, git-ignored), type-checks and bundles.

| Command                   | What it does                                                              |
| ------------------------- | ------------------------------------------------------------------------- |
| `npm run typecheck`       | TypeScript check of `src/`                                                |
| `npm test`                | unit tests (`test/*.test.ts`, Node's test runner)                         |
| `npm run test:ui`         | Playwright visual tests of the panel against a local harness (`test/ui/`) |
| `npm run release:package` | build, test and write the Marketplace ZIP and checksum to `release/`      |

When the bundle changes, bump `version` in `package.json` and the matching `?__v__=` in `index.html`:
Logseq's unpacked-plugin loader caches the bundle URL.

## Local Bridge setup

The **Bridge service** card (plugin settings, Engine and Bridge controls) installs, turns on, restarts and
uninstalls the Bridge. On macOS and Windows every button is one click. On Linux Logseq first asks whether
to open the setup link; a running Bridge reinstalls, restarts and uninstalls itself without that. Wherever a button
fails, the card offers the command, and the panel connects by itself once it has run. The Bridge runs on Logseq's
built-in Node or an installed one; only the command may download an official, checksum-verified Node. It starts
now and at login through:

- macOS: a LaunchAgent
- Windows: a file in the user's own Startup folder
- Linux: a systemd user service, with XDG desktop autostart as a fallback

The popup also gives a separate uninstall command. It removes only the start-at-login registration
and leaves chats, settings and the downloaded Node runtime on the computer. Keep both the generated
`bridge/` folder and `scripts/` in a Marketplace package. See [`scripts/README.md`](scripts/README.md).

## Source

See [`src/README.md`](src/README.md) for the folder map and dependency rules. In short: `src/app/`
wires Logseq, `src/chat/` and `src/panel/` are the UI, `src/settings/` the settings page,
`src/transport/` the Bridge client, and `src/engine/` the browser-local engine. Shared privacy,
approval and tool code comes from `../core/src/`.

### Steering Codex

During a running Codex App Server reply, send `/steer focus on the dates` to update the current task.
Only the text after the command is sent. Attachments are unsupported and no new page context is added.
A regular message still queues behind the current reply. The Bridge rejects steering if the original
turn has ended or the CLI is running in compatibility mode.

See [Codex sessions and desktop startup](../docs/CODEX-AND-STARTUP.md) for runtime requirements.
