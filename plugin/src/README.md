# Plugin source layout

The source tree is grouped by responsibility so a change has one natural home. A module with a
separate type surface is a folder with `index.ts` and `types.ts`.

- `app/` is the Logseq-specific composition layer. `plugin-entry.ts` registers lifecycle hooks and
  commands; `plugin-app.ts` connects the services. `panel-host.ts` makes, shows and rebuilds the panel and
  `panel-mount/` owns its DOM mount. `logseq-editor-port.ts` and `logseq-write-editors.ts` are the ports to Logseq,
  `settings-sync.ts` applies changed settings, and `browser-local/` owns the GPU worker, local models, note index,
  dictation and browser-local chats. The Bridge glue
  lives here too: `bridge-setup.ts` (copyable install commands and the files behind the one-click buttons), `bridge-service/` (those buttons on every system: state, install, restart, uninstall, the copied command, pairing),
  `logseq-bridge-client.ts` (health probe and client construction), `bridge-channels.ts` (follows the
  Connected apps and Inbox chats), `bridge-privacy-sync.ts` (sends the open graph's privacy lists and
  banned words to the Bridge) and `bridge-ai-relay.ts` (tells the Bridge which blocks mention `@ai` when
  a Bridge model answers them). `plugin-engine-chat-client.ts` makes the browser-local engine look like
  a Bridge client to the chat view (its turns, events and reviews are in `plugin-engine-chat/`); `right-sidebar-pages.ts` reads which pages are open in Logseq's
  right sidebar.
- `transport/bridge-client/` is the authenticated HTTP/SSE client for the local Bridge, with a
  `logseq.Net` long-poll fallback: `bridge-transport.ts` makes the requests and `chat-event-stream.ts` follows a chat.
- `chat/` owns per-chat UI: the chat view, attachment input, approval cards, the Inbox, the context
  popover, the chat-options, Bridge and Engine dialogs, and `panel-requests/`, which answers the
  Bridge's note-search and rename requests from this panel. In `chat-view/`, `index.ts` connects the parts:
  `chat-stream.ts` keeps the chat in step with the stored one, `chat-feed.ts` turns events into what is shown
  (`transcript.ts`, and `run-view.ts` for the running reply), and `composer.ts` with `message-sender.ts` sends.
- `panel/panel-shell/` owns the outer panel: `engines.ts` (both engines' models and chats, and which one a tab uses),
  `tab-workspace.ts` (tabs and splits, with `tab-drag.ts` and `split-box.ts`), `sidebar.ts`, `connection-status.ts`
  and `instructions-editor.ts`; `panel/chat-handoff.ts`
  copies a chat's text to the other engine. `workspace/tab-layout/` is the pure tabs-and-splits model.
- `settings/` owns appearance, approval preferences, keyboard shortcuts, persisted preferences and the
  plugin-settings schema, plus four blocks of custom DOM on Logseq's settings page: the Bridge service buttons, per-graph privacy
  lists and banned words, browser-local model install and note-search controls, and API keys (sent to
  the system's password store, never stored as a setting).
- `engine/` is the browser-local engine. It runs with no Bridge:
  - `gpu/`: the serialized WebGPU worker (transformers.js), pinned model manifests, the install worker
    that downloads and SHA-256-checks every model file, and the model catalog.
  - `native-huggingface-chat/`: the chat transport for browser-local models (exact prompt fitting with
    the model's tokenizer, streaming, `<tool_call>` parsing, image input for Qwen3.5).
  - `native-rag/`: the graph-scoped note-search index (float16 vectors only, in shards; embedded by
    the GPU worker, held and scored in a separate vector worker), the refresh scheduler and hybrid search. It serves browser-local chats,
    Bridge chats and Bridge `search_knowledge` calls.
  - `native-ai-automation/`: `@ai` answered by a browser-local model, written back as inert text.
  - `native-read-only-runtime/`: the production factory. It needs the graph's saved privacy snapshot
    and a supported DB schema, builds the graph-scoped stores and SDK reader, owns content review, and
    rechecks graph and policy before every turn and tool call. The name predates its writes.
  - `read-only-runtime/`, `tool-loop/`, `turn-runner/`: the generic composer, the bounded tool loop and
    the per-chat turn coordinator.
  - `read-only/` (`get_page`, `search_pages`) and the reviewed writes `reviewed-append-write/`,
    `reviewed-update-write/`, `reviewed-page-write/`, `reviewed-block-structure-write/` and
    `reviewed-metadata-write/`, on the shared review steps in `reviewed-write/`. Every write shows a card and never auto-applies. Models get opaque
    per-turn handles, not UUIDs.
  - `sdk-graph/` and `sdk-insert-writer/`: the Logseq SDK read and insert adapters.
  - `chat-store/`, `audit-store/`, `privacy-store/`, `instructions-store/`, `rules-store/` and
    `storage/`: versioned FileStorage records under an opaque per-graph scope, guarded by Web Locks.
  - `proposed-text/`: what a browser-local model may write into a block (links, tags, refused
    constructs). `privacy/`, `content-review/`, `tool-runner/` and `ollama/` are thin re-exports of
    `core/` and shared provider-event helpers.
- `contracts/` holds the plugin/Bridge wire types and webpack asset declarations; approval-card fields
  alias the shared core contract. `metadata/panel-version.ts` is build metadata.
- `shared/` holds the icon library, safe Markdown renderer (with local Mermaid SVG), popup menu, usage
  summary and context ring; `styles/panel-theme.ts` combines the component styles in cascade order.
- `index.ts` remains the conventional webpack entry point.

## Dependency rules

- Logseq globals stay in `app/`. The two exceptions need the host directly: the `logseq.Net` fallback
  in `transport/` and settings persistence in `settings/persisted-preferences/`.
- Reach the Bridge only through `transport/bridge-client/`.
- Keep layout operations independent of the DOM.
- `chat/` and `panel/` may depend on the lower-level folders, but lower-level folders must not import
  either shell.
- `engine/` code receives Logseq through injected ports (graph, editor, storage, lock), so it can be
  tested with fakes. Shared rules come from `../../core/src/`, never a local copy.
