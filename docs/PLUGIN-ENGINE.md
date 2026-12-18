# Plugin engine migration

This document is the implementation ledger for moving graph-facing work from
the Node bridge into the Logseq plugin while retaining the bridge as an
optional Companion. It is intentionally a gated migration, not a rewrite.

## Where it stands (2026-12-12)

The milestones below are the step-by-step record. Several of their paragraphs describe a boundary
as "dormant", "unconstructed" or "not selected"; most of those are now live. This section and the
PLAN.md decisions log are the current state; HANDOFF.md §0 has the full summary.

| Track                    | State                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1 shared core           | Done. `core/` holds privacy, banned words, approvals, content review, ToolRunner, read tools and rendering, write-text and property grammar, memory, traces and the RAG chunker.                                                                                                                                                                                                                                                          |
| M2 SDK reads             | Done. `SdkGraphPort` is the browser-local engine's reader. The Companion HTTP-API reader was removed (2026-12-07), and so was the native-vs-Bridge parity command (Cleanup 2). The Bridge reads through the CLI only.                                                                                                                                                                                                                     |
| M3 browser-local chat    | Live, selected per chat from the Model menu. It runs on WebGPU models (G4), not Ollama: the plugin's direct Ollama client was removed and Ollama stays a Bridge provider. Banned-word review uses the existing cards.                                                                                                                                                                                                                     |
| M4 writes and state      | Live for eight reviewed tools: `append_blocks`, `update_block`, `create_page`, `rename_page`, `remove_pages`, `move_blocks`, `remove_blocks`, `update_tags_and_properties`. Links, new `#tags`, typed properties and verified positions are supported; schema changes stay with the Bridge. Privacy lists and banned words are edited per graph in Settings and are the source for both engines. The Bridge-import commands were removed. |
| M5 cutover               | Not started. The Bridge is still required for Claude, Codex, Ollama, API providers, MCP clients, memory, web search, save-to-page and `@ai` writes.                                                                                                                                                                                                                                                                                       |
| G0/G1 GPU and embeddings | Live. Qwen3 Embedding 0.6B (pinned, SHA-256-checked) powers the browser note index (store v3), which serves both engines.                                                                                                                                                                                                                                                                                                                 |
| G2 reranking             | Not added: it needs another model download. Search fuses vector hits with exact DB matches instead.                                                                                                                                                                                                                                                                                                                                       |
| G4 local chat models     | Live: Qwen3.5 0.8B and 2B (images), Qwen3 0.6B, Qwen2.5 Coder 0.5B, LFM2 1.2B (chat-only), installed from Settings.                                                                                                                                                                                                                                                                                                                       |

Open items: the manual TESTING sections for the later steps (4dq, 4ds–4dw, 4ef–4et) are cited in
PLAN.md but missing from TESTING.md, and browser-local `@ai` has no tools.

## Safety boundary

- The panel is injected into Logseq's DOM. The plugin runtime and the host share
  the Logseq trust boundary, so plugin storage is never a place for API keys.
- Privacy, approval, and graph-write semantics must stay code-enforced. Prompts
  are not a security boundary.
- The bridge remains the production fallback until plugin reads, writes, and
  privacy results match it in AI Sandbox.
- The plugin never uses the host command runner. The Companion owns process
  spawning, Keychain access, and external MCP stdio.
- No migration step writes the real graph. Manual verification uses AI Sandbox.

## Delivery order

### M0: baseline and compatibility

Record the current source-layout refactor as the starting point. Existing source
and focused tests are the tool inventory of record, rather than older planning
counts. Keep the existing bridge staging and release packaging working while
shared source is introduced.

### M1: source-only shared core

Core contains only browser-neutral contracts and pure code. Its tiny package
metadata declares ESM but has no workspace or dependency installation. The first
contracts are GraphPort, KeyValueStore plus ExclusiveLock, and runtime
identity/digest capabilities. The CLI graph reader implements GraphPort
unchanged.

The plugin and staged Companion both carry the same core source. Normalized
graph entities and EDN serialization have moved first; compatibility exports
stay in bridge paths while callers move incrementally.

### M2: SDK read adapter and parity

The first `SdkGraphPort` is implemented behind the same GraphPort boundary. It
owns Datascript input validation, SDK key normalization, property caching, and
a 500-result safety cap. The tested DB host ignores Datalog `:limit`, so the
adapter uses aggregate-only schema probes and fails closed if a normal read
returns more than its cap; this is deliberately not described as pagination
until the host exposes a verified pagination contract. It accepts only bound text inputs; entity IDs and UUID
literals are validated before fixed Datalog text is constructed. It drops the
SDK's added `content` and `full-title` keys recursively, so raw SDK maps never
reach normalized graph nodes or policy code. The beta Command Palette check
reads property metadata only and has no Companion dependency.

> Superseded (2026-12-07): the Companion HTTP-API backend below was removed. A variable left
> exported in a terminal silently switched a Bridge to it; the Bridge now reads through the CLI only.

The same core adapter also backs an opt-in, read-only Companion backend for
Logseq's native loopback HTTP API. It is selected only when the Companion
process has `LOGSEQ_AI_NATIVE_HTTP_TOKEN`; that secret is not a plugin setting
or bridge-config field. The backend uses a native graph guard, provides no
graph-write or CLI-only advanced tools, and leaves the CLI backend as the
default. It is a migration probe, not a Plugin-engine cutover or a replacement
for the Companion's model/provider boundary.

> Superseded: the parity comparison route was built, then removed with the other developer
> commands in Cleanup 2 (2026-12-07).

Next, run automated fixture parity and the beta check in AI Sandbox. Then add a
development-only, read-only comparison route when a Companion is available.
Compare normalized text, sent UUIDs, and hidden counts for every current read
tool in both local and cloud views before a plugin-engine read cutover.

### M3: read-only plugin-engine beta

> Superseded (2026-12-06/07): browser-local chat runs on WebGPU models (G4) with streaming and
> tool calls, and the plugin's direct Ollama client described in this section was removed. The
> Ollama, import and "Plugin beta" paragraphs below are history.

Add a per-chat Plugin engine beta choice. It begins with read-only tools and
non-streaming Ollama over Logseq Net.request. A buffered result must be converted
to normal provider completion events; streaming is not promised until a Companion
relay or a deliberate Ollama origin change is separately approved.

Beta chats use their own versioned storage namespace. Do not silently import
legacy chats. Production `EngineChatStore` instances use one JSONL journal per
chat below an opaque `engine-v1/graphs/g1-<sha256>/chats/` scope derived from
the exact active graph: the graph name is never a FileStorage key, and another
graph cannot enumerate those journals. Its metadata is the first record and
each message has a contiguous sequence number. It holds the strict cross-window
Web Lock for every read-modify-write operation and rewrites that one journal,
so it does not pretend FileStorage can append or transact. It validates the
complete versioned journal and fails closed on a malformed record, an unsafe
key, or a host without Web Crypto/Web Locks. There is intentionally no mutable
global chat index; old unscoped journals are not imported or discovered.
For optional records, the host adapter calls FileStorage's paired `hasItem`
endpoint before `getItem`: Logseq DB rejects an absent file rather than
returning its declared `undefined`. Only an explicit `false` is treated as
absence; malformed existence values and every other storage failure remain
fail-closed.

The dormant `PluginEngineTurnRunner` now composes that journal with injected
exclusive-lock and buffered local-Ollama ports. When an explicit caller invokes
it, it reserves 4,096 reply tokens with the existing conservative
three-characters-per-token estimate, keeps the injected system prompt and
current user input, then sends the longest coherent user-led suffix of durable
text that fits. It preserves every journal record; only the model request is
bounded. A context too small for that reserve, or current input that cannot fit
by itself, fails before taking a lock, writing storage or calling a model. It
then persists the validated assistant text before emitting buffered lifecycle
events. Its default path has no graph, tool, approval, audit, panel, or
plugin-entry dependency; an already cancelled turn touches neither storage nor a
model. An explicit optional tool-loop port can replace only the buffered model
call, but no app code constructs that port or its dependencies. No existing
Bridge chat is imported. A user-triggered Command Palette storage check still
creates then removes only its empty journal and never reads a graph. A future
per-chat beta selection must add the read-only policy/tool path separately.

The M3 transport boundary is a `PluginOllamaClient`, constructed only with
the documented `logseq.Net.request` surface. Its base URL is fixed to one
normalized `http://127.0.0.1:<port>` origin. It calls only `/api/tags`,
`/api/show`, and (when the dormant runner is explicitly called) `/api/chat`.
The catalog admits only local, tool-capable models: cloud-style names and any
`remote_host` entry are refused. A chat request rechecks that catalog, sends
`stream: false`, `cache: false`, `retry: 0`, and `abortable: true`, and passes
the caller's abort signal to the host proxy. Its fully buffered JSON result is
strictly parsed into provider-compatible completion events; unexpected tool
calls are refused until a reviewed plugin tool lifecycle is composed.

A separate dormant `completeToolRound` method is now a transport-only
precondition for that later lifecycle. It can send 1–32 bounded function
schemas in one buffered request and returns at most 16 calls only after their
names and JSON-object arguments validate against the schemas it sent. It has no
ToolRunner, executor, graph, audit, review, storage or panel dependency, and
is not constructed or called by the app. A later request may include only a complete
ordered assistant-call/tool-result transcript with matching offered names; the
transport maps that narrow API to Ollama's wire fields and rejects missing,
extra or out-of-order results before catalog/model I/O. A future reviewed
runner, not the transport, must supply every tool result. The regular text
completion path still refuses returned tool calls. This is a wire/parser
boundary, not a tool loop or a model-route activation.

The first dormant `PluginEngineToolLoop` can now be injected into that turn
coordinator, but it remains absent from the app. It asks its injected reviewed
runner for definitions once, filters to `kind: 'read'`, sends only those schemas
to the tool-round transport, and rechecks that every returned name was offered.
It snapshots requests, limits one turn to 16 model rounds and 128 tool calls,
refuses calls from a length-limited reply, and keeps the same reply-reserved
context policy by dropping old durable history first and replacing only older
tool-result text with a content-free marker. It never makes graph calls itself:
the injected runner must own the policy, reader, content review, audit and
activity behavior. The entry point constructs neither the loop nor such a
runner, so this is tested composition, not a selectable tool/chat route.

`createPluginEngineReadOnlyRuntime` is the next source-only composition seam.
It requires an explicit normalized graph reader, shared `Policy`, active-DB
guard, chat/lock ports, buffered text-and-tool-round Ollama port, `ContentReview`,
content-free audit sink and activity sink. It then constructs exactly the two
bounded read ToolDefs, a reviewed `ToolRunner`, `PluginEngineToolLoop`, and
`PluginEngineTurnRunner`. It has no write definitions or approval queue, and it
does not import settings, read a privacy snapshot, create host adapters, invoke
a turn, or register a UI route. A fake-only integration test covers the full
read result → review/audit/event → tool transcript → final durable answer chain;
`plugin-entry.ts` imports none of this composer.

The composer also supplies its audit sink to `PluginEngineTurnRunner`. That
optional runner port records content-free `turn.start` immediately before the
local call and `turn.end` before a successful completion is exposed; errors and
cancellation attempt a safe end outcome too. Audit failures therefore cannot
create an unrecorded model request in the composed path. The standalone runner
keeps the port optional only so its narrow source-only text seam remains usable
in focused tests; the app still constructs neither form.

The full runtime also requires a removable chat port and an audit port with
explicit `forget(chatId)`. Its `removeChat` method validates the engine UUID and
serializes through the same per-chat turn lock, then deletes the content-free
audit receipts before the engine journal. A failed audit cleanup leaves the
journal intact for retry rather than leaving identifiers behind after chat
deletion. This is still a source-only method: it does not cancel a turn, read
state by itself, or expose a panel/HTTP deletion action.

`createPluginEngineNativeReadOnlyRuntime` is the first concrete host-adapter
factory on top of that generic composition. It constructs plugin-owned,
active-graph-scoped FileStorage/Web-Lock chat and content-free audit storage,
plus instruction/custom-rule stores and `SdkGraphPort`, but
first requires a saved `PluginPrivacySnapshotStore` policy for the exact active
graph and verifies the DB schema. The graph-bound v3 snapshot includes the
global banned-word safeguard; the factory constructs `ContentReview` from that
exact list and its own audit sink, accepting only future card/UI hooks from a
host. It fingerprints the complete policy and requires an active-graph host
port: construction, every future turn, direct tool-loop call, and content review
recheck both identities. Missing/corrupt/cross-graph or changed privacy
therefore fails before the turn lock/journal, DB/model/tool work or a stale tool
result; it never copies Bridge files or settings. It builds the system prompt
from the explicit caller base (or a saved explicit custom-rule override) plus
the engine's own instructions snapshot. The plugin now supplies its own
read-only beta base prompt (not the Bridge prompt or path) to the readiness
preflight and to one explicit **Plugin beta** chat route. The preflight still
constructs then discards the factory. The selected route is never the default:
historical and new ordinary tabs continue to use Bridge. It constructs the same
snapshot/schema-guarded factory only after the user selects it, persists only
graph-scoped engine chat/audit state, and uses already-installed eligible local
Ollama models through Logseq's native request boundary. It does not proxy the
chat through Bridge, call a cloud provider, use browser `fetch`, pull a model,
accept attachments, save a chat to a page, search the web, or write the graph.
The existing content-review state is bound to the snapshot and the selected
Plugin beta client now connects it to the unchanged shared approval-card UI.
It emits the same `approval.request`, `approval.resolved` and `notice` event
vocabulary as the Bridge cards and keeps the card/decision state only in
memory. A choice is valid only for its pending native turn; Stop, deleting the
chat and closing its tab abort a waiting review before the turn can remain
blocked. The reviewer still withholds a match by default, records its own
consent receipt and sends no unreviewed text to the local model. This is only
review of read output: no plugin write approval or queue has been activated.

There is no background Plugin-engine request or automatic model selection. The
user-triggered **Check Plugin engine Ollama (beta)** command still performs
catalog reads only and reports a count, never a model name; it does not call
`/api/chat`, start a model, or download one.

The allow/deny grammar and the `Policy` visibility decision now live in the
browser-safe shared core. The Bridge keeps compatibility exports, while the
plugin has its own narrow re-export for a future read-only tool layer. This is
not a policy cutover: plugin settings do not load rules into it yet, and no
plugin graph/tool/chat path constructs the policy. The migration matters because
the eventual local/cloud filter will execute the same fail-closed code in both
runtimes rather than reimplement privacy semantics in the panel.

The core also owns exact Local/Cloud/None list normalization: it preserves the
setting text, limits and deduplicates rules, compiles all three lists before a
`Policy` can receive them, and returns no partial replacement on an invalid
entry. The Bridge's existing file-backed `PrivacyRules` delegates to that
normalizer but remains the only persistent/active policy path.

The plugin now has one visible, explicit `PluginPrivacySnapshotStore` import
path, not an automatic migration. **Import Plugin engine privacy policy
(beta)** calls a plugin-token-only Bridge endpoint with Logseq's active graph
identity. The Bridge follows and rechecks that same graph before returning only
raw config deny/allow rules, normalized Local/Cloud/None pills, and the global
banned-word policy; the plugin requires the return identity to match exactly,
then validates and writes one locked v3 `engine-v1/privacy/policy.json` record.
An absent record returns no policy; malformed, v1/v2, unbound, or cross-graph
records throw rather than infer or relax settings. This command does not read
Bridge files or graph/note data, and it does not construct a runtime, chat,
model or UI route.

The first source-only native read-tool foundation is `PluginEngineReadOnlyTools`.
It exposes only bounded `getPage` and `searchPages` methods, and takes an
explicit normalized `GraphPort`, shared `Policy`, and active-DB `ensureGraph`
guard from a future composition layer. It validates the caller's `cloud` or
`local` locality before it can touch the host, hides a private page as missing,
omits a hidden block subtree, and redacts declared references whose targets are
hidden or unresolved. Page output is capped at 500 graph blocks, depth 20 and
30,000 characters; it intentionally omits properties, tags, assets and
appended tool IDs. Its result has source UUIDs only for a future local
audit/receipt layer.

This is deliberately not a ToolRunner or a cutover: `plugin-entry.ts` does not
construct it, no settings populate its policy, and no model, UI, network,
storage, content-review, banned-word, event, audit, or approval path calls it.
The focused tests use a fake graph only. A later reviewed composition layer must
wrap its text as untrusted note data and add those lifecycle controls before any
model can reach it.

The same foundation now has a dormant adapter that can produce only
`search_pages` and `get_page` shared ToolDefs. It rejects unknown arguments
before it calls a reader, turns only deliberate bounded-read input refusals into
ordinary model-visible input errors, and otherwise preserves opaque host
failures. A fake-only test injects it into the shared `ToolRunner` to prove
untrusted-note framing, content-free receipts and lifecycle events. The adapter
does not construct the reader, policy, runner, reviewer, audit/event sink,
model, UI or a graph route; `plugin-entry.ts` imports none of it.

The graph-backed memory read boundary is shared as well. `MemoryPage` accepts
only an injected locality-aware, privacy-filtered page reader; it caches that
already-safe view briefly, renders block lines under the existing 6,000-
character cap, and wraps them as untrusted `<memory>` data. Bridge compatibility
exports retain the active memory page and reviewed `remember`/`forget` route.
The plugin merely re-exports the boundary: it constructs no reader, page,
memory-write tool, prompt or model path.

The content-free turn-trace recorder is shared too. It reads lifecycle events
field-by-field, retaining only validated operation identifiers, numeric usage
and counts, and stable error codes; human-facing deltas, labels and errors do
not enter a trace. Bridge compatibility exports retain its live inspector and
append-only trace file. The plugin merely re-exports the pure recorder and
constructs no provider observer, durable trace store, graph/model route or
panel inspector.

The shared graph core now also owns the property vocabulary used by both read
descriptions and future reviewed edits: settable-type rules, safe built-in
allowlist, human-readable type labels, exact/case-insensitive name resolution,
and calendar/date-time parsing. It preserves the canonical tool-input error for
ambiguous user property names. The plugin only re-exports this pure grammar;
it does not construct a property reader, writer or graph route.

The proposed-write text grammar is shared too: bounded outline normalization,
tag detection and EDN encoding, and compact approval-card labels now live in
core with the standard tool-input errors. This is only proposal validation. The
plugin re-export does not construct a graph writer, approval card, write tool,
or mutation route.

The privacy-aware graph-read contract and renderer now live in core too. They
accept an injected normalized graph reader and policy, then provide visible
collection, hidden-link resolution, outline/search/discovery rendering,
property display and bounded range/input guards. The Bridge compatibility
exports retain the live behavior. The plugin merely re-exports these primitives:
it constructs no reader, tool route, model prompt or mutation path.

The full privacy-filtered read-tool catalog now shares that core too: page,
block, search, backlink, task, discovery and property tools all take the same
injected dependencies and preserve their bounded schemas. Bridge-only graph
guarding remains outside core. The plugin re-exports the catalog but constructs
no reader, tool route, model prompt or mutation path.

The UI-only editor navigation definitions are shared too. Their page/block
lookups use the same injected reader and policy, then request a host event only
when an interactive panel context supplies one; connected apps fail closed.
The Bridge retains the live event subscriber. The plugin merely re-exports the
definitions and constructs no host caller, reader, model route or mutation path.

The small property-write helpers are shared as pure groundwork as well: safe
EDN-keyword validation and approval-card value formatting now live in core with
the standard graph error. They do not know how to write a graph. The plugin
only re-exports them and constructs no writer, approval route, model prompt or
mutation path.

The banned-word grammar and `ContentReview` state machine are now shared too:
`core/` owns list validation, case-insensitive whole-word/phrase and `/regex/`
matching, rendered-text units, remembered hash/UUID decisions and the
fail-closed card flow. It gets SHA-256 through browser Web Crypto (or an
injected digest port) and receives approval, cancellation, notice and audit
ports instead of Node services. The Bridge re-exports it and remains the only
selected/live constructor, backed by its settings, cards and audit file. The
unselected native factory now constructs it only from the imported v3 snapshot
and engine audit sink; there is still no plugin setting, card, decision
persistence, selected graph caller, selected ToolRunner or model caller. A future engine
must still compose the UI controls before any note text can reach a model.

The provider-neutral tool vocabulary, argument validators and `ToolRunner` now
also live in `core/`. The runner accepts tools, audit/event sinks, a queue,
reviewer, identity source and optional host adapters as explicit inputs; it has
no Node or graph import. The Bridge wrapper supplies its `GraphError`
classification, structured failure log and connected-app label while preserving
existing behavior. The plugin merely re-exports the browser-safe layer: its
entry constructs no runner, tool, reviewer, queue, audit/event sink or model
loop, so this does not expose graph data or enable a chat route.

The hidden-reference redactor also now lives in the shared core. The existing
Bridge path keeps its compatibility import and behavior, while the future
plugin read layer consumes the same function: only declared `[[title]]`,
`#[[title]]`, `#tag`, `[[uuid]]`, and `((uuid))` links to a hidden/unresolved
target are replaced with `[hidden]`; ordinary matching words are left alone.
This shares a fail-closed primitive, not a plugin-engine activation—the only
plugin caller remains the unconstructed source-level read-tool foundation.

The shared core now also declares the provider catalog (`Effort`, `ModelInfo`)
and content-free lifecycle event vocabulary. The Bridge preserves its existing
provider compatibility exports; buffered plugin Ollama events are statically
checked as a constrained subset of that same vocabulary. This is only a type
and event-shape boundary: it does not start a provider, construct a TurnRunner,
persist an event, select a model, or change the buffered/no-tool Ollama rules.

The approval-card vocabulary and its small state machine are now browser-safe
core code: preview bodies, requests/views, decisions, outcomes, the narrow
future ports, and `ApprovalQueue` itself. The queue receives an event sink,
clock and secure-ID source instead of importing Node, so it can later be
composed in the plugin without copying card semantics. The Bridge re-exports it
as `Approvals` and is still its only production constructor, preserving all
existing HTTP cards. The plugin has no queue instance, decision handler,
ToolRunner or write path.

### M4: writes and durable state

Port one write family at a time behind an SDK writer adapter. For each operation,
run a Sandbox probe matrix for tags, links, property values, preview rendering,
apply, and re-read. Keep bridge writes as a rollback route until every current
approval and privacy regression passes.

The first such boundary is intentionally smaller than a write route:
PluginEngineSdkInsertWriter turns only strict, two-space-indented plain-text
outline blocks into an injected Editor.insertBatchBlock append under a known
UUID. It checks the caller's active graph immediately before the call, supports
pre-call cancellation, requires a complete UUID confirmation for every planned
block, and accepts only an immutable plan it created. Links, tags, macros and
properties are refused rather than inferred. The live host returns one valid
UUID for every batch node in a contained disposable-page probe. Its batch call
pins sibling:false: that is the only verified child placement. The omitted
host default inserts a page sibling, and sibling-before mis-targeted a stale
disposable page in the position matrix, so no alternate position is exposed.

> Superseded (2026-12-07/08): links, new `#tags`, typed properties, verified insert and move
> positions, pages, renames and removals are now available; see the status table above.

The selected Plugin beta route composes one append_blocks ToolDef with the
shared approval-request/view contract: it always previews the exact outline,
checks parent visibility/privacy before and after the card, forwards abort, and
records content-free target UUID receipts. It has no Logseq global,
auto-apply, or broad write caller. Tags, links, properties and positioning
remain unavailable pending their own Sandbox checks.

Only this selected route adds opaque append-ref handles to a current-turn page
read. The model never receives a UUID; a handle cannot resolve outside that
chat turn and the actual parent is rechecked before mutation.

The same handle set supports one selected update_block definition. It replaces
only one visible block with a single plain-text line after a diff card and an
unchanged-content recheck.

Move chats, instructions, privacy lists, memory, audit, and traces one domain at
a time with explicit export/import and deletion tests. Pure policy state is
separate from FileStorage or bridge filesystem persistence.

The first plugin audit foundation is deliberately smaller than an audit
migration: `PluginEngineAuditStore` is an unconstructed `AuditPort` backed by
one versioned JSONL receipt journal below the same opaque exact-active-graph
root as chats (`engine-v1/graphs/g1-<sha256>/audit/receipts.jsonl`). It accepts
only the shared, content-free receipt fields, bounded UUID lists and counts,
rewrites under the cross-window Web Lock, and fails closed if the stored state
is malformed or Web Crypto/Web Locks are unavailable. Its explicit
`forget(chatId)` removes only that engine-owned journal and removes every
receipt or torn line that still names the deleted chat. It neither reads Bridge
`audit.jsonl` nor is built by `plugin-entry.ts`; old unscoped receipts are not
discovered, and no graph, model, UI or live audit path changed. A later explicit
import/export and cutover still need their own migration, retention and deletion
review.

> Superseded (2026-12-07): the import commands in the next two paragraphs were removed in
> Cleanup 2. The engine's own instructions and rule override are edited through the panel's
> instructions editor (`PluginEngineChatClient.saveInstructions`), and its privacy lists in Settings.

Custom instructions now have the same staged shape. Browser-safe core owns the
existing normalizer (line-ending cleanup, control-character removal and the
8,000-character bound) and the safe user-instruction prompt wrapper, so the
Bridge keeps behavior through a compatibility export rather than a duplicate.
`PluginEngineUserInstructionsStore` can later persist exactly one normalized,
versioned `engine-v1/instructions/user.json` snapshot under the cross-window
Web Lock; blank input deletes only that key and malformed state throws. The
visible **Import Plugin engine custom instructions (beta)** command now provides
the one explicit import: a plugin-token-only Bridge route returns only the
normalized global user-authored string. It excludes rule overrides, the
built-in prompt, file paths, graph/note data and timestamps; the plugin requires
the exact response shape before replacing its own record. It does not construct
a runtime or send the text to a model. Reviewed settings/prompt composition
remains separate future work.

Custom rule overrides now have a matching but deliberately distinct migration.
The visible **Import Plugin engine custom rules (beta)** command receives only
`{ override: string | null }` from a plugin-token-only Bridge route. A string is
the normalized edited override; `null` says to remove the plugin override and
use the plugin's own caller-supplied built-in base. The route does not return
the Bridge built-in prompt, a path, graph/note data or timestamps. The plugin
requires the exact response shape, rejects blank/malformed state, and stores a
non-empty override in its own Web-Locked `engine-v1/instructions/rules.json`.
The native factory reads that store before adding imported custom instructions;
privacy, approvals and tool constraints remain code-enforced independently of
any prompt text. No command selects a runtime or starts a model.

### M5: Companion and cutover

Define the loopback relay capability contract before slimming the bridge:
strict Host and Origin validation, bounded request types, per-session
cancellation, no graph-read endpoint, no durable raw-note payload, and fixed
provider hosts for Keychain proxying. Then relay Claude, Codex, and external MCP.

Make the plugin engine default only after read/write/privacy/RAG manual Sandbox
regression succeeds. Retain the bridge-engine switch for at least one release
cycle. Delete bridge graph logic only after the plugin works with Companion
stopped.

## GPU track

The GPU track is intentionally independent from the migration. It is local-only
and opt-in; a GPU model must never be fetched because a plugin starts.

### G0: capability and worker gate

Implemented in the initial migration slice:

- a command-palette action named Logseq AI: Check GPU readiness;
- a module worker that requests a WebGPU adapter only;
- feature and selected-limit reporting;
- a local-model manifest schema requiring an immutable revision, local path,
  and exact path/size/SHA-256 records for every model file.

The gate does not create a WebGPU device, run inference, contact a model host,
or touch browser built-in AI APIs.

### G1: embeddings

The browser-only runtime foundation is now implemented. The exact approved
`@huggingface/transformers@4.3.2` package was installed with
`--ignore-scripts`; no model was downloaded. It is dynamically imported only by
the GPU worker when an explicit prepare request arrives. Webpack selects ONNX
Runtime's external-WASM build and emits the worker's single-threaded WASM and
factory as local plugin assets. Node-only transitive packages are aliased out of
the browser bundle.

Before a pipeline is created, the worker disables remote models, filesystem and
persistent browser caches, and cross-origin storage. It permits fetches only to
the selected manifest's exact approved artifact URLs below the plugin's `lsp:`
asset root and the two emitted ONNX Runtime assets; HTTP(S), another plugin's
path, and an undeclared sibling model file are rejected even if a library
default changes. The WASM factory is preloaded in worker memory so it uses the
paired local binary. Requests to prepare, embed, release, and probe
are serialized to prevent a model teardown racing an embedding request.

> Superseded (2026-12-07): models are now installed from Settings and the embedding model serves
> the note index; see the status table above.

The worker API can prepare a locally supplied manifest, embed text with
mean-pooling plus normalization, and release the pipeline. It is intentionally
not exposed as a model picker yet: no model artifact is installed or offered.
Before a future embedding batch crosses the worker boundary it is capped at 64
text values, 128 KiB each and 512 KiB total; the client rejects malformed,
ragged, non-finite or wrong-count vectors before a caller sees them. The runtime
repeats the input gate before pipeline invocation. Each candidate model still
needs its own approval, immutable revision, content-SHA verification at
onboarding, download size, disk location, cleanup, full reindex story, and AI
Sandbox benchmark.

First benchmark candidates in AI Sandbox against the current local embedder:
tokens per second, cold and warm memory use, retrieval recall on a small
Ukrainian/English gold set, cancellation, device-loss recovery, and UI long-task
time. Changing embedding model requires a full index rebuild.

### G2: reranking

Only add a local reranker after G1 proves worker lifecycle and retrieval quality.
It receives already privacy-filtered candidate text and must have the same
delete/rebuild and cancellation guarantees as embeddings.

### G3: intentionally not in scope

No separate helper or browser-only external-input API is shipped.

### G4: local chat models

Offer sizes only after each candidate completes the existing tool-use task
matrix. Models that fail tool use can be plain-chat only. Larger local models
remain an Ollama/Companion path when they do not fit the plugin runtime.

## Verification gates

1. Core source contains no Node, filesystem, process, Buffer, or storage-specific
   imports.
2. Plugin type-check, unit tests, build, and release staging pass.
3. Bridge focused tests continue to use bridge paths as their behavior oracle.
4. AI Sandbox parity reaches zero normalized read differences before any plugin
   write or cloud-provider cutover.
5. GPU work proceeds only after its package and each model download receive
   explicit approval. G0/G1 runtime scaffolding does not constitute approval to
   download, install, or offer a model.
