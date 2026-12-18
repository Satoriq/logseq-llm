# Logseq AI shared core

Browser-safe source shared by the Bridge (`../bridge`) and the plugin's browser-local engine
(`../plugin/src/engine`). It holds the rules both engines must apply identically: privacy, banned
words, approval cards, tool contracts, graph-read rendering and write-text validation.

Its minimal package metadata only declares ESM for Node type checking. It has no workspace, scripts,
dependencies, lockfile or runtime installation.

## Rules

- No Node built-ins, `process` or `Buffer`, and no assumptions about a filesystem, shell, SQLite,
  browser storage or a Logseq global. `bridge/test/core-boundary.test.ts` enforces this.
- Runtime-specific work goes behind the ports in `src/contracts/` (graph, storage, runtime, provider,
  audit, tool), which each engine implements.
- Behavior changes here affect both engines. The Bridge tests are the behavior oracle; the plugin has
  matching `core-*.test.ts` tests.
- The plugin bundles whatever core source it imports. `plugin/scripts/stage-bridge.mjs` copies this
  folder to `plugin/core/` because the staged Bridge imports it directly.

## Layout

| Folder                        | What it owns                                                                                                                                                                                                                                                                                                |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/contracts/`              | Ports and shared shapes: `GraphPort`, storage and lock, runtime identity/digest, provider catalog and lifecycle events, approval cards, audit receipts, tools, the browser engine's privacy snapshot, the Bridge event contract and its parser, and the chat, settings, Codex, API-key and Inbox wire types |
| `src/policy/`                 | Privacy rule grammar, the fail-closed visibility policy, Local/Cloud/None list normalization, hidden-reference redaction, banned-word matching                                                                                                                                                              |
| `src/approvals/`              | `ApprovalQueue` (card state machine with injected clock, IDs and events) and `ContentReview` (banned-word review)                                                                                                                                                                                           |
| `src/tools/`                  | Tool contracts, `ToolRunner`, the privacy-filtered read-tool catalog and rendering, editor navigation tools, write-text and property-write helpers                                                                                                                                                          |
| `src/graph/`                  | Normalized graph entities, EDN serialization, property grammar, query helpers, and `SdkGraphPort` (reads through Logseq's `DB.datascriptQuery`)                                                                                                                                                             |
| `src/rag/`                    | The contextual chunker used by the browser note index                                                                                                                                                                                                                                                       |
| `src/prompts/`, `src/memory/` | Custom-instruction and rule-override normalizers, memory-page parsing and prompt framing                                                                                                                                                                                                                    |
| `src/observability/`          | Content-free turn traces                                                                                                                                                                                                                                                                                    |
| `src/shared/`                 | Small string helpers and local-model context math                                                                                                                                                                                                                                                           |

The Bridge reaches most of this through thin compatibility modules under `bridge/src/` (for example
`bridge/src/policy/privacy-rules/index.ts`), so its import paths stayed stable while code moved here.
