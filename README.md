# Logseq AI

**Local-first AI chat, private knowledge search, and reviewed AI actions for Logseq DB graphs.**

Logseq AI adds a dockable workspace to Logseq where you can chat with a small model that runs inside
Logseq itself, or—through the local Bridge—with your signed-in Claude Code or Codex CLI, Ollama, or
a configured API provider. It can search your graph by meaning with a local index, propose note
changes for review, and answer `@ai` requests directly below the note that asked them.

![Logseq AI chat panel](plugin/test/ui/visual.spec.ts-snapshots/dark-rail-empty-chromium-darwin.png)

> [!IMPORTANT]
> **Two engines, one Model menu.** Browser-local models run inside Logseq on WebGPU with no extra
> installation: they read your graph through Logseq's own API and propose changes on review cards.
> The **Bridge** is a small local service you install once; it is needed for Claude, Codex, Ollama,
> API providers and the Claude Desktop/Codex MCP connection. The note-search index runs inside
> Logseq and serves both.

## Quick start

### 1. Install Logseq AI

Install **Logseq AI** from Logseq's Extension Hub when it is available in the Marketplace. It is a
desktop-only plugin for **Logseq DB graphs**; Logseq Web and file-based graphs are not supported.

For a manual or pre-release install, download the `logseq-ai-panel-<version>.zip` asset from
[GitHub Releases](https://github.com/Satoriq/logseq-llm/releases), unpack it, enable Logseq
Developer mode, then choose **Plugins → Load unpacked plugin**.

### 2. Set up the Bridge (for Claude, Codex, Ollama and API models)

Skip this step if you only want browser-local models. Otherwise open the Logseq AI panel and select
**Bridge**. Copy the operating-system-specific setup command shown there, paste it into Terminal or
PowerShell, and then paste the printed Bridge token into the plugin's settings.

The setup command is deliberately user initiated. It:

- finds the Bridge bundled with the plugin;
- uses Node 26+ when it is already available, or installs a checksum-verified Node runtime in your
  user data directory when needed;
- starts the Bridge now and registers it to start when you sign in; and
- prints the token that pairs this installed plugin with its local Bridge.

The installer creates a **per-user** service only: a LaunchAgent on macOS, a Scheduled Task on
Windows, or a systemd user service/XDG autostart entry on Linux. Its uninstall command removes
that start-at-login service but keeps your local chats, settings and downloaded runtime.

#### Why the Bridge exists

Logseq plugins cannot launch programs or hold secrets safely. The Bridge is the local boundary that:

- runs Claude Code, Codex and Ollama, and calls configured API providers with keys from the system
  Keychain;
- reads and changes your graph through the Logseq CLI for those models;
- applies the same privacy rules and banned words before content reaches a model, and shows
  write-approval cards in the panel; and
- serves the Logseq tools to Claude Desktop and Codex over MCP.

It listens only on `127.0.0.1` and the panel authenticates with a per-plugin token. Your privacy
lists are edited in the plugin settings and sent to the Bridge for the open graph before each Bridge
chat, so both engines enforce the same rules.

### 3. Pick a model—or connect Claude Desktop—and authenticate

You need only one of these options. For Logseq AI panel chats, open **Plugin settings → Models** to
choose a default, or pick a model per chat from the composer.

| Option | What you do | How Logseq AI authenticates |
| --- | --- | --- |
| **Browser-local** | In **Plugin settings → Browser-local Hugging Face models**, tick a chat model (Qwen3.5 0.8B/2B, Qwen3 0.6B, Qwen2.5 Coder 0.5B or LFM2 1.2B). It downloads once; every file is checked against a pinned size and SHA-256. Needs WebGPU: run **Logseq AI: Check GPU readiness** from the Command Palette to check. | Nothing to sign in to. The model runs in a worker inside Logseq, so your notes stay on this computer and the Bridge is not involved. These are small models with a short context: they can read notes and propose changes (LFM2 is chat-only), but have no web search or memory, and only Qwen3.5 reads attached images. |
| **Codex** | Install the [Codex CLI](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan), run `codex`, and complete the ChatGPT sign-in when prompted. | The Bridge runs your local Codex CLI with its existing ChatGPT/Codex login. It does not ask for an OpenAI API key for this option. |
| **Claude** | Install [Claude Code](https://code.claude.com/docs/en/overview), then run `claude auth login` and complete the Claude account sign-in. | The Bridge runs your local, unmodified Claude Code CLI and uses its own sign-in. The plugin never asks for or stores your Claude password or OAuth token. |
| **Claude Desktop via MCP** | Keep your chat in Claude Desktop and follow the MCP connection steps in [step 5](#5-use-claude-desktop-through-logseq-ai-mcp-optional). | Claude Desktop keeps its own account session; the Bridge adds privacy-filtered Logseq tools. This is not a model in the panel picker. |
| **Ollama** | Install/run Ollama and download a tool-capable local model (needs the Bridge). | Everything stays on your computer; Ollama is reached only over its local address. When it is running, compatible chat models appear in the model picker. |
| **API provider** | Add your own API key for Anthropic, OpenAI, Google Gemini, xAI, DeepSeek, Mistral, or OpenRouter in **Plugin settings → API keys** (needs the Bridge). | The key is sent once to the Bridge, which stores it in the macOS Keychain; it is never a plugin setting. API providers appear only after their key is set. |

If Claude or Codex is missing from the model list, first make sure its CLI works and is signed in
from a normal terminal. Then open **Engine** in the panel (it shows which Codex install the Bridge
uses) or run the Bridge's `doctor` command to check the CLI path or Logseq integration.

### 4. Enable note search (optional RAG)

Open **Plugin settings → Browser-local Hugging Face models** and use the note-search card's
**Download & build the index** button (or run **Logseq AI: Download embedding model and build RAG**
from the Command Palette). It downloads the Qwen3 Embedding 0.6B model once, checks every file
against its pinned fingerprint, and builds an index for the open graph inside Logseq. Nothing is
downloaded or indexed without that click, and it needs WebGPU but neither Ollama nor the Bridge.

The index stores float16 vectors, hashes and block UUIDs in the plugin's storage for that graph—not a
plain-text copy of your notes. A build saves checkpoints and resumes if interrupted; afterwards,
edited pages are re-indexed when you stop typing. Search combines meaning (vectors) with exact
matches from the database.

Every hit is re-read from the live graph and re-filtered for the asking model before it is used, so
a stale vector never brings back hidden, banned or deleted text. One index serves everything:

- browser-local chats get matching notes as context;
- Bridge chats (Claude, Codex, Ollama, API) and `@ai` answered by a Bridge model receive block
  references found by the index, and the Bridge renders them through its own privacy view; and
- when Claude, Codex or Claude Desktop call `search_knowledge`, the Bridge asks the open Logseq AI
  panel to search, so that tool needs Logseq open on the same graph.

### 5. Use Claude Desktop through Logseq AI MCP (optional)

This is an alternative chat surface, not another item in the Logseq AI model picker: you keep the
conversation in **Claude Desktop**, while the local Bridge supplies its Logseq tools through MCP.
Claude Desktop keeps its own account sign-in and conversation history; Logseq AI supplies the
privacy-filtered graph access, search by meaning, audit trail, and change approvals. It does not
share a Logseq AI panel chat's messages, global prompt, or memory page with Claude Desktop.

Before connecting it:

- finish the Bridge setup in step 2 and make sure the Logseq AI panel can connect to it;
- sign in to Claude Desktop normally; and
- build the note-search index in step 4 if you want Claude Desktop to search by meaning.

On macOS, run this from the bundled `bridge` folder in the installed plugin (or from a source
checkout), using Node 26+:

```bash
node bin/logseq-ai-bridge.ts connect claude-desktop
```

The command backs up an existing Claude Desktop configuration, adds only its `logseq-ai` MCP server
entry in `~/Library/Application Support/Claude/claude_desktop_config.json`, and creates a separate
local token for Claude Desktop. It does not put that token in Claude Desktop's config.
Quit and reopen Claude Desktop when the command finishes.

If `node` is not available in that terminal, use a Node 26+ executable; the Bridge setup output
shows the runtime path it used.

Ask Claude Desktop to search or work with your Logseq knowledge. Alongside the page, block, task,
tag and property tools, it can call `search_knowledge` to search by meaning. The Bridge answers that
call by asking the Logseq AI panel to search its index, so keep Logseq open on the same graph. It
must call the tool when relevant—found notes are not silently injected into every message.

Every Claude Desktop MCP call is treated as a **cloud** call. That means the same cloud privacy
rules, `#private` and `ai-access` controls, banned words, audit trail, and reviewed
write cards apply. Keep the Logseq AI panel available while Claude Desktop proposes a change: the
Bridge shows the approval card there and returns its result—or a “still waiting” status Claude can
check again after you decide. Logseq AI filters what it returns, but cannot control what Claude
Desktop does with that returned content or its other tools.

To revoke access and remove only the Logseq AI MCP entry, run:

```bash
node bin/logseq-ai-bridge.ts disconnect claude-desktop
```

The automatic Claude Desktop connector currently targets the macOS configuration location above.

## What you can do

- **Work in a real chat workspace.** Create multiple chats, put them in tabs or split panes, set
  model and reasoning choices per chat, attach text/Markdown or images, and use web search where
  the selected provider supports it.
- **Ask questions about your graph.** The assistant can search pages and blocks, follow links and
  backlinks, inspect tasks and properties, and use the current page or selected blocks as context.
- **Chat without the cloud.** Browser-local models run inside Logseq; switch a started chat to
  another model or engine and its text comes along (a cloud model asks before it sees a local part).
- **Use local semantic search.** Optional note search retrieves relevant notes from a local
  per-graph index so you do not have to manually attach every page to a question.
- **Understand a slow turn.** Open a completed task's activity card to see a content-free timeline
  of retrieval, model, tool, and approval steps. It shows timing, first-token delay, reported
  token/cache counts, and local context-window use without copying prompts, notes, or replies.
- **Review changes before they happen.** Creating pages, blocks, tasks, edits, moves, and deletes
  is presented as a clear review card. Nothing changes until you apply it, unless you explicitly
  opt into limited auto-approval for that graph or chat.
- **Set useful defaults.** Add a global prompt, keep an editable memory page, choose a default
  model, tune keyboard shortcuts and appearance, and set per-chat change-review behavior.
- **Ask from a note without opening chat.** Add `@ai` to a request in a block or comment. After
  you leave the block, the model chosen in **Default @ai model** answers directly below it (or in
  the same comment thread) without opening the pane. A Bridge model can also change notes: each
  change waits on a card in the panel's Inbox. Browser-local models only answer.
- **Use supported coding assistants with graph tools.** The Bridge can optionally expose the same
  privacy-filtered tools to Codex or Claude Desktop through a local MCP connection, including search
  by meaning while Logseq is open, and all writes still wait for approval in Logseq AI.

## Privacy, data, and control

The goal is not merely to put a model beside your notes—it is to give you a meaningful boundary
between your graph and that model.

- **Local or cloud is your choice.** Browser-local and Ollama models stay on your computer. Claude,
  Codex, and API providers are cloud models, so only content allowed by the cloud policy can reach
  them.
- **Privacy rules are enforced in code before every graph read,** by both engines, from one shared
  set of rules. Use the per-graph Local, Cloud, and None rule lists in the plugin settings,
  `#private`, or `ai-access:: local-only` / `ai-access:: none` to restrict access. When rules
  conflict, the strictest setting wins. The lists live in the plugin's storage and the Bridge's data
  folder, never in your notes, and models never see them.
- **Note search checks again at use.** The index holds only vectors and IDs. Every hit is re-read
  from the live graph and re-filtered for the asking model, so a stale vector can't surface hidden,
  banned or deleted text.
- **Diagnostics stay content-free.** `traces.jsonl` records only turn/step IDs, durations, numeric
  counts, and compact error codes. It is removed with its chat; it is not another transcript or
  plaintext-note store.
- **Banned words catch what rules can't.** Privacy rules work on pages, tags and properties; a
  banned-words list (words, phrases or `/regex/`) checks the words in everything a model is about
  to get. A match waits on a card: Deny or Accept each block, or Abort the question.
- **Writes remain visible.** Every proposed change is previewed on a card and needs approval by
  default. Bridge chats can opt into limited auto-approval; browser-local writes always ask.
  Enabling a graph for AI writes is a separate lock from any auto-approval preference.
- **The local endpoint is not public.** The Bridge binds to loopback (`127.0.0.1`) and requires a
  token; it does not listen on your network.

## Requirements and compatibility

- Logseq Desktop with a DB graph open.
- One usable model path: a browser-local model (needs WebGPU), or through the Bridge a signed-in
  Codex CLI, a signed-in Claude Code CLI, local Ollama, or an API key.
- For the Bridge: macOS, Windows, or Linux supported by the bundled installer, and the local
  Logseq CLI, which the Bridge uses for graph reads and reviewed writes (`doctor` checks it).

You do not need to install Node yourself for normal plugin use. The Bridge setup checks for a
suitable version and, if necessary, installs an isolated per-user runtime.

## Troubleshooting

| Problem | What to try |
| --- | --- |
| The panel says the Bridge is offline | Open **Bridge**, copy the repair command, run it, then refresh the panel. |
| The Bridge is running but the panel cannot connect | Open plugin settings and paste the token printed by Bridge setup. Do not reinstall a healthy Bridge just because the token is missing. |
| Claude or Codex is not listed | In a normal terminal, start the CLI and finish its sign-in first. Then open **Engine** in the panel, or run Bridge `doctor` to check the CLI path. |
| Claude Desktop has no Logseq AI tools | Confirm the Bridge is running, rerun `connect claude-desktop`, then fully quit and reopen Claude Desktop. |
| No browser-local models, or note search won't build | Run **Logseq AI: Check GPU readiness**: both need WebGPU. Then install a model or build the index from **Plugin settings → Browser-local Hugging Face models**. || A cloud model cannot see a note | Review the Local, Cloud, and None privacy rules, plus any `#private` or `ai-access` setting on that note. |

## Development and releases

To build and test the plugin from a checkout:

```bash
cd plugin
npm ci --ignore-scripts
npm run build          # stages the Bridge and core/, type-checks, bundles
npm test               # unit tests
npm run test:ui        # Playwright visual tests (uses a local Chromium)
npm run release:package
```

The Bridge has no runtime dependencies; Node 26 runs its TypeScript directly:

```bash
cd bridge
node --test --test-timeout=60000 "test/**/*.test.ts"
```

The source is in three parts: `plugin/` (the panel and the browser-local engine), `bridge/` (the
local service) and `core/` (browser-safe privacy, approval and tool code both use). Each has a README
with its layout; [`docs/HANDOFF.md`](docs/HANDOFF.md) describes the whole design.

`release:package` creates a Marketplace ZIP and SHA-256 checksum in `plugin/release/`. Pushing a
matching tag such as `v0.1.0` runs the GitHub workflow that attaches both files to a release.
Marketplace submission details and the ready-to-copy manifest are in
[marketplace/SUBMISSION.md](marketplace/SUBMISSION.md).

## License

[MIT](LICENSE)
