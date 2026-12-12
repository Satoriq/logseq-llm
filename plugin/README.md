# Logseq AI panel (plugin)

The chat panel for Logseq DB. One Model menu offers two engines:

- **Browser-local models** run inside Logseq on WebGPU (transformers.js in a worker). They need no
  Bridge, read the graph through the Logseq SDK, and propose changes on review cards. Models are
  installed from Settings; each file is checked against a pinned size and SHA-256.
- **Bridge models** (Claude, Codex, Ollama, API providers) go through the local Bridge (`../bridge`)
  on `127.0.0.1`.

Switching a started chat to the other engine copies its text into a new chat there. The note-search
(RAG) index is also built here in the browser and serves both engines.

```bash
npm ci --ignore-scripts && npm run build
```

Then load the folder in Logseq: Settings → Plugins → Load unpacked plugin (Developer mode must be
on). Setup and checks are in `../docs/TESTING.md` §2. `npm run build` stages the Bridge and
`../core` into `bridge/` and `core/` here (generated, git-ignored), type-checks and bundles.

| Command | What it does |
| --- | --- |
| `npm run typecheck` | TypeScript check of `src/` |
| `npm test` | unit tests (`test/*.test.ts`, Node's test runner) |
| `npm run test:ui` | Playwright visual tests of the panel against a local harness (`test/ui/`) |
| `npm run release:package` | build, test and write the Marketplace ZIP and checksum to `release/` |

When the bundle changes, bump `version` in `package.json` and the matching `?__v__=` in `index.html`:
Logseq's unpacked-plugin loader caches the bundle URL.

## Local Bridge setup

The plugin cannot launch programs itself. Its Bridge popup therefore gives a copyable command for
the exact installer shipped in the installed plugin folder. Run it once in the named terminal; it
finds the staged Bridge runtime, uses Node 26+ (or downloads an official, checksum-verified
user-only Node runtime), starts Bridge, and registers it at login:

- macOS: a LaunchAgent
- Windows: a current-user Scheduled Task
- Linux: a systemd user service, with XDG desktop autostart as a fallback

The popup also gives a separate uninstall command. It removes only the start-at-login registration
and leaves chats, settings and the downloaded Node runtime on the computer. Keep both the generated
`bridge/` folder and `scripts/` in a Marketplace package. See [`scripts/README.md`](scripts/README.md).

## Source

See [`src/README.md`](src/README.md) for the folder map and dependency rules. In short: `src/app/`
wires Logseq, `src/chat/` and `src/panel/` are the UI, `src/settings/` the settings page,
`src/transport/` the Bridge client, and `src/engine/` the browser-local engine. Shared privacy,
approval and tool code comes from `../core/src/`.
