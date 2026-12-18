# Bridge source layout

The bridge is organized by responsibility. `application/bridge-runtime/` is the composition root and
`bin/logseq-ai-bridge.ts` the thin command-line entry point over the commands in `cli/`. A module with a separate type surface is
a folder with `index.ts` and `types.ts`; a single-purpose module is one file.

- `configuration/` holds `config.json` loading (`bridge-configuration/`, including the
  data-folder paths; `BRIDGE_VERSION` is in `core/src/contracts/bridge-version.ts`) and panel-controlled `settings.json` (`bridge-settings/`). `security/`
  owns the system's password store for API keys (Keychain, `secret-tool`, Windows DPAPI; on Linux and Windows a plain 0600 file when that fails) and the scoped bearer tokens.
- `chats/`, `approvals/`, `memory/` and `prompts/` own durable conversation state and the AI's
  context: transcripts and per-turn event logs, the turn runner, attached-page context, saving a
  chat to a page, write-approval cards, banned-word review, the memory page and custom instructions.
- `automation/` owns the macOS login agent, the `@ai` graph-request worker, and `microphone-launcher/`, which
  runs `../scripts/make-logseq-launcher-macos.sh` to build the macOS "Logseq + Mic" launcher and put it in the
  Dock in Logseq's place (the panel's one-click fix for Logseq's missing microphone entitlement).
- `graph/`, `policy/` and `tools/` form the trusted graph-access boundary: CLI reads, the privacy
  filter, banned words, and the read, write, advanced, editor and consult tools. Privacy checks and
  approval-gated writes stay here.
- `rag/` has no index. Semantic search is answered by the panel's browser index
  (`panel-note-search.ts`); `note-sources.ts` re-reads the returned block refs through the asking
  model's privacy view.
- `tools/graph-write-tools/` has one file per tool family. They share `approval-flow.ts` (the card and the
  auto-approve decision), `visible-notes.ts` (what the model may touch) and `graph-writer.ts` (the CLI writes).
- `providers/`, `mcp/` and `http/` adapt the model clients (Claude CLI, Codex CLI, Ollama, API
  providers, echo for tests), the MCP endpoint and stdio adapter for connected apps, and the
  authenticated local HTTP API. Provider contracts live in `provider-types.ts`; model selection and
  validation in `provider-utils.ts`; API protocol shapes and SSE mechanics in
  `api-protocol-types.ts` and `api-stream-utils.ts`. In `http/`, `bridge-http-server/request-handler.ts` checks
  the origin and token, and `routes/` has one file per group of endpoints behind `api-router.ts`.
- `diagnostics/`, `observability/` and `runtime/` cover `doctor` and provider checks, the audit log,
  logging and turn traces, minimal child-process environments and temporary per-turn files.
  `shared/` holds tiny dependency-free helpers.

Shared, browser-safe logic lives in `../../core/src/`. Several modules here (privacy rules and
policy, redaction, approval queue, content review, tool contracts, graph-read rendering) are thin
compatibility re-exports of that code; change the core version, not the wrapper.

The built-in prompt is the runtime asset at `../prompts/bridge-system-prompt.md`, intentionally
outside `src/`. New modules use a descriptive noun for the domain plus a role suffix when needed (for
example `graph-read-tools.ts` or `provider-types.ts`).
