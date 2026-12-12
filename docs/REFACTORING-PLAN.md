# Refactoring plan: readable, consistent, reusable code across Logseq AI

## Handoff for the next session (read this first)

- **Saved here on 2026-12-12** at the end of the planning session (uncommitted until the user commits it).
  The refactoring itself starts in the next session, at Phase 0.

- **Status (2026-12-12):** the analysis and this plan are done and agreed. **Nothing is implemented yet.** The repo is
  `logseq-llm` (branch `claude/logseq-ai-chat-panel-rb9b9w`). The working tree holds a large uncommitted restructure
  (426 untracked + 121 modified files) that the user is committing themselves.
- **Start with Phase 0:** confirm with the user that the work is committed and `git status` is clean, then record the baseline.
  Next is Phase 1. Before any `npm install`, list the exact packages and versions and wait for the user's OK.
- **Read first:** `CLAUDE.md` (the user's rules, loaded automatically) and `docs/HANDOFF.md` §9 ("How to work on it").
  An earlier draft, `docs/QUALITY-REFACTORING.md`, has been removed; this plan supersedes it.
- **The user's rules that matter here:**
  - Install nothing without approval.
  - Test in the "AI Sandbox" graph, never the real graph.
  - The repo is public: no personal paths, tokens or graph content in commits.
  - Small, testable steps.
  - Verify facts in the source rather than assume.
  - Commit or push only when asked.
- **Decisions already made:**
  - ESLint + Prettier (dev-only).
  - The user commits the current work first.
  - Refactor bookkeeping (version bump + TESTING.md section + PLAN.md row) once per phase. Behavior changes keep the full per-change rule.
  - Docs: code only, plus `docs/CODE-STANDARDS.md`.
- **Commands and gotchas:**
  - Plugin: `cd plugin && npm run typecheck && npm test && npm run build`, and `npm run test:ui` (Playwright).
  - Bridge typecheck until Phase 1 fixes it: `node plugin/node_modules/typescript/bin/tsc --noEmit -p bridge/tsconfig.json --typeRoots "$PWD/plugin/node_modules/@types"` (from the repo root).
  - Bridge tests: `cd bridge && node --test --test-timeout=60000 "test/**/*.test.ts"`. Run them **outside** the Claude Code sandbox: they bind 127.0.0.1 and otherwise hang with `listen EPERM`.
  - Both typechecks were clean at plan time.
- **How the numbers below were measured** (re-run them to compare progress until ESLint's suppression counts take over in Phase 1):
  - An in-memory Node script using `plugin/node_modules/typescript` walked `core/src`, `bridge/src`, `bridge/bin` and `plugin/src`.
    - Per function-like node it counted lines, and cyclomatic complexity as +1 for each `if`, `?:`, loop, `case`, `catch`, `&&`, `||` and `??`, stopping at nested functions.
    - It also measured nesting depth.
  - An import graph covered reachability and cycles.
  - Duplication counts came from `grep -rhoE` searches, for example `setAttribute\(`, `lsai-[a-z0-9-]+` and the UUID regex `\[0-9a-f\]\{8\}-`.

## Context

The user rejected a first, mostly structural plan as too high-level. Their feedback, using `Panel.#strip` as the example: unclear
names (`strip`, `#h`, `next`); the same `setAttribute`/`addEventListener` lines repeated; long flat runs of statements
instead of functions split by responsibility; raw strings that should be constants; the same DOM operations rewritten
again and again instead of shared helpers. "Every function is written as if it exists separately from the project."
They also want those functions rewritten, not only moved.

The planning session measured how widespread each habit is (TypeScript compiler API plus searches over core 4.3k, bridge 12.5k and plugin
22.7k lines). It is project-wide. This plan fixes it with five things: a shared toolkit, a constants policy,
function-writing and naming rules, a file-by-file rewrite program enforced by automated gates, and further best practices.
The structural findings from the first plan (giant units, untyped protocol, drifted security rules, CI gaps) stay in, compressed.

**Already decided:**
- Tooling: ESLint + Prettier, dev-only.
- The user commits the current uncommitted work first (about 26k lines exist nowhere else).
- Refactor bookkeeping (version bump, TESTING section, PLAN row) happens once per phase.
- Docs: code only, plus a `docs/CODE-STANDARDS.md` rulebook.

## 1. Diagnosis: the habits, and how widespread they are

`Panel.#strip` (`plugin/src/panel/panel-shell/index.ts:1009-1058`) shows all of them in 50 lines:
- 8 attribute assignments in a row.
- 6 inline listeners, re-bound on every render and never released.
- A class string built by four chained `${cond ? ' lsai-x' : ''}`.
- A 4-level nested ternary picking `next`.
- 14 raw class, id and text strings.
- A hidden side effect: it sets `id`, `role` and `aria-labelledby` on the *chat view's* root.

| Habit | Project-wide evidence |
|---|---|
| Hand-rolled helpers, one per file | The element factory exists **12 times** under 5 names (`#h`, `create`, `createElement`, `element`, `text`). The button factory exists **11 times** with **5 different signatures**. The modal shell (wrapper, dialog, ARIA, header, close button, Escape, backdrop, focus restore) is copy-pasted into **3 dialogs**. Escape handling appears in 6 files, outside-click ×3, focus restore ×3. The `'lsai-hint lsai-bad'` status line appears ×10 |
| Attribute and listener boilerplate | 209 `setAttribute` calls (62 in chat-view, 68 in mermaid). 116 `addEventListener` calls but only 22 removals (listener leaks in a panel living in Logseq's DOM). 63 `.hidden =` and 55 `.className =` assignments |
| Raw strings | **759** `lsai-*` literals (classes, ids, CSS variables, data attributes) covering 436 names. The TS↔CSS link is unchecked: 58 TS names have no CSS rule and 17 CSS classes are never referenced literally (some are built dynamically). 27 `querySelector('.lsai-…')` calls tie behavior to styling classes. **130** multi-word literals (messages and class lists) are repeated, some across bridge, core and plugin (`"Writes need the Logseq AI panel…"` ×6, `'"uuid" must be a block uuid'` ×5). 96 raw HTTP status numbers. 1,250 magic numbers (60 inline `max:` limits, 68 `.slice(0, n)`). Existing constants go unused: core exports `MAX_USER_INSTRUCTION_CHARS = 8_000`, yet the panel re-types `8000`; `APPS_CHAT_ID`/`INBOX_CHAT_ID` are declared in both bridge and plugin |
| Flat, mixed-responsibility functions | 105 functions over 50 lines, 186 with cyclomatic complexity > 10 (max **224**, the HTTP `route()`). Building, state, event wiring and side effects are interleaved. Closures carry many `let`s (`#toggleInstructions`: 7 loose `let` variables in a 205-line method that is really a component) |
| Unclear or inconsistent names | `#h`, `#els`, `#strip`, `#view` (actually get-or-create), `#conn`, `#begin`, `#nodeEl`, `#instr`, `next`, `create`, `e`. `toolContext` ×111 next to `ctx` ×35, `deps` next to `dependencies`. Log prefixes `[Logseq AI]` ×17 vs `[logseq-ai]` ×2. Positional booleans (`#showTab(id, false)`) |
| Error and noise idioms | 77 hand-written error-message extractions (`(error as Error).message` ×33, inline `instanceof Error ?` ×44). ~130 silent catches. ~120 nested ternaries. 303 `...(x ? {k: x} : {})` spreads. 36 hand-written plurals |
| Structural (first plan) | God units: `graphWrites()` is a 1,954-line closure, plugin `main()` 856 lines, `ChatView` 2,474 lines. Untyped bridge↔panel events, with 20 wire types duplicated. 3 drifted property-value validators: **the bridge path accepts `javascript://…` as a URL property value**, while the plugin path allows only http(s). CI never runs the bridge's 395 tests or its typecheck |

Strengths to keep: strict TypeScript (both packages typecheck clean), safe DOM (no `innerHTML`), privacy enforced in
code, about 730 behavioral tests, no dead files, no import cycles, consistent quotes, commas and indentation.

## 2. The shared toolkit (build once, use everywhere)

The toolkit is small and home-grown, with no installs. It is built test-first, driven by its first real consumer (the
TabStrip rewrite). Safety rules: text only through `textContent`, never `innerHTML`, `on*` and `style` attributes rejected,
URLs only through the existing safe-URL checks (unit-tested).

```ts
// plugin/src/shared/dom/element.ts
type AttributeValue = string | number | boolean | null | undefined;   // false/null/undefined = omitted
type ElementOptions = { className?: string; text?: string; id?: string; title?: string; hidden?: boolean; tabIndex?: number;
  attributes?: Readonly<Record<string, AttributeValue>>; dataset?: Readonly<Record<string, string>>;
  children?: readonly (Node | null | false | undefined)[] };
createElement(doc, tag, options?)  ·  createSvgElement(doc, tag, attributes)  ·  setAttributes(element, attributes)
classNames(base, { [className]: boolean })            // replaces `${a ? ' lsai-x' : ''}` chains
// buttons.ts: ONE signature replaces 11 helpers
createButton(doc, { className, label?, icon?, iconSize?, title, onClick, signal, disabled?, pressed? })   // icon-only buttons get aria-label
// events.ts / keyboard.ts
listen(target, type, handler, signal)  ·  isActivationKey(event)  ·  rovingTargetIndex(key, currentIndex, count)   // Home/End/arrows, wraps
// component.ts: one lifecycle model
abstract class Component { root; protected signal /* aborted by destroy() */; destroy() }
// status-line.ts, clipboard.ts
setStatus(element, text, tone: 'neutral' | 'good' | 'bad')  ·  copyText(doc, text)
// plugin/src/shared/overlay/: replaces 3 modal shells and 6 dismiss implementations
openModalDialog(doc, { host, title, ariaLabel, className, onClose }) → { body, actions, close }
openAnchoredPopover(doc, { host, anchor, ariaLabel, className, onClose }) → { popover, close }   // sets anchor aria-expanded
```

Runtime-neutral helpers for core, bridge and plugin:
- `core/src/shared/guards.ts`: `isRecord`, `isUuid` (moved from `core/src/graph/graph-query.ts:17`), `normalizeTagName`, `unwrapPageLink`.
- `core/src/shared/errors.ts`: `errorMessage(error, fallback)`.
- `core/src/shared/text-format.ts`: `plural`, `truncate`, reusing `quoteText` from `core/src/tools/graph-write-text.ts:26`.
- `core/src/shared/objects.ts`: `omitUndefined`.

Tool contract shared by bridge and plugin engine:
- `core/src/tools/tool-errors.ts`: message catalog.
- `core/src/tools/input-schema.ts`: schema builders (`blockUuid()`, `limit(max)`, `tagNames()`), replacing repeated JSON-schema fragments.

Bridge:
- `bridge/src/http/respond.ts`: `respondJson`, `HttpError.badRequest()`/`.forbidden()`/`.notFound()`.
- `bridge/src/runtime/child-process.ts`: spawn → abort → SIGTERM → SIGKILL → line streaming → byte cap (6 copies today).

One logger per runtime with a single prefix and levels.

## 3. Constants and literals policy

| Kind | Where it lives | Naming / example |
|---|---|---|
| CSS classes | The feature's `<feature>-constants.ts`. Shared state classes (`lsai-on`, `lsai-bad`, `lsai-hint`) in `plugin/src/shared/dom/state-classes.ts` | `TAB_STRIP_CLASS.active`. A test asserts every constant exists in the stylesheet (closes the 58/17 drift) |
| DOM ids, JS hooks | Id functions in the feature constants file. JS hooks use `data-lsai-*`, never styling classes | `tabElementId(tabId)`, `tabPanelId(tabId)` |
| User-facing text | `<FEATURE>_TEXT` in the feature constants file; functions for parameterized text; shared phrases in `plugin/src/shared/ui-text.ts` | `TAB_STRIP_TEXT.waitingForApproval(title)` |
| Messages to the model (tool errors) | `core/src/tools/tool-errors.ts`, used by bridge **and** plugin engine | `TOOL_ERROR.writesNeedPanel` |
| Limits, sizes, timeouts, fixed ids | Named `UPPER_SNAKE` with a unit suffix. Anything shared by bridge and panel is imported from core (`core/src/contracts/`), never re-typed | Panel `#toggleInstructions` uses core's `MAX_USER_INSTRUCTION_CHARS`/`MAX_SYSTEM_RULES_CHARS` (`core/src/prompts/`) instead of `8000`/`20_000`. `APPS_CHAT_ID`/`INBOX_CHAT_ID` move to core |
| HTTP | `HTTP_STATUS` plus `HttpError` factories; routes declared in a table | `HttpError.forbidden(...)` |
| Event types, tool names | Discriminated unions plus `as const` name objects in `core/src/contracts/` | `BRIDGE_EVENT.turnEnd`, `TOOL_NAME.insertBlocks` |

**Allowed inline:** `typeof` results; literals checked by the compiler against a union type at that spot (`kind: 'write'`);
test data; `-1, 0, 1, 2`. **Enforced** by `no-restricted-syntax` (no `lsai-` literal, and no literal passed as
`text`/`title`/`label`/`textContent`, outside `*-constants.ts`) and `@typescript-eslint/no-magic-numbers` in `src/`.

## 4. How to write a function (rules)

1. **Step-down rule:** a function reads as a short list of named steps at one level of abstraction. Details live one level down.
2. **One job per function:** `create*` (build and return a detached element), `render*` (fill a container), `update*` (patch existing DOM),
   `bind*` (attach listeners), `handle*` (an event handler), a pure computation, or a persistence call. Never several.
3. **Declarative structure:** describe an element with `createElement(doc, tag, {…, children})` and arrays of descriptors mapped to
   elements, not ten `setAttribute` lines.
4. **Named handlers:** bind events in a `bind*` function; handlers are named methods, not 15-line inline lambdas. Every listener
   takes the component's `signal`.
5. **Pure decisions:** class flags, titles, labels, key-to-target maps and validation are pure functions with unit tests. DOM code stays thin.
6. **No hidden side effects:** a render function changes only what it returns (`#strip` linking the chat view as a tabpanel moves to where the view is mounted).
7. **No positional booleans or long parameter lists:** use an options object (`activateTab(id, { focus: 'tab' })`). At most 3 parameters.
8. **Flat logic:** no nested ternaries. Use lookup tables for mappings and guard clauses with early returns.
9. **Explicit state:** a closure with many `let`s becomes a typed state object or a class with named fields.
10. **Size limits:** UI functions aim for about 30 lines (hard limit 50), cyclomatic complexity ≤ 10, nesting ≤ 3, files ≤ 400 lines.
    Prefer `const`, `map` over push-loops, `readonly` inputs, `as const` tables.
11. **Errors:** `errorMessage()` instead of casts. An empty `catch` carries a comment. Best-effort promises go through a named helper.
12. **Comments:** explain *why* and state constraints. Dates, history and "probed on …" notes go to the PLAN.md log.

## 5. Naming conventions

- **Verb prefixes with fixed meaning:** `create`, `render`, `update`, `bind`, `handle` (implementation), `on` (callback prop),
  `get`/`find` (query, may return null), `getOrCreate`, `ensure`, `parse`, `format`, `to`, and `is`/`has`/`can`/`should` for booleans.
- **Full words:** allowlist `id`, `url`, `uuid`, `api`, `db`, `ui`, `json`, `ms`. Denylist enforced by ESLint `id-denylist`: `h`, `el`, `els`,
  `e`, `err`, `ctx`, `deps`, `cb`, `fn`, `opts`, `res`, `req`, `tmp`, `val`, `obj`, `arr`, `idx`, `next`, `strip`.
- **One concept, one name everywhere.** Glossary in CODE-STANDARDS: `toolContext`, `dependencies`, `elements`, `chatView`, `tabStrip`, `chatId`, `turnId`.
- **Types and files:** types use `<Thing>Options` (inputs), `<Thing>Dependencies` (injected ports), `<Thing>State`. Files are kebab-case,
  named after their main export, with a folder only for ≥ 2 files. One log prefix: `[Logseq AI]`.
- **Example renames, all verified in the code:**

| Before | After |
|---|---|
| `#h` / `create` / `element` / `text` | toolkit `createElement` |
| `#strip` | `renderTabStrip` |
| `#strips` | `#tabStripsByGroupId` |
| `next` | `targetTab` |
| `#els` | `#elements` |
| `#view(tab)` | `#getOrCreateChatView(tab)` |
| `#instr` | `#instructionsEditor` |
| `#showTab(id, false)` | `#activateTab(id, { focus: 'tab' })` |
| `#pressTab(e, tab)` | `#beginTabDrag(event, tab)` |

  Ambiguous CSS names get clear constant keys (`lsai-attn` becomes `needsAttention`, `lsai-btn2` becomes `secondaryButton`). Stylesheet
  names change only where visual snapshots prove nothing moved.

## 6. The rewrite program ("rewrite the slop functions")

**The worklist** is the ESLint suppressions file. Every function or file that violates a rule (size, complexity, depth, params, nested
ternary, denylisted name, raw `lsai-`/text literal, magic number) is listed. Each rewrite removes its entries, and the list may only shrink.

**The recipe**, applied to every function:
1. Pin current behavior: existing tests, plus a characterization test or Playwright check if missing.
2. Rename.
3. Move literals into constants.
4. Replace boilerplate with the toolkit.
5. Split into step functions by responsibility.
6. Extract pure decisions and unit-test them.
7. Remove hidden side effects.
8. Run the gates.

Moves and edits go in separate commits.

**Reference rewrite (the pilot): `#strip` becomes `TabStrip`.** Same DOM output and behavior. The snapshot plus the keyboard and drag tests stay green.

```ts
// plugin/src/panel/tab-strip/tab-strip-constants.ts
export const TAB_STRIP_CLASS = { strip: 'lsai-tabs', tab: 'lsai-tab', label: 'lsai-tab-label', closeButton: 'lsai-tab-close',
  newTabButton: 'lsai-tab-new', active: 'lsai-on', focused: 'lsai-focus', busy: 'lsai-busy', needsAttention: 'lsai-attn' } as const;
export const TAB_STRIP_TEXT = { closeTab: 'Close this tab', newTab: 'New chat in a new tab',
  waitingForApproval: (title: string): string => `${title} (waiting for your approval)` } as const;
export const tabElementId = (tabId: string): string => `lsai-tab-${tabId}`;
export const tabPanelId = (tabId: string): string => `lsai-panel-${tabId}`;

// plugin/src/panel/tab-strip/tab-strip.ts (excerpt)
renderTabStrip(group: Group): HTMLElement {
  return createElement(this.#doc, 'div', {
    className: TAB_STRIP_CLASS.strip,
    attributes: { role: 'tablist' },
    children: [...group.tabs.map((tab) => this.#createTab(tab, group)), this.#createNewTabButton(group.id)],
  });
}

#createTab(tab: Tab, group: Group): HTMLElement {
  const presentation = describeTab(tab, group, this.#dependencies.getChatView(tab), this.#focusedTabId); // pure, unit-tested
  const tabElement = createElement(this.#doc, 'div', {
    id: tabElementId(tab.id),
    className: classNames(TAB_STRIP_CLASS.tab, {
      [TAB_STRIP_CLASS.active]: presentation.isActive, [TAB_STRIP_CLASS.focused]: presentation.isFocused,
      [TAB_STRIP_CLASS.busy]: presentation.isBusy, [TAB_STRIP_CLASS.needsAttention]: presentation.needsAttention,
    }),
    tabIndex: presentation.isActive ? 0 : -1,
    dataset: { tab: tab.id },
    attributes: { role: 'tab', 'aria-label': presentation.accessibleTitle, 'aria-selected': presentation.isActive,
      'aria-controls': tabPanelId(tab.id) },
    children: [createElement(this.#doc, 'span', { className: TAB_STRIP_CLASS.label, text: presentation.title }),
      this.#createCloseButton(tab.id)],
  });
  this.#bindTabEvents(tabElement, tab, group, presentation.accessibleTitle);
  return tabElement;
}

#handleTabKeydown(event: KeyboardEvent, tab: Tab, group: Group): void {
  if (event.target !== event.currentTarget) return;
  const targetTab = isActivationKey(event) ? tab : tabForNavigationKey(event.key, group, tab.id); // pure: Home/End/arrows, wraps
  if (!targetTab) return;
  event.preventDefault();
  this.#dependencies.activateTab(targetTab.id, { focus: 'tab' });
}
```

Result: 0 raw strings, 0 `setAttribute` calls, no nested ternary, and listeners released through the strip's lifecycle `signal`
whenever the strip is rebuilt. The tab/panel ARIA link moves to where chat views mount (`linkTabPanel(chatView.root, tab.id)`).
A separate, deliberate follow-up fixes the a11y anti-pattern of a close button nested inside `role="tab"`.

**File order and target shape:**
- **UI:**
  - `Panel` (`TabStrip`, `SplitLayoutView` with sash and drop, `ChatList` sidebar, and `InstructionsEditor` from `#toggleInstructions`, built on `openModalDialog` plus state).
  - `ChatView`:
    - `Composer` (input, attachments, drag/drop/paste); `ModelControls`; `RunActivityView` (`Live` split into state and DOM refs); `TurnInspector`; `ShareFlow`; `QueueView`.
    - A pure `chat-event-reducer` replaces the cc-95 switch.
    - The 26-member `ViewDeps` splits into `ChatServices` and `ChatCallbacks`.
  - Approval cards, Inbox.
  - The three dialogs become `openModalDialog` plus section renderers; the context popover becomes `openAnchoredPopover`.
  - Settings editors (privacy, models, API keys); popup menu; markdown/mermaid (declarative `createSvgElement`).
  - `plugin-entry` `main()` becomes `LocalModelService`, `NativeRagService`, `NativeAiService`, `SettingsController`, `CommandRegistry` and `PanelController`, leaving about 60 lines of wiring.
- **Bridge:**
  - HTTP `route()` becomes a route table (`{method, path, scope, parseBody, handle}`) with one handler module per resource.
  - CLI `main` becomes a command table.
  - `graph-write-tools` becomes `write-gateway.ts` (pure `autoApproveDecision`/`rejectionMessage`), `write-targets.ts`, and one file per tool family.
  - `mergeConfig` becomes declarative field specs.
  - Providers move onto `child-process.ts` and event-mapping tables.
  - `turn-runner`.
- **Core:** `graph-read-tools` gets one module per tool family and schema builders; `sdk-graph-port` is split if it is still over the limits.

## 7. Other best practices to adopt

1. **ESLint + Prettier (approved) + `.editorconfig`.** Add `.vscode/settings.json` with format-on-save and recommended extensions, so every save is consistent.
2. **Pre-commit hook without installs.** A `.githooks/pre-commit` runs format check and lint on staged files. It needs `git config core.hooksPath .githooks` (repo-local; ask the user at that step).
3. **PR template** (`.github/pull_request_template.md`) with the CODE-STANDARDS checklist: boundaries, security paths, tests, snapshots, constants, names.
4. **One UI component model** (`Component`: root + `update(state)` + `destroy()`). Parents talk to children through methods and callbacks, never by
   querying their classes (27 such queries today). Use `data-lsai-*` attributes for JS hooks; CSS classes are for styling only.
5. **Consistent signatures.** Builders take `(doc, options)`. `signal` is always inside options. No positional booleans. Injected ports are named `<Thing>Dependencies`.
6. **Parse at the boundary.** HTTP bodies, SSE events, stored JSON, config and tool arguments are parsed once into typed values. The bridge↔panel events
   become a discriminated union in `core/src/contracts/`, and the 20 duplicated wire types move there.
7. **One source of truth for security rules.** Write rules (property values, tag names, protected properties) live in `core/src/tools/write-rules/`, used by both engines.
8. **Pure-first testing.** Arrange/Act/Assert, behavior-sentence names, fixture builders, no single-letter names. Unit tests for every extracted
   pure function and toolkit helper. Playwright component tests for overlays, keyboard navigation and the tab strip. Snapshots change only on purpose.
9. **Immutability by default.** `prefer-const`, `readonly` inputs, `as const` tables, no parameter mutation (`no-param-reassign`).
10. **Logging and errors.** One logger and prefix per runtime. Typed errors with codes. `errorMessage()`. No silent catches.
11. **CSS hygiene.** Tokens only (134 raw hex values today), a z-index scale (values run ad hoc from 1 to 999), the stylesheet split by component, and the class-constant ↔ CSS contract test.
12. **Commit hygiene.** One concern per commit. Move and edit commits kept separate. The format commit listed in `.git-blame-ignore-revs`. "Area: imperative summary" messages (already in use).

## 8. Enforcement (ESLint flat config + Prettier)

- **Root `package.json`.** Exact pinned dev-only packages: `eslint`, `@eslint/js`, `typescript-eslint`, `prettier`. Also `typescript` 5.9.3 (peer
  dependency) and `@types/node` 26.x (already declared by the bridge; fixes its typecheck). List the versions for the user's OK before `npm install`.
  Nothing reaches the plugin bundle or the staged bridge.
- **Prettier:** `printWidth: 120`, `singleQuote`, `trailingComma: all` (matches today's style, so only line wrapping changes).
- **ESLint rules:**
  - Size and complexity: `max-lines-per-function` 50, `complexity` 10, `max-depth` 3, `max-params` 3, `max-lines` 400.
  - Airbnb-derived, adopted explicitly: `no-nested-ternary`, `no-else-return`, `no-param-reassign`, `prefer-const`, `eqeqeq`, `curly: multi-line`, `prefer-template`, `object-shorthand`.
  - Naming: `id-denylist`, `@typescript-eslint/naming-convention`.
  - Literals and shadowing: `no-restricted-syntax` (literal rules from section 3), `@typescript-eslint/no-magic-numbers`, `no-shadow`, `no-restricted-globals` (`document`/`window` in plugin code).
  - Errors: `no-empty` (a comment is required).
  - Type-aware: `no-floating-promises`, `no-misused-promises`, `switch-exhaustiveness-check`, `consistent-type-imports`, `no-non-null-assertion`, `prefer-nullish-coalescing`.
  - Layering: `no-restricted-imports` (plugin `contracts ← shared ← transport/engine ← settings/workspace ← chat ← panel ← app`; core runtime-neutral).
  - Tests: size rules relaxed only.
- **Ratchet.** `eslint --suppress-all` records today's violations, and `--prune-suppressions` shrinks the file as code is fixed. Check that the pinned version
  supports this; the fallback is a per-file count baseline compared by a tiny script.
- **CI.** A new root job runs lint, format check, typecheck (core, bridge, plugin) and the bridge tests. The plugin job stays.

## 9. Phases

Every commit passes the gates. Every phase ends with one version bump, one TESTING.md section and one PLAN.md row. Feature work in a file pauses while it is being rewritten.

0. **Safety net.** The user commits the current work, after a privacy scan: `git grep -nIE "/Users/|sk-ant-|BEGIN .*PRIVATE KEY" ; git ls-files -o --exclude-standard -z | xargs -0 grep -nIE "/Users/|sk-ant-|BEGIN .*PRIVATE KEY"`.
   Then record a baseline: all tests, both typechecks, Playwright.
1. **Tooling and rules.** Root package, ESLint, Prettier, `.editorconfig`, `core/tsconfig.json`, one format-only commit, the suppressions baseline, the CI job, `.vscode`
   settings, a draft of `docs/CODE-STANDARDS.md` (sections 3–7), and the CLAUDE.md "Working on it" update (commands plus the per-phase rule).
2. **Security first.** Characterization tests for the 3 property validators and the 2 `propertyFor` copies. Then add `core/src/tools/write-rules/`.
   **Behavior change** (full docs, after the user approves the drift report): unify on the strictest rule, so URL property values are http(s) only.
3. **Toolkit plus the TabStrip pilot.** Sections 2 and 6, test-first. Also the core shared helpers, the tool-error catalog, schema builders, `limits.ts`, the logger,
   and replacing the 12 element-factory and 11 button-factory copies.
4. **Typed protocol.** The event union plus `parseBridgeEvent()`, applied at `plugin/src/transport/bridge-client/index.ts:292` (today a cast). The 20 wire types move to core.
   This comes before the ChatView rewrite, so the 36 payload casts disappear rather than being rewritten.
5. **UI rewrite program**, in the file order from section 6, one component per sub-step.
6. **Bridge and core rewrite program**, in the file order from section 6.
7. **CSS.** Tokens, z-index scale, split by component (still one raw-CSS delivery path), and the class-constant contract test.
8. **Finalize `docs/CODE-STANDARDS.md`** with before/after examples taken from the rewritten code.

## 10. Definition of done

| Metric | Now | Target |
|---|---|---|
| Element / button factory copies | 12 / 11 (5 signatures) | 1 / 1 |
| Modal shells / dismiss handlers | 3 / 6 | 1 primitive / 1 module |
| `setAttribute` calls outside the toolkit | 209 | 0 |
| Listeners without a lifecycle `signal` | ~103 | 0 |
| `lsai-` literals outside constants files | 759 | 0 (TS↔CSS drift: 0) |
| Repeated multi-word literals (messages, class lists) | 130 | 0 (catalogs and constants) |
| Error-message extractions / silent catches | 77 / ~130 | 1 helper / 0 uncommented |
| Functions > 50 lines / cc > 10 / max cc | 105 / 186 / 224 | 0 / 0 / ≤ 10 |
| TS files > 400 lines / max line length | 16 / 664 | 0 / 120 |
| Property validators / UUID regex / `isRecord` copies | 3 / 17 / 11 | 1 / 1 / 1 |
| Duplicated wire types / payload casts in chat-view | 20 / 36 | 0 / 0 |
| ESLint suppressions | (Phase 1 baseline) | 0 |
| CI | plugin only | plugin + bridge + core + lint + format |

## Verification (every commit / phase)

- Root: `npm run lint && npm run format:check && npm run typecheck`.
- Plugin: `cd plugin && npm test && npm run build`. For every UI rewrite, `npm run test:ui` (Playwright; snapshots unchanged except deliberately in Phase 7).
- Bridge: `cd bridge && node --test --test-timeout=60000 "test/**/*.test.ts"`, run unsandboxed (the tests bind 127.0.0.1).
- New unit tests for every toolkit helper and extracted pure function. The CSS contract test.
- Manual smoke test in **AI Sandbox** after Phases 2, 4, 5 (each component) and 6 (write tools): chat send, card apply/reject/Abort, auto-apply,
  tabs and splits (keyboard + drag), dialogs (Escape, backdrop, focus return), Plugin beta chat, @ai Inbox. Exact steps in that phase's TESTING.md section.
