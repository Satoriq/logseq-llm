# Code standards

These standards apply to `core/`, `bridge/`, and `plugin/`. They make security-sensitive code
easy to inspect and keep a refactor from becoming a move-only rewrite. ESLint and Prettier check production code. Reviewers check behavior, ownership and boundaries.

## 1. Scope and boundaries

- Preserve public behavior before changing a unit's structure. Add a characterization test when
  its current behavior is not already covered.
- Keep `core/` browser-safe: it must not import Node built-ins or use `process` or `Buffer`.
- Parse external data once at its boundary: HTTP bodies, SSE frames, persisted JSON, configuration,
  and tool arguments become typed values before application code uses them.
- Privacy and approval checks remain in code, not in prompts. A refactor must not move a security
  decision behind an untyped boundary or a caller-supplied callback.
- Do not couple behavior to a styling class. Use a `data-lsai-*` hook for JavaScript and reserve
  CSS classes for presentation.

## 2. Constants and literals

- Put CSS class names, DOM IDs, JS hooks, and user-facing strings in the feature's
  `<feature>-constants.ts`. Use named objects such as `TAB_STRIP_CLASS` and `TAB_STRIP_TEXT`.
- Generate dynamic DOM IDs through named functions such as `tabElementId(tabId)` rather than
  interpolating them at call sites.
- Put shared UI state classes in `plugin/src/shared/dom/state-classes.ts`; put shared user-facing
  phrases in `plugin/src/shared/ui-text.ts`.
- Keep messages returned to models in the shared tool-error catalog so the Bridge and browser
  engine cannot drift.
- Give every fixed limit, timeout, size, and identifier an uppercase descriptive name with a unit
  suffix where applicable: `REQUEST_TIMEOUT_MS`, `MAX_PAGE_RESULTS`, or `MAX_PROMPT_CHARS`.
- Import a shared value instead of retyping it. A value shared by Bridge and panel belongs in
  `core/`, not in two local constant files.
- Inline literals are limited to compiler-checked discriminants, `typeof` results, test data, and
  the small numeric set `-1`, `0`, `1`, and `2`. Other literals need a name.

## 3. Functions and DOM work

- A function has one job: create, render, update, bind, handle an event, make a pure decision, or
  persist data. Do not mix those jobs.
- Apply the step-down rule: a top-level function reads as a short sequence of named steps, with
  details one abstraction level below it.
- Keep production functions at 50 lines or fewer, complexity at 10 or fewer, nesting at 3 or
  fewer, and source files at 400 lines or fewer. Split before adding an exception.
- Prefer guard clauses and lookup tables over nested conditionals and nested ternaries.
- Use the shared DOM toolkit for element creation, attributes, classes, buttons, and listeners.
  Never introduce a feature-local element or button factory.
- Create DOM declaratively with `createElement(doc, tag, options)`. Text goes through
  `textContent`; never use `innerHTML` for application content.
- Bind named handlers in a `bind*` function. Every long-lived listener receives its component's
  `AbortSignal` and is released when that component is destroyed.
- Extract class flags, accessible labels, keyboard targets, validation, and other decisions into
  pure functions with focused unit tests.
- A render function changes only the node it owns or returns. It must not quietly mutate a sibling
  component's ARIA, state, or DOM.
- Prefer immutable inputs, `readonly` collections, `const`, `map`, and `as const`. Do not mutate
  parameters or hide state in a loose group of closure variables.

## 4. Names and signatures

- Use fixed verb meanings: `create`, `render`, `update`, `bind`, and `handle` for implementation;
  `on` for callback properties; `get` and `find` for queries; `getOrCreate` and `ensure` for
  creation; `parse`, `format`, and `to` for conversions; and `is`, `has`, `can`, and `should` for
  booleans.
- Spell names out. The only routine abbreviations are `id`, `url`, `uuid`, `api`, `db`, `ui`, and
  `json`. Do not use ambiguous names such as `h`, `el`, `els`, `e`, `ctx`, `deps`, `opts`, `next`,
  or `strip`.
- Use one name per concept throughout the codebase: `dependencies`, `elements`, `chatView`,
  `tabStrip`, `chatId`, `turnId`, and `toolContext`.
- Types follow `<Thing>Options`, `<Thing>Dependencies`, and `<Thing>State`. Source files use
  kebab-case and are named for their main export.
- Builders take `(doc, options)`. Place `signal` inside the options object. Avoid positional
  booleans and use an options object when a call would otherwise need more than three parameters.
- Use the single runtime log prefix `[Logseq AI]` and typed errors with stable codes. Extract error
  text through `errorMessage()`; an intentionally empty catch needs a comment explaining why.

## 5. Components, contracts, and security

- UI components expose a root, `update(state)`, and `destroy()`. Parents communicate through
  methods and callbacks, never by querying a child's styling classes.
- Treat events crossing the Bridge-panel boundary as discriminated unions. Parse them at receipt;
  do not cast untrusted payloads at use sites.
- Build tool schemas from shared constructors and keep write rules in `core/` so both engines use
  the same policy.
- Re-check privacy, graph identity, and approval state immediately before a read or write takes
  effect. A stale preview must fail closed.
- Use the runtime's logger and typed error path. Do not silently suppress failures or log note
  content, tokens, or other private data.

## 6. Refactoring workflow

For each rewritten unit:

1. Pin the current behavior with existing coverage or a characterization test.
2. Rename ambiguous concepts and move literals to constants.
3. Replace repeated DOM and event boilerplate with the shared toolkit.
4. Split responsibilities into named functions and extract pure decisions.
5. Remove hidden side effects and test the extracted logic.
6. Run the applicable typechecks, unit tests, build, visual tests, and security-boundary tests.

Keep move-only changes separate from behavior edits. Do not alter visual snapshots incidentally;
snapshot changes require a stated visual reason and review of the image diff.

## 7. Review checklist

- Are source ownership and import layers still intact?
- Did a security path retain its fail-closed behavior and tests?
- Are new strings, classes, IDs, and limits named in the correct shared or feature catalog?
- Does every listener have a lifecycle signal, and does every component release it?
- Are pure decisions covered by unit tests and interactive behavior covered by an appropriate UI
  or Playwright test?
- Are errors typed, logged safely, and never silently swallowed?
- Does the change leave formatting, typechecks, tests, and the relevant build gate green?

## 8. Worked examples

### Updating a status message

In `plugin/src/panel/panel-shell/editor-status.ts`, the original implementation repeated the tone mapping
used by other status lines.

```ts
// Before
this.root.textContent = text;
this.root.className = INSTRUCTIONS_STATUS_CLASS[tone];

// After
updateElement(this.root, { text, className: statusLineClassName(tone) });
```

The editor still owns the existing span. Clearing it updates only the text so the current tone survives.

### Defining tool inputs

In `core/src/tools/editor-tools.ts`, opening a block needs one required UUID. Derive the list of
required keys from the properties when every input is mandatory.

```ts
// Before
const inputSchema = {
  type: 'object',
  properties: { uuid: blockUuid('Block uuid from a read result') },
  required: ['uuid'],
  additionalProperties: false,
};

// After
const inputSchema = requiredInput({ uuid: blockUuid('Block uuid from a read result') });
```

For optional fields, use `objectInput(properties, ['title'])` to identify the required subset. Omit the second argument when all fields are optional. Schema construction and runtime validation
are separate steps.

### Passing chat dependencies

The panel previously merged shared and tab-specific dependencies into one flat object. The constructor now
separates engine access and callbacks so a component can declare just the services and events it needs.

```ts
// Before
const view = new ChatView(tab, title, { ...this.#sharedDependencies(), ...this.#tabDependencies(tab) });

// After
const view = new ChatView(tab, title, { services: this.#chatServices(tab), callbacks: this.#chatCallbacks(tab) });
```

Keep decisions such as whether a hidden tab needs attention in `view-decisions.ts`.
ChatView applies the decision and owns the stream and DOM lifecycle.

### Styling a menu

The popup in `plugin/src/styles/menus.css` shares its stacking level with context pickers and tab previews.

```css
/* Before */
#lsai-panel .lsai-pop {
  z-index: 40;
  border-radius: 12px;
}

/* After */
#lsai-panel .lsai-pop {
  z-index: var(--lsai-z-popover);
  border-radius: var(--lsai-radius-12);
}
```

Add shared values to `tokens.css` and include each new component file once in `panel-theme.ts`.
Keep overrides after their base rules. Run `node --test plugin/test/css-contract.test.ts` to check the
assembled styles and both directions of the class-name contract. For computed class names, exercise
the generator in the test with the supported variants. Review any new unstyled names individually.
