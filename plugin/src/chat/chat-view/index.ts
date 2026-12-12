import type { ConnState } from '../../transport/bridge-client/index';
import { ChangeCards } from '../approval-cards/index';
import type { PendingApproval } from '../approval-cards/index';
import { openBridgeControlDialog } from '../bridge-control-dialog';
import { openChatConfig } from '../chat-options-dialog';
import { openContextPopover } from '../context-popover';
import type { ConversationContext } from '../context-popover';
import { openEngineControlDialog } from '../engine-control-dialog';
import { AttachmentError, attachmentImageBytes, MAX_IMAGE_TOTAL_BYTES, readAttachment } from '../attachment-input';
import { formatElapsedTime, formatTimeoutDuration, optionsForProvider, safeImageSrc, showsAsChange, stepWords } from '../chat-view-utils';
import { icon } from '../../shared/icon-library/index';
import { contextFraction, contextRing, paintContextRing } from '../../shared/context-ring/index';
import type { ContextUse } from '../../shared/context-ring/index';
import type { IconName } from '../../shared/icon-library/index';
import { effortRows, EFFORT_LABEL, modelRows, openMenu, picker } from '../../shared/popup-menu/index';
import { shortLabel } from '../../settings/plugin-settings-schema/index';
import type { MenuRow, ModelChoice, Picker } from '../../shared/popup-menu/index';
import type { Tab } from '../../workspace/tab-layout/index';
import { renderMarkdown } from '../../shared/markdown-renderer/index';
import type { Usage } from '../../shared/usage-summary/index';
import type { ActivityDetail, ApiTimeoutWarning, AutoApprove, BridgeEvent, ChatAttachment, ChatOptions, ChatState, ContextItem, ContextPreferences, Effort, Job, ModelInfo, ProviderInfo, QueuedTurn, RagSource, ShareState, StoredMessage, TraceCounts, TraceTokenUsage, TurnTrace, TurnTraceStep } from '../../contracts/plugin-contracts';
import { answerPanelRequest } from '../panel-requests/index';
import type { Live, ViewDeps } from './types';

export type { ViewDeps } from './types';

export { stepWords } from '../chat-view-utils';

/**
 * One chat, in one tab: its own model pickers, messages, composer and event stream, so several
 * can run side by side. Built with createElement/textContent only (see shared/markdown-renderer.ts for the rules).
 * A hidden tab follows nothing unless a reply is running, so open tabs don't hold connections.
 */

const USAGE_PAGE = 'https://claude.ai/settings/usage';
/** A completed reply is stored immediately. This catches a dropped Electron event stream. */
const LIVE_RECOVERY_MS = 1_500;
/** How much of one thinking pass stays on screen. */
const THINKING_KEEP = 4_000;
/** Editor events are commands for the live panel, never durable activity to replay later. */
const EDITOR_EVENT_FRESH_MS = 30_000;
const DEFAULT_CONTEXT: ContextPreferences = { leftMetadata: true, leftText: false, rightMetadata: true, rightText: false, rightCollapsed: false };
const TRACE_IDENTIFIER = /^[a-z0-9_./:-]{1,120}$/iu;
const TRACE_STEP_KINDS = new Set<TurnTraceStep['kind']>(['retrieval', 'model', 'tool', 'approval']);
const TRACE_STEP_STATUSES = new Set<TurnTraceStep['status']>(['running', 'ok', 'error', 'cancelled', 'rejected', 'skipped']);

function traceRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function traceIdentifier(value: unknown): string | null {
  return typeof value === 'string' && TRACE_IDENTIFIER.test(value) ? value : null;
}

function traceNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

function traceCounts(value: unknown): TraceCounts | undefined {
  const record = traceRecord(value);
  if (!record) return undefined;
  const result: TraceCounts = {};
  for (const key of ['candidates', 'sources', 'chunks', 'dimensions', 'contextTokens', 'contextWindowTokens', 'hidden'] as const) {
    const count = traceNumber(record[key]);
    if (count !== undefined) result[key] = count;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function traceUsage(value: unknown): TraceTokenUsage | undefined {
  const record = traceRecord(value);
  if (!record) return undefined;
  const result: TraceTokenUsage = {};
  for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'] as const) {
    const count = traceNumber(record[key]);
    if (count !== undefined) result[key] = count;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/** Validate a bridge event before rendering it; a trace must never become a second transcript. */
function readTurnTrace(value: unknown, expectedTurnId: string | undefined): TurnTrace | null {
  const record = traceRecord(value);
  if (!record || record.version !== 1) return null;
  const chatId = traceIdentifier(record.chatId);
  const turnId = traceIdentifier(record.turnId);
  const provider = traceIdentifier(record.provider);
  const model = traceIdentifier(record.model);
  const effort = traceIdentifier(record.effort);
  const startedAt = traceNumber(record.startedAt);
  if (!chatId || !turnId || !provider || !model || !effort || startedAt === undefined || (expectedTurnId !== undefined && turnId !== expectedTurnId)) return null;
  if (record.locality !== 'local' && record.locality !== 'cloud') return null;
  const rawSteps = Array.isArray(record.steps) ? record.steps : null;
  if (!rawSteps || rawSteps.length > 160) return null;
  const steps: TurnTraceStep[] = [];
  for (const rawStep of rawSteps) {
    const step = traceRecord(rawStep);
    if (!step) return null;
    const id = traceIdentifier(step.id);
    const operation = traceIdentifier(step.operation);
    const kind = step.kind;
    const status = step.status;
    const stepStartedAt = traceNumber(step.startedAt);
    if (!id || !operation || !TRACE_STEP_KINDS.has(kind as TurnTraceStep['kind']) || !TRACE_STEP_STATUSES.has(status as TurnTraceStep['status']) || stepStartedAt === undefined) return null;
    const parsed: TurnTraceStep = { id, kind: kind as TurnTraceStep['kind'], operation, status: status as TurnTraceStep['status'], startedAt: stepStartedAt };
    const endedAt = traceNumber(step.endedAt);
    const durationMs = traceNumber(step.durationMs);
    const ttftMs = traceNumber(step.ttftMs);
    const stepProvider = traceIdentifier(step.provider);
    const stepModel = traceIdentifier(step.model);
    const error = traceIdentifier(step.error);
    if (endedAt !== undefined) parsed.endedAt = endedAt;
    if (durationMs !== undefined) parsed.durationMs = durationMs;
    if (ttftMs !== undefined) parsed.ttftMs = ttftMs;
    if (stepProvider) parsed.provider = stepProvider;
    if (stepModel) parsed.model = stepModel;
    const usage = traceUsage(step.usage);
    const counts = traceCounts(step.counts);
    if (usage) parsed.usage = usage;
    if (counts) parsed.counts = counts;
    if (error) parsed.error = error;
    steps.push(parsed);
  }
  const endedAt = traceNumber(record.endedAt);
  const durationMs = traceNumber(record.durationMs);
  const outcome = traceIdentifier(record.outcome);
  return {
    version: 1,
    chatId,
    turnId,
    provider,
    model,
    locality: record.locality,
    effort,
    startedAt,
    ...(endedAt === undefined ? {} : { endedAt }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(outcome ? { outcome } : {}),
    steps,
  };
}

function traceDuration(milliseconds: number | undefined): string {
  if (milliseconds === undefined) return 'running';
  return milliseconds < 1_000 ? `${milliseconds} ms` : formatElapsedTime(milliseconds);
}

function traceNumberLabel(value: number): string {
  return value.toLocaleString();
}

/** A header needs a useful context size without becoming a second dense inspector. */
function compactTokenLabel(value: number): string {
  if (value < 1_000) return String(value);
  const thousands = value / 1_000;
  return `${thousands >= 10 ? Math.round(thousands) : thousands.toFixed(1).replace(/\.0$/u, '')}k`;
}

/** Fixed bridge tool names get a quiet, recognisable symbol; note/model text never chooses SVG. */
function stepIconName(name: string, verb: string): IconName {
  const action = `${name} ${verb}`.toLowerCase();
  if (/backlink|link|reference/u.test(action)) return 'link';
  if (/search|find|query|lookup|retrieve/u.test(action)) return 'search';
  if (/read|get|open|page|block/u.test(action)) return 'page';
  if (/list|tree/u.test(action)) return 'list';
  if (/save|export/u.test(action)) return 'save';
  if (/write|edit|update|create|insert/u.test(action)) return 'pencil';
  if (/web|browse/u.test(action)) return 'globe';
  return 'bolt';
}

function traceOperationLabel(step: TurnTraceStep): string {
  const fixed: Record<string, string> = {
    retrieve_notes: 'Retrieve notes',
    query_embedding: 'Embed question',
    vector_search: 'Search note meanings',
    semantic_filter: 'Apply semantic cutoff',
    keyword_search: 'Search exact words',
    graph_expansion: 'Expand related graph notes',
    render_context: 'Build note context',
    render_candidates: 'Prepare reranker candidates',
    render_selected: 'Render selected notes',
    rag_rerank: 'Rerank note candidates',
    chat: 'Model response',
  };
  const known = fixed[step.operation];
  if (known) return known;
  const operation = step.operation.replace(/[_-]+/gu, ' ');
  return step.kind === 'tool' ? `Tool · ${operation}` : step.kind === 'approval' ? `Approval · ${operation}` : operation;
}

function traceUsageLabel(usage: TraceTokenUsage | undefined): string | null {
  if (!usage) return null;
  const parts: string[] = [];
  if (usage.inputTokens !== undefined) parts.push(`${traceNumberLabel(usage.inputTokens)} in`);
  if (usage.outputTokens !== undefined) parts.push(`${traceNumberLabel(usage.outputTokens)} out`);
  if (usage.cacheReadTokens !== undefined) parts.push(`${traceNumberLabel(usage.cacheReadTokens)} cache read`);
  if (usage.cacheWriteTokens !== undefined) parts.push(`${traceNumberLabel(usage.cacheWriteTokens)} cache write`);
  if (usage.reasoningTokens !== undefined) parts.push(`${traceNumberLabel(usage.reasoningTokens)} reasoning`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

function traceCountsLabel(counts: TraceCounts | undefined): string | null {
  if (!counts) return null;
  const parts: string[] = [];
  if (counts.candidates !== undefined) parts.push(`${traceNumberLabel(counts.candidates)} candidates`);
  if (counts.sources !== undefined) parts.push(`${traceNumberLabel(counts.sources)} sources`);
  if (counts.chunks !== undefined) parts.push(`${traceNumberLabel(counts.chunks)} chunks`);
  if (counts.dimensions !== undefined) parts.push(`${traceNumberLabel(counts.dimensions)} dimensions`);
  if (counts.hidden !== undefined && counts.hidden > 0) parts.push(`${traceNumberLabel(counts.hidden)} hidden`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

export class ChatView {
  readonly root: HTMLElement;
  readonly tab: Tab;
  #dependencies: ViewDeps;
  #doc: Document;
  #els!: {
    model: Picker;
    effort: Picker;
    engine: HTMLButtonElement;
    permission: Picker;
    log: HTMLElement;
    rail: HTMLElement;
    review: HTMLElement;
    reviewDock: HTMLElement;
    jump: HTMLButtonElement;
    bridge: HTMLButtonElement;
    local: HTMLElement;
    draft: HTMLElement;
    banner: HTMLElement;
    share: HTMLElement;
    queue: HTMLElement;
    chips: HTMLElement;
    attachments: HTMLElement;
    attachmentNotice: HTMLElement;
    page: HTMLElement;
    web: HTMLButtonElement;
    fast: HTMLButtonElement;
    input: HTMLTextAreaElement;
    send: HTMLButtonElement;
    stop: HTMLButtonElement;
  };
  #choice: ModelChoice | null = null;
  #effort: Effort = 'auto';
  /** The provider last picked, to tell when a pick changed it. */
  #providerShown = '';
  #title: string;
  #epoch: string | null = null;
  /** The last event drawn here, to tell if a chat changed while it was out of view. */
  #seq = -1;
  /** Only the latest load counts: an older one may answer after it. */
  #loading = 0;
  #unsub: (() => void) | null = null;
  #live: Live | null = null;
  /** Prevent history replay from repeatedly scrolling or lighting up an already-finished review. */
  #replayingActivity = false;
  #busy = false;
  #visible = false;
  #attention = false;
  #scrollTop: number | null = null;
  #page: { uuid: string; title: string; kind: 'page' | 'block' } | null = null;
  #pinned = new Map<string, string>();
  #changes: ChangeCards;
  #destroyed = false;
  /** The @ai draft this chat holds, if it's still waiting. */
  #draftId: string | null = null;
  /** What Fast mode costs, said once: turning it on again moves this, not adds to it. */
  #fastNote: HTMLElement | null = null;
  /** The share question is open: nothing can be sent until it's answered. */
  #asking = false;
  /** A share check that had to wait for the reply to end. */
  #shareLater = false;
  #shareCheck = 0;
  /** Accepted requests that have not started yet. The bridge remains the source of truth. */
  #queue: QueuedTurn[] = [];
  /** Pending decisions are mirrored in the rail/dock; the actual actions stay on their source card. */
  #reviews: readonly PendingApproval[] = [];
  /** Server-enforced default shown when this chat has no override of its own. */
  #globalAuto: AutoApprove = { writes: false, edits: false, deletes: false };
  /** Stop was sent; wait for the bridge's turn.end rather than making the button look idle early. */
  #cancelling = false;
  /** The last bridge state, also used to describe the selected local model's availability. */
  #connection: ConnState = { state: 'connecting', mode: 'direct' };
  #liveRecovery: ReturnType<typeof setInterval> | undefined;
  #recoveringLive = false;
  /** Files staged in this composer. They are sent only when Send is pressed. */
  #attachments: ChatAttachment[] = [];
  /** FileReader work in progress: don't allow a half-read send. */
  #attaching = 0;
  #dragDepth = 0;
  /** Context popover is outside the chips that are rebuilt on navigation. */
  #closeContext: (() => void) | null = null;
  /** At most one compact context receipt can be open in this chat view. */
  #closeRunContext: (() => void) | null = null;

  constructor(tab: Tab, title: string, dependencies: ViewDeps) {
    this.tab = tab;
    this.#title = title;
    this.#dependencies = dependencies;
    this.#doc = dependencies.doc;
    this.root = this.#h('div', 'lsai-view');
    this.root.hidden = true;
    this.#changes = new ChangeCards({
      doc: dependencies.doc,
      bridge: () => this.#dependencies.bridge,
      onChange: () => {
        if (!this.#replayingActivity) this.#scroll(true);
      },
      onPendingChange: (cards) => {
        this.#reviews = cards;
        this.#renderReviewTray();
        this.#paintLiveState();
      },
    });
    this.#build();
  }

  get title(): string {
    return this.#title;
  }

  get selectedProvider(): string {
    return this.#providerId();
  }

  get busy(): boolean {
    return this.#busy;
  }

  /** A card is waiting in a tab you aren't looking at. */
  get attention(): boolean {
    return this.#attention;
  }

  /** Nothing here yet, so opening a chat can use this tab. */
  get unused(): boolean {
    return this.tab.chatId === null && !this.#busy && this.#els.input.value.trim() === '' && this.#attachments.length === 0;
  }

  // ---------- DOM helpers ----------

  #h<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const element = this.#doc.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  #button(className: string, text: string, title: string, onClick: () => void): HTMLButtonElement {
    const button = this.#h('button', className, text);
    button.type = 'button';
    button.title = title;
    button.addEventListener('click', (event) => {
      event.preventDefault();
      onClick();
    });
    return button;
  }

  #iconButton(className: string, name: IconName, title: string, onClick: () => void): HTMLButtonElement {
    const button = this.#button(className, '', title, onClick);
    button.setAttribute('aria-label', title);
    button.appendChild(icon(this.#doc, name));
    return button;
  }

  #build(): void {
    const pluginEngine = this.#dependencies.engine === 'plugin';
    const model = picker(this.#doc, 'lsai-pill lsai-model', 'Model', () => modelRows(this.#dependencies.providers(), this.#choice, (choice) => this.#setModel(choice), () => this.#dependencies.editor.openPluginSettings()));
    const effort = picker(this.#doc, 'lsai-pill lsai-effort', 'Effort', () => effortRows(this.#modelInfo(), this.#effort, (effort) => this.#setEffort(effort)), 'Effort: ');
    const engine = this.#button('lsai-pill lsai-engine', 'Engine: Browser local', 'Engine status and restart controls', () => this.#openEngineControls());
    engine.appendChild(icon(this.#doc, 'chevron', 14));
    const permission = picker(this.#doc, 'lsai-pill lsai-permission', 'How changes in this chat are reviewed', () => this.#permissionRows());

    const workspace = this.#h('div', 'lsai-workspace');
    const log = this.#h('div', 'lsai-log');
    // Streaming every token through a live region is disorienting. Runs announce their short
    // status instead, while the log stays normally readable and navigable.
    log.setAttribute('role', 'log');
    log.setAttribute('aria-live', 'off');
    log.setAttribute('aria-label', 'Conversation');
    const rail = this.#h('aside', 'lsai-run-rail');
    rail.setAttribute('aria-label', 'Task details');
    rail.appendChild(this.#h('div', 'lsai-run-rail-title', 'Task details'));
    const review = this.#h('div', 'lsai-review-tray');
    review.hidden = true;
    rail.appendChild(review);
    const jump = this.#button('lsai-jump', 'Jump to latest', 'Scroll to the newest activity', () => this.#scroll(true));
    jump.hidden = true;
    log.addEventListener('scroll', () => this.#paintJump());
    workspace.append(log, rail, jump);

    const foot = this.#h('div', 'lsai-foot');
    const draft = this.#h('div', 'lsai-draft');
    draft.hidden = true;
    const banner = this.#h('div', 'lsai-banner');
    banner.hidden = true;
    const share = this.#h('div', 'lsai-share');
    share.hidden = true;
    const queue = this.#h('div', 'lsai-queue');
    queue.hidden = true;
    const reviewDock = this.#h('div', 'lsai-review-dock');
    reviewDock.hidden = true;
    const composer = this.#h('div', 'lsai-composer');
    const chips = this.#h('div', 'lsai-chips');
    const attachments = this.#h('div', 'lsai-attachments');
    attachments.hidden = true;
    const attachmentNotice = this.#h('div', 'lsai-attachment-notice');
    attachmentNotice.hidden = true;
    attachmentNotice.setAttribute('role', 'status');
    attachmentNotice.setAttribute('aria-live', 'polite');
    const input = this.#h('textarea', 'lsai-input');
    input.rows = 2;
    input.placeholder = pluginEngine ? 'Message local Plugin engine…' : 'Message Logseq AI…';
    input.title = pluginEngine ? 'Plugin engine beta accepts text messages only.' : 'Drop .txt/.md files or images here. Paste a copied image with Ctrl+V or ⌘V.';
    input.addEventListener('input', () => this.#updateSend());
    if (!pluginEngine) input.addEventListener('paste', (event) => this.#paste(event));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void this.send();
      } else if (event.key === 'Escape') {
        input.blur();
      }
    });
    const actions = this.#h('div', 'lsai-actions');
    const plus = this.#iconButton('lsai-round lsai-plus', 'plus', 'Save this chat to a page', () => openMenu(plus, this.#plusRows()));
    const web = this.#iconButton('lsai-round lsai-web', 'globe', 'Web search', () => this.#setWeb(!this.#webOn()));
    web.setAttribute('aria-pressed', 'false');
    const gap = this.#h('span', 'lsai-gap');
    const fast = this.#iconButton('lsai-round lsai-fast', 'bolt', 'Fast mode: up to 2.5× faster, paid from your usage credits at higher rates, not from your plan', () => this.#setFast(this.#options().fast !== true));
    fast.setAttribute('aria-pressed', 'false');
    const send = this.#iconButton('lsai-send', 'up', 'Send (Enter). Shift+Enter makes a new line.', () => void this.send());
    const stop = this.#iconButton('lsai-stop', 'stop', 'Stop the reply', () => void this.#stop());
    stop.hidden = true;
    if (pluginEngine) {
      // This route has no write/save, web, fast-mode, or per-chat Bridge settings surface.
      plus.hidden = true;
      web.hidden = true;
      fast.hidden = true;
      permission.root.hidden = true;
    }
    actions.append(plus, web, gap, fast, stop, send);
    const under = this.#h('div', 'lsai-under');
    const bridge = this.#button('lsai-bridge-status', '', pluginEngine ? 'Plugin engine beta status' : 'Bridge status and controls', () => this.#openBridgeControls());
    bridge.setAttribute('aria-live', 'polite');
    const local = this.#h('div', 'lsai-local-status');
    local.setAttribute('role', 'status');
    local.setAttribute('aria-live', 'polite');
    local.hidden = true;
    const page = this.#h('div', 'lsai-under-page');
    const settings = this.#iconButton('lsai-icon lsai-open-settings', 'settings', 'Settings', () =>
      openMenu(settings, [
        { kind: 'item', label: 'Plugin settings', value: 'plugin', name: 'settings', title: 'Models, changes, @ai, privacy and the keyboard', pick: () => this.#dependencies.editor.openPluginSettings() },
        { kind: 'item', label: 'Built-in rules', value: 'rules', name: 'pencil', title: 'What the AI is told first in every chat', pick: () => this.#dependencies.openRules() },
      ]),
    );
    if (pluginEngine) settings.hidden = true;
    under.append(engine, page, this.#h('span', 'lsai-gap'), permission.root, model.root, effort.root, settings);
    // The prompt, its actions, and the context/model choices are one composed control. Keeping
    // the metadata inside the same surface makes the next action obvious instead of leaving a
    // detached technical footer underneath the input.
    if (pluginEngine) {
      // Keep a dropped file from navigating the iframe, but never stage it for a native turn.
      composer.addEventListener('dragover', (event) => event.preventDefault());
      composer.addEventListener('drop', (event) => {
        event.preventDefault();
        this.#setAttachmentNotice('Plugin engine beta accepts text messages only.');
      });
    } else {
      composer.addEventListener('dragenter', (event) => this.#dragEnter(event, composer));
      composer.addEventListener('dragover', (event) => this.#dragOver(event, composer));
      composer.addEventListener('dragleave', (event) => this.#dragLeave(event, composer));
      composer.addEventListener('drop', (event) => this.#drop(event, composer));
    }
    composer.append(chips, attachments, input, attachmentNotice, actions, under);
    foot.append(draft, share, banner, queue, reviewDock, composer);

    this.root.addEventListener('pointerdown', () => this.#dependencies.onFocus());
    this.root.addEventListener('focusin', () => this.#dependencies.onFocus());
    this.root.append(workspace, foot);
    this.#els = { model, effort, engine, permission, log, rail, review, reviewDock, jump, bridge, local, draft, banner, share, queue, chips, attachments, attachmentNotice, page, web, fast, input, send, stop };
    this.#renderChips();
    this.#renderAttachments();
    this.#renderReviewTray();
    this.setActivityDetail(this.#dependencies.prefs.get().activityDetail);
    this.#updatePermission();
    this.setConnection({ state: 'connecting', mode: this.#dependencies.bridge?.mode ?? 'direct' });
    void this.#loadGlobalAuto();
    this.#updateSend();
  }

  // ---------- the + menu and this chat's settings ----------

  #plusRows(): MenuRow[] {
    if (this.#dependencies.engine === 'plugin') return [];
    return [{ kind: 'item', label: 'Save chat to a page', name: 'save', title: 'Puts this chat in your notes, one block per message. A card asks first.', disabled: !this.tab.chatId || this.#busy, pick: () => void this.#save() }];
  }

  /** What this chat has set, or the defaults until it has. */
  #options(): ChatOptions {
    return this.tab.options ?? this.#dependencies.prefs.get().options ?? {};
  }

  /** Search is opt-out: legacy chats without a saved choice now inherit the new default. */
  #webOn(): boolean {
    return this.#options().web !== false;
  }

  #effectiveAuto(): AutoApprove {
    return this.#options().auto ?? this.#globalAuto;
  }

  #reviewMode(auto: AutoApprove = this.#effectiveAuto()): { label: string; value: string } {
    if (!auto.writes && !auto.edits && !auto.deletes) return { label: 'Review changes', value: 'review' };
    if (auto.writes && !auto.edits && !auto.deletes) return { label: 'New blocks auto', value: 'additions' };
    if (auto.writes && auto.edits && auto.deletes) return { label: 'Auto-approve all changes', value: 'custom' };
    return { label: 'Custom auto-approval', value: 'custom' };
  }

  #updatePermission(): void {
    const mode = this.#reviewMode();
    const inherited = this.#options().auto === undefined;
    this.#els.permission.set(inherited && mode.value !== 'review' ? `Global: ${mode.label}` : mode.label, mode.value);
  }

  async #loadGlobalAuto(): Promise<void> {
    const auto = (await this.#dependencies.bridge?.settings().catch(() => null))?.autoApprove;
    if (auto) this.#globalAuto = auto;
    this.#updatePermission();
  }

  /** The fast composer choices never grant edit/delete automation; advanced choices remain in Chat settings. */
  #permissionRows(): MenuRow[] {
    const mode = this.#reviewMode();
    return [
      { kind: 'group', label: 'Change approval for this chat' },
      {
        kind: 'item',
        label: 'Review every change',
        value: 'review',
        on: mode.value === 'review',
        title: 'Keep every proposed write, edit and delete on a review card',
        pick: () => this.#setAuto({ writes: false, edits: false, deletes: false }),
      },
      {
        kind: 'item',
        label: 'Auto-approve new blocks',
        value: 'additions',
        on: mode.value === 'additions',
        title: 'New blocks, tasks and pages can skip review. Edits, moves and deletes always require review.',
        pick: () => this.#setAuto({ writes: true, edits: false, deletes: false }),
      },
      { kind: 'group', label: 'More control' },
      { kind: 'item', label: 'Chat settings…', value: 'settings', name: 'settings', title: 'Approval rules, instructions, backup model and compacting for this chat', pick: () => void this.#openConfig() },
    ];
  }

  #setAuto(auto: AutoApprove): void {
    this.tab.options = { ...this.#options(), auto };
    this.#updatePermission();
    this.#dependencies.onChange();
  }

  #setWeb(on: boolean): void {
    if (!this.#canSearch()) return;
    this.tab.options = { ...this.#options(), web: on };
    this.#updateWeb();
    this.#dependencies.onChange();
  }

  /** It spends real money, so turning it on says so. It's never a default. */
  #setFast(on: boolean): void {
    this.tab.options = { ...this.#options(), fast: on };
    this.#updateWeb();
    this.#dependencies.onChange();
    this.#fastNote?.remove();
    this.#fastNote = null;
    if (!on) return;
    const text = this.#dependencies.credits()
      ? 'Fast mode is on for this chat. It\'s paid from your usage credits at higher rates, even with plan usage left, and the next message pays that rate for the whole chat so far.'
      : "Fast mode is on, but you have no usage credits, so replies stay at normal speed.";
    this.#fastNote = this.#h('div', 'lsai-notice', text);
    this.#els.log.appendChild(this.#fastNote);
    this.#scroll(true);
  }

  async #openConfig(): Promise<void> {
    const host = this.root.closest<HTMLElement>('#lsai-panel');
    if (!host || !this.#choice) return;
    // Where the chat's own boxes start from: what it follows now.
    const global = (await this.#dependencies.bridge?.settings().catch(() => null))?.autoApprove;
    const none: AutoApprove = { writes: false, edits: false, deletes: false };
    this.#globalAuto = global ?? none;
    const apply = (chatOptions: ChatOptions): void => {
      this.tab.options = chatOptions;
      this.#updatePermission();
      this.#dependencies.onChange();
    };
    openChatConfig({
      doc: this.#doc,
      host,
      claude: this.#providerId() === 'claude',
      models: this.#dependencies.providers().find((provider) => provider.id === this.#providerId())?.models ?? [],
      model: this.#modelId(),
      value: this.#options(),
      globalAuto: global ?? none,
      apply,
      makeDefault: (chatOptions) => {
        apply(chatOptions);
        // Web search and fast mode aren't in that window, and this chat's own boxes are its own.
        const { web: _thisChat, fast: _neverDefault, auto: _chatOnly, ...rest } = chatOptions;
        const { web } = this.#dependencies.prefs.get().options ?? {};
        this.#dependencies.prefs.set({ options: { ...rest, ...(web !== undefined ? { web } : {}) } });
      },
    });
  }

  async #save(): Promise<void> {
    const bridge = this.#dependencies.bridge;
    const chatId = this.tab.chatId;
    if (!bridge || !chatId) return;
    try {
      const { messages } = await bridge.saveChat(chatId);
      if (messages === 0) this.#els.log.appendChild(this.#h('div', 'lsai-notice', 'Nothing new to save.'));
    } catch (error) {
      this.#els.log.appendChild(this.#h('div', 'lsai-error', `Could not save: ${(error as Error).message}`));
    }
    this.#scroll(true);
  }

  /** Remembered per tab, and as the starting point for new tabs. */
  #picked(): void {
    this.tab.provider = this.#providerId();
    this.tab.model = this.#modelId();
    this.tab.effort = this.#effort;
    this.#dependencies.onChange();
  }

  // ---------- lifecycle ----------

  /** Draws the chat. What's there stays until the new state has arrived, so it never flashes empty. */
  async load(ready?: ChatState): Promise<void> {
    this.#release();
    const run = ++this.#loading;
    const chatId = this.tab.chatId;
    const bridge = this.#dependencies.bridge;
    if (!chatId || !bridge) {
      this.#renderEmpty();
      this.#changes.clear();
      this.#queue = [];
      this.#renderQueue();
      this.#setBusy(false);
      return;
    }
    let state = ready;
    if (!state) {
      try {
        state = await bridge.chat(chatId);
      } catch (error) {
        this.#dependencies.onError(error);
        return;
      }
    }
    if (this.#destroyed || run !== this.#loading || this.tab.chatId !== chatId) return;
    this.#els.log.replaceChildren();
    this.#changes.clear();
    this.#setBusy(false);
    this.#title = state.chat.title;
    // A chat opened from the list continues on the model it last used.
    if (!this.tab.provider && state.chat.provider) {
      this.tab.provider = state.chat.provider;
      if (state.chat.model) this.tab.model = state.chat.model;
      if (state.chat.effort) this.tab.effort = state.chat.effort;
      if (state.chat.options) this.tab.options = state.chat.options;
      this.fillProviders();
    }
    this.#epoch = state.epoch;
    this.#seq = state.lastSeq;
    this.#queue = state.queue ?? [];
    this.#renderQueue();
    this.#els.log.replaceChildren();
    this.#renderHistory(chatId, state);
    if (this.#els.log.childElementCount === 0 && !state.busy) this.#renderEmpty();
    if (state.busy) {
      // Reopened while a reply is running: keep Stop available and say what it's waiting for.
      this.#setBusy(true);
      const waiting = (state.approvals ?? []).length > 0;
      // A card says that for itself.
      this.#say(this.#ensureLive(undefined), waiting ? null : 'Still working');
      if (state.timeoutWarning) this.#showApiTimeoutWarning(chatId, this.#ensureLive(state.timeoutWarning.turnId), state.timeoutWarning);
    }
    for (const approval of state.approvals ?? []) this.#changes.show(approval, this.#live?.slot ?? this.#els.log);
    this.#scroll(true);
    this.#unsub = bridge.subscribe(chatId, state.lastSeq, (event) => this.#onEvent(chatId, event), (connection) => this.#dependencies.onConn(connection));
    this.#dependencies.onChange();
    void this.#checkShare();
  }

  /** Back in view. The chat is still drawn here, so unless something happened meanwhile only the stream starts again. */
  async #resume(): Promise<void> {
    const bridge = this.#dependencies.bridge;
    const chatId = this.tab.chatId;
    if (!bridge || !chatId) return;
    const run = ++this.#loading;
    let state: ChatState;
    try {
      state = await bridge.chat(chatId);
    } catch (error) {
      this.#dependencies.onError(error);
      return;
    }
    if (this.#destroyed || run !== this.#loading || this.tab.chatId !== chatId || !this.#visible) return;
    if (state.busy || state.epoch !== this.#epoch || state.lastSeq !== this.#seq) return this.load(state);
    this.#unsub = bridge.subscribe(chatId, state.lastSeq, (event) => this.#onEvent(chatId, event), (connection) => this.#dependencies.onConn(connection));
  }

  /** Puts a chat into this tab. */
  async openChat(chatId: string, title: string): Promise<void> {
    this.tab.chatId = chatId;
    delete this.tab.provider;
    delete this.tab.options;
    this.#title = title;
    await this.load();
  }

  #release(): void {
    this.#unsub?.();
    this.#unsub = null;
    clearInterval(this.#live?.timer);
    this.#live = null;
  }

  setVisible(visible: boolean): void {
    if (this.#visible === visible) return;
    this.#visible = visible;
    this.root.hidden = !visible;
    if (visible) {
      this.#attention = false;
      if (!this.tab.chatId) void this.load();
      else if (!this.#unsub) void this.#resume();
      else this.#scroll(true);
    } else if (!this.#busy) {
      this.#release();
    }
  }

  /** Moving a view in the DOM resets its scroll position. One at the bottom stays there, even in a smaller pane. */
  keepScroll(): void {
    if (!this.#visible) this.#scrollTop = null;
    else this.#scrollTop = this.#nearBottom() ? this.#els.log.scrollHeight : this.#els.log.scrollTop;
  }

  restoreScroll(): void {
    if (this.#scrollTop !== null) this.#els.log.scrollTop = this.#scrollTop;
    this.#scrollTop = null;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#closeContext?.();
    this.#closeRunContext?.();
    clearInterval(this.#live?.timer);
    this.#stopLiveRecovery();
    this.#unsub?.();
    this.#changes.clear();
  }

  focus(): void {
    this.#els.input.focus();
  }

  /** ⌘↩ on a card. False if none is waiting. */
  applyCard(): boolean {
    return this.#changes.applyWaiting();
  }

  get focused(): boolean {
    return this.#doc.activeElement === this.#els.input;
  }

  setPage(page: { uuid: string; title: string; kind: 'page' | 'block' } | null): void {
    this.#closeContext?.();
    this.#page = page;
    this.#renderChips();
    if (this.#els.log.querySelector('.lsai-empty')) this.#renderEmpty();
  }

  pin(blocks: { uuid: string; title: string }[]): void {
    for (const block of blocks) this.#pinned.set(block.uuid, block.title);
    this.#renderChips();
  }

  /** An @ai reply that isn't in your notes yet: it can be applied from here too. */
  setDraft(job: Job | null, decide: (decision: 'apply' | 'reject') => Promise<void>): void {
    if ((job?.id ?? null) === this.#draftId) return;
    this.#draftId = job?.id ?? null;
    const { draft } = this.#els;
    draft.hidden = job === null;
    if (!job) return draft.replaceChildren();
    const text = this.#h('span', 'lsai-draft-text', "This reply isn't in your notes yet.");
    const answer = (decision: 'apply' | 'reject'): void => {
      for (const button of buttons) button.disabled = true;
      decide(decision).catch((error: unknown) => {
        text.textContent = (error as Error).message;
        for (const button of buttons) button.disabled = false;
      });
    };
    const buttons = [this.#button('lsai-reject', 'Reject', 'Throw this draft away', () => answer('reject')), this.#button('lsai-apply', 'Apply', 'Save this as a reply to your note', () => answer('apply'))];
    draft.replaceChildren(text, ...buttons);
  }

  /** News about your plan, above the box. */
  setBanner(text: string | null, close: () => void): void {
    const { banner } = this.#els;
    banner.hidden = text === null;
    if (text === null) return banner.replaceChildren();
    const view = this.#button('lsai-linkbtn', 'View usage', 'Open your usage on claude.ai', () => this.#dependencies.editor.openExternal(USAGE_PAGE));
    banner.replaceChildren(this.#h('span', 'lsai-banner-text', text), view, this.#iconButton('lsai-icon lsai-banner-close', 'close', 'Hide this until it changes', close));
  }

  /** Context choices are shared across tabs; leave an open picker anchored until it closes. */
  refreshPrefs(): void {
    if (!this.#closeContext) this.#renderChips();
    this.#updateWeb();
  }

  // ---------- pickers ----------

  /** This tab's model, or the default until it has one. */
  fillProviders(): void {
    const providers = this.#dependencies.providers();
    const preferences = this.#dependencies.prefs.get();
    const provider = providers.find((candidateProvider) => candidateProvider.id === (this.tab.provider ?? preferences.provider)) ?? providers[0];
    const model = provider?.models.find((candidateModel) => candidateModel.id === (this.tab.model ?? preferences.model)) ?? provider?.models[0];
    this.#choice = provider && model ? { provider: provider.id, model: model.id } : null;
    this.#providerShown = provider?.id ?? '';
    this.#showModel();
    this.#paintLocalStatus();
    this.#dependencies.onProviderChange();
  }

  #setModel(choice: ModelChoice): void {
    const route = this.#dependencies.routeForProvider?.(choice.provider);
    const currentRoute = this.#dependencies.engine === 'plugin' ? 'plugin' : 'bridge';
    if (route && route !== currentRoute) {
      if (this.tab.chatId) {
        if (this.#busy) {
          this.#els.log.appendChild(this.#h('div', 'lsai-notice', 'Wait for this answer to finish, then pick the other model.'));
          this.#scroll(true);
          return;
        }
        // The chat continues on the other engine; the panel copies it there.
        void this.#dependencies.onHandOff?.(choice).catch((error: unknown) => {
          this.#els.log.appendChild(this.#h('div', 'lsai-notice', `Could not continue this chat there: ${error instanceof Error ? error.message : String(error)}`));
          this.#scroll(true);
        });
        return;
      }
      this.#dependencies.onRouteChoice?.(choice);
      return;
    }
    this.#choice = choice;
    this.tab.provider = choice.provider;
    this.tab.model = choice.model;
    this.#showModel();
    this.#paintLocalStatus();
    this.#picked();
    if (choice.provider !== this.#providerShown) void this.#checkShare();
    this.#providerShown = choice.provider;
    this.#dependencies.onProviderChange();
  }

  #setEffort(effort: Effort): void {
    this.tab.effort = effort;
    this.#showModel();
    this.#picked();
  }

  #showModel(): void {
    const info = this.#modelInfo();
    this.#els.model.set(info?.label ?? 'Choose a model', this.#choice ? `${this.#choice.provider}/${this.#choice.model}` : '');
    const offered = info?.efforts ?? ['auto'];
    // A chat you never set an effort for starts at the settings page's Default effort.
    const want = (this.tab.effort as Effort | undefined) ?? this.#dependencies.prefs.get().effort;
    this.#effort = offered.includes(want as Effort) ? (want as Effort) : (offered[0] ?? 'auto');
    this.#els.effort.set(EFFORT_LABEL[this.#effort], this.#effort);
    this.#paintEngine();
    this.#updateWeb();
    this.#paintLocalStatus();
  }

  #providerId(): string {
    return this.#choice?.provider ?? '';
  }

  #modelId(): string {
    return this.#choice?.model ?? '';
  }

  #modelInfo(): ModelInfo | undefined {
    return this.#dependencies.providers().find((provider) => provider.id === this.#providerId())?.models.find((model) => model.id === this.#modelId());
  }

  #canSearch(): boolean {
    return this.#dependencies.providers().find((provider) => provider.id === this.#providerId())?.webSearch === true;
  }

  /** A dedicated button makes the per-chat web choice visible even for models that cannot use it. */
  #updateWeb(): void {
    const web = this.#els.web;
    const available = this.#canSearch();
    const webOn = available && this.#webOn();
    const provider = this.#dependencies.providers().find((item) => item.id === this.#providerId());
    const label = provider?.label ?? 'This model';
    web.disabled = !available;
    web.classList.toggle('lsai-on', webOn);
    web.classList.toggle('lsai-unavailable', !available);
    web.setAttribute('aria-pressed', String(webOn));
    web.title = available
      ? webOn
        ? `Web search is on: ${label} may search the internet for this chat. Click to turn it off.`
        : `Web search is off for this chat. Click to let ${label} search the internet.`
      : `Web search is unavailable for ${label} in this bridge.`;
    web.setAttribute('aria-label', available ? `Web search ${webOn ? 'on' : 'off'}` : `Web search unavailable for ${label}`);
    const { fast } = this.#els;
    fast.hidden = !this.#canFast();
    const fastOn = this.#canFast() && this.#options().fast === true;
    fast.classList.toggle('lsai-on', fastOn);
    fast.setAttribute('aria-pressed', String(fastOn));
  }

  /** The one model with a fast mode, as in bridge/src/providers/claude-cli-provider.ts. */
  #canFast(): boolean {
    return this.#providerId() === 'claude' && this.#modelId() === 'opus';
  }

  // ---------- sharing a chat with a new model ----------

  /** Asks, if the model just picked hasn't seen what's in this chat. The bridge keeps it from the model until you say yes. */
  async #checkShare(): Promise<void> {
    const bridge = this.#dependencies.bridge;
    const chatId = this.tab.chatId;
    const provider = this.#providerId();
    const check = ++this.#shareCheck;
    this.#closeShare();
    if (!bridge || !chatId || !provider) return;
    if (this.#busy) {
      this.#shareLater = true;
      return;
    }
    let state: ShareState;
    try {
      state = await bridge.shareState(chatId, provider);
    } catch {
      return; // The bridge shares nothing by itself, so no question is safe.
    }
    if (check === this.#shareCheck && state.ask && !this.#destroyed) this.#askShare(chatId, provider, state);
  }

  #askShare(id: string, providerId: string, state: ShareState): void {
    const provider = this.#dependencies.providers().find((candidateProvider) => candidateProvider.id === providerId);
    const name = provider ? shortLabel(provider) : providerId;
    const unseenMessageCount = state.unseen;
    const text = this.#h(
      'div',
      'lsai-share-text',
      `Share this chat with ${name}? It hasn't seen ${unseenMessageCount} earlier message${unseenMessageCount === 1 ? '' : 's'}.${state.local ? ` ${unseenMessageCount === 1 ? 'It' : 'They'} may quote your #private notes.` : ''}`,
    );
    const answer = async (yes: boolean): Promise<void> => {
      for (const button of buttons) button.disabled = true;
      try {
        await this.#dependencies.bridge?.share(id, providerId, yes);
        this.#closeShare();
        this.focus();
      } catch (error) {
        text.textContent = `Could not save your answer: ${(error as Error).message}`;
        for (const button of buttons) button.disabled = false;
      }
    };
    const buttons = [
      this.#button('lsai-btn2', 'No', `Keep the earlier messages from ${name}`, () => void answer(false)),
      this.#button('lsai-primary', 'Yes', `Send the earlier messages to ${name}`, () => void answer(true)),
    ];
    const row = this.#h('div', 'lsai-actions');
    row.append(...buttons);
    this.#els.share.replaceChildren(text, row);
    this.#els.share.hidden = false;
    this.#asking = true;
    this.#updateSend();
  }

  #closeShare(): void {
    this.#els.share.hidden = true;
    this.#els.share.replaceChildren();
    this.#asking = false;
    this.#updateSend();
  }

  // ---------- context chips ----------

  #contextPreferences(): ContextPreferences {
    const saved = this.#dependencies.prefs.get().context;
    return { ...DEFAULT_CONTEXT, ...(saved ?? {}) };
  }

  #openContext(anchor: HTMLButtonElement): void {
    // A second click closes it. Reopening here rebuilt the button underneath the new popover,
    // which then measured a detached button and jumped to the panel's top-left corner.
    if (this.#closeContext) {
      this.#closeContext();
      return;
    }
    let close: (() => void) | null = null;
    close = openContextPopover({
      document: this.#doc,
      host: this.root.closest<HTMLElement>('#lsai-panel') ?? this.root,
      anchor,
      currentPage: this.#page,
      preferences: this.#contextPreferences(),
      rightSidebarPages: () => this.#dependencies.editor.rightSidebarPages(),
      onChange: (context) => {
        this.#dependencies.prefs.set({ context });
        this.#dependencies.onPrefs();
      },
      onClose: () => {
        if (this.#closeContext === close) this.#closeContext = null;
        this.#renderChips();
      },
      ...(this.#dependencies.engine === 'plugin' ? {} : { conversation: this.#conversationContext() }),
    });
    this.#closeContext = close;
  }

  /** The Context popover's Conversation part: the latest use, and Compress for Claude. */
  #conversationContext(): ConversationContext {
    const provider = this.#dependencies.providers().find((candidate) => candidate.id === this.#providerId());
    const model = this.#modelId();
    const chatId = this.tab.chatId;
    const bridge = this.#dependencies.bridge;
    const modelLabel = this.#modelInfo()?.label ?? model ?? 'This model';
    return {
      modelLabel,
      used: this.#lastContext,
      ...(provider?.compact === true && chatId && model && bridge
        ? {
            compress: async () => {
              const result = await bridge.compact(chatId, provider.id, model);
              // Shrink the ring now; the popover owns the button, so repaint in place.
              if (this.#lastContext && result.postTokens !== undefined) {
                this.#lastContext = { used: result.postTokens, window: this.#lastContext.window };
                const ring = this.#els.page.querySelector<SVGSVGElement>('.lsai-ctx .lsai-ring');
                if (ring) paintContextRing(ring, this.#lastContext);
              }
              return result;
            },
          }
        : {}),
    };
  }

  /** The latest turn's context use in this chat: what the Context button's ring shows. */
  #lastContext: ContextUse | null = null;

  #renderChips(): void {
    const chips = this.#els.chips;
    chips.replaceChildren();
    this.#els.page.replaceChildren();
    const context = this.#contextPreferences();
    const enabled = (this.#page !== null && (context.leftMetadata || context.leftText)) || context.rightMetadata || context.rightText;
    let contextButton!: HTMLButtonElement;
    const used = this.#lastContext;
    const usedTitle = used
      ? `Context: the last reply used ${traceNumberLabel(used.used)} of ${traceNumberLabel(used.window)} tokens (${Math.round(contextFraction(used) * 100)}%). `
      : '';
    contextButton = this.#button(
      `lsai-pill lsai-ctx${enabled ? ' lsai-on' : ''}`,
      '',
      `${usedTitle}Choose current-page and right-sidebar context`,
      () => this.#openContext(contextButton),
    );
    contextButton.append(contextRing(this.#doc, used, 14), this.#h('span', undefined, 'Context'));
    contextButton.setAttribute('aria-haspopup', 'dialog');
    contextButton.setAttribute('aria-expanded', String(this.#closeContext !== null));
    this.#els.page.appendChild(contextButton);
    for (const [uuid, title] of this.#pinned) {
      const pinnedButton = this.#button('lsai-pinned', `▦ ${title.slice(0, 40) || 'block'}  ×`, 'Pinned block (click to remove)', () => {
        this.#pinned.delete(uuid);
        this.#renderChips();
      });
      chips.appendChild(pinnedButton);
    }
  }

  // ---------- attachments ----------

  #setAttachmentNotice(text: string | null): void {
    const notice = this.#els.attachmentNotice;
    notice.hidden = text === null;
    notice.textContent = text ?? '';
  }

  #attachmentLabel(attachment: ChatAttachment): string {
    return `${attachment.type === 'image' ? 'Image' : 'File'}: ${attachment.name}`;
  }

  /** A small, local-only representation. Image data is never put into an HTML string. */
  #attachmentCard(attachment: ChatAttachment, remove?: () => void): HTMLElement {
    const card = this.#h('div', `lsai-attachment lsai-attachment-${attachment.type}`);
    card.title = this.#attachmentLabel(attachment);
    if (attachment.type === 'image') {
      const src = safeImageSrc(attachment);
      if (src) {
        const preview = this.#doc.createElement('img');
        preview.className = 'lsai-attachment-preview';
        preview.alt = attachment.name;
        preview.src = src;
        card.appendChild(preview);
      } else {
        card.appendChild(this.#h('span', 'lsai-attachment-file-mark', 'IMG'));
      }
    } else {
      card.appendChild(this.#h('span', 'lsai-attachment-file-mark', 'TXT'));
    }
    card.appendChild(this.#h('span', 'lsai-attachment-name', attachment.name));
    if (remove) card.appendChild(this.#iconButton('lsai-attachment-remove', 'close', `Remove ${attachment.name}`, remove));
    return card;
  }

  #renderAttachments(): void {
    const host = this.#els.attachments;
    host.hidden = this.#attachments.length === 0;
    host.replaceChildren(...this.#attachments.map((attachment, index) => this.#attachmentCard(attachment, () => this.#removeAttachment(index))));
  }

  #removeAttachment(index: number): void {
    this.#attachments.splice(index, 1);
    this.#setAttachmentNotice(null);
    this.#renderAttachments();
    this.#updateSend();
  }

  #hasFiles(transfer: DataTransfer | null): boolean {
    return transfer !== null && [...transfer.types].includes('Files');
  }

  #dragEnter(event: DragEvent, composer: HTMLElement): void {
    if (!this.#hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    this.#dragDepth++;
    composer.classList.add('lsai-drop-target');
  }

  #dragOver(event: DragEvent, composer: HTMLElement): void {
    if (!this.#hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = 'copy';
    composer.classList.add('lsai-drop-target');
  }

  #dragLeave(event: DragEvent, composer: HTMLElement): void {
    if (!this.#hasFiles(event.dataTransfer)) return;
    const next = event.relatedTarget;
    if (next instanceof Node && composer.contains(next)) return;
    this.#dragDepth = 0;
    composer.classList.remove('lsai-drop-target');
  }

  #drop(event: DragEvent, composer: HTMLElement): void {
    if (!this.#hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    this.#dragDepth = 0;
    composer.classList.remove('lsai-drop-target');
    void this.#attachFiles([...event.dataTransfer!.files]);
  }

  /** Preserve normal text paste. Only a clipboard image becomes an attachment. */
  #paste(event: ClipboardEvent): void {
    const images = [...(event.clipboardData?.items ?? [])]
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (images.length === 0) return;
    event.preventDefault();
    void this.#attachFiles(images, 'Pasted image');
  }

  /** Read files in the panel first. Nothing leaves the computer until the user presses Send. */
  async #attachFiles(files: readonly File[], fallbackName?: string): Promise<void> {
    if (files.length === 0) return;
    this.#attaching++;
    this.#updateSend();
    const errors: string[] = [];
    try {
      for (const file of files) {
        try {
          const attachment = await readAttachment(file, fallbackName);
          const next = [...this.#attachments, attachment];
          if (attachmentImageBytes(next) > MAX_IMAGE_TOTAL_BYTES) {
            throw new AttachmentError(`Images total more than ${MAX_IMAGE_TOTAL_BYTES / 1024 / 1024} MB.`);
          }
          this.#attachments.push(attachment);
        } catch (err) {
          errors.push(err instanceof Error ? err.message : 'Could not attach that file.');
        }
      }
    } finally {
      this.#attaching--;
      this.#renderAttachments();
      this.#setAttachmentNotice(errors.length > 0 ? errors.join(' ') : null);
      this.#updateSend();
    }
  }

  #messageAttachments(attachments: readonly ChatAttachment[]): HTMLElement | null {
    if (attachments.length === 0) return null;
    const list = this.#h('div', 'lsai-message-attachments');
    list.append(...attachments.map((attachment) => this.#attachmentCard(attachment)));
    return list;
  }

  // ---------- messages ----------

  /** "Opus 5.5 · CLI", or "gemma4:12b · local": how the reply was made. */
  #modelLabel(provider: string | undefined, model: string | undefined): string {
    const selectedProvider = this.#dependencies.providers().find((candidateProvider) => candidateProvider.id === provider);
    const label = selectedProvider?.models.find((candidateModel) => candidateModel.id === model)?.label ?? model ?? provider ?? '';
    if (selectedProvider?.locality === 'local') return `${label} · local`;
    // Claude and Codex run through their CLIs on this Mac; the web switch is shown by its own steps.
    return selectedProvider && /^(?:claude|codex)$/iu.test(selectedProvider.id) ? `${label} · CLI` : label;
  }

  /** The quiet line under a reply. */
  #fillFoot(foot: HTMLElement, parts: string[], text: string, fast: boolean): void {
    foot.replaceChildren();
    if (fast) foot.appendChild(icon(this.#doc, 'bolt', 12));
    foot.appendChild(this.#h('span', 'lsai-reply-meta', parts.filter(Boolean).join(' · ')));
    if (text === '') return;
    const copy = this.#iconButton('lsai-copy', 'copy', 'Copy this reply', () => {
      void this.#doc.defaultView?.navigator.clipboard?.writeText(text).then(() => {
        copy.replaceChildren(icon(this.#doc, 'check', 13));
        setTimeout(() => copy.replaceChildren(icon(this.#doc, 'copy', 13)), 1200);
      });
    });
    copy.replaceChildren(icon(this.#doc, 'copy', 13));
    foot.appendChild(copy);
  }

  /** Source labels come from the bridge, but validate ids at the UI boundary before navigation. */
  #appendRagSources(foot: HTMLElement, rawSources: readonly RagSource[] | undefined): void {
    const sources = (rawSources ?? []).filter((source) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(source.uuid) && typeof source.label === 'string');
    if (sources.length === 0) return;
    const root = this.#h('div', 'lsai-rag-sources lsai-collapsed');
    root.setAttribute('aria-label', 'Retrieved Logseq sources');
    let title!: HTMLButtonElement;
    title = this.#button('lsai-rag-sources-title', '', 'Show or hide retrieved Logseq sources', () => {
      const collapsed = root.classList.toggle('lsai-collapsed');
      title.setAttribute('aria-expanded', String(!collapsed));
    });
    title.setAttribute('aria-expanded', 'false');
    title.append(this.#doc.createTextNode(`Sources · ${sources.length}`), icon(this.#doc, 'chevron', 14));
    root.appendChild(title);
    for (const source of sources) {
      root.appendChild(this.#button('lsai-rag-source', source.label || 'Logseq block', `Open source: ${source.label || 'Logseq block'}`, () => this.#dependencies.editor.openBlock(source.uuid.toLowerCase())));
    }
    foot.appendChild(root);
  }

  /** A compact request card. Long requests can be opened without pinning the whole transcript. */
  #renderUser(text: string, ts: number, fresh = false, attachments: readonly ChatAttachment[] = []): void {
    const turn = this.#h('section', `lsai-turn lsai-user-turn${fresh ? ' lsai-new' : ''}`);
    turn.setAttribute('aria-label', 'Your request');
    const head = this.#h('div', 'lsai-turn-head');
    head.append(this.#h('span', 'lsai-turn-role', 'You'), this.#h('time', 'lsai-time', new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })));
    // Only what you just sent rises in, and only once: an animation runs again whenever an element is put back.
    const box = this.#h('div', 'lsai-msg lsai-user');
    if (text !== '') box.appendChild(this.#h('div', 'lsai-user-text', text));
    const files = this.#messageAttachments(attachments);
    if (files) box.appendChild(files);
    turn.addEventListener('animationend', () => turn.classList.remove('lsai-new'), { once: true });
    box.addEventListener('click', () => {
      if (box.classList.contains('lsai-long') && !this.#doc.getSelection()?.toString()) box.classList.toggle('lsai-open');
    });
    turn.append(head, box);
    this.#els.log.appendChild(turn);
    box.classList.toggle('lsai-long', box.scrollHeight > box.clientHeight + 2);
  }

  #renderStored(message: StoredMessage, before: StoredMessage | undefined): void {
    const text = message.parts.filter((part): part is { type: 'text'; text: string } => part.type === 'text').map((part) => part.text).join('');
    const attachments = message.parts.filter((part): part is ChatAttachment => part.type === 'file' || part.type === 'image');
    if (message.role === 'user') return this.#renderUser(message.meta?.display ?? text, message.ts, false, attachments);
    const box = this.#h('section', 'lsai-msg lsai-assistant lsai-answer');
    box.setAttribute('aria-label', 'Agent response');
    const body = this.#h('div', 'lsai-body');
    body.appendChild(renderMarkdown({ doc: this.#doc, editor: this.#dependencies.editor }, text));
    const foot = this.#h('div', 'lsai-reply-foot');
    const stopped = message.meta?.stopReason && message.meta.stopReason !== 'end' ? message.meta.stopReason : '';
    this.#fillFoot(foot, [this.#modelLabel(message.meta?.provider, message.meta?.model), before?.role === 'user' ? formatElapsedTime(message.ts - before.ts) : '', stopped], text, message.meta?.fast === true);
    this.#appendRagSources(foot, message.role === 'assistant' ? before?.meta?.ragSources : undefined);
    box.append(body, foot);
    this.#els.log.appendChild(box);
  }

  /** Put each saved work receipt between its request and saved response, just as it appeared live. */
  #renderHistory(chatId: string, state: ChatState): void {
    const byTurn = new Map<string, BridgeEvent[]>();
    const loose: BridgeEvent[] = [];
    for (const event of state.activity ?? []) {
      // The response cursor was captured before activity was read. A very new event can therefore
      // already be on disk, but must still arrive once through the active subscription.
      if (event.epoch === state.epoch && event.seq > state.lastSeq) continue;
      const list = event.turnId ? byTurn.get(event.turnId) : undefined;
      if (event.turnId && list) list.push(event);
      else if (event.turnId) byTurn.set(event.turnId, [event]);
      else loose.push(event);
    }
    const replayed = new Set<string>();
    const requested = new Set<string>();
    const resolved = new Set<string>();
    const replay = (events: readonly BridgeEvent[]): void => {
      for (const event of events) {
        if (event.type === 'approval.request' && typeof event.data.id === 'string') requested.add(event.data.id);
        if (event.type === 'approval.resolved' && typeof event.data.id === 'string') resolved.add(event.data.id);
        // It is history, not a fresh stream event: keep the current cursor and epoch intact.
        this.#onEvent(chatId, { ...event, seq: 0, epoch: '' });
      }
    };
    const replayTurn = (turnId: string | undefined): void => {
      if (!turnId || replayed.has(turnId)) return;
      replay(byTurn.get(turnId) ?? []);
      replayed.add(turnId);
    };

    this.#replayingActivity = true;
    try {
      state.messages.forEach((message, index) => {
        const turnId = message.meta?.turnId;
        // Older user messages may not carry their turn id; their matching assistant reply does.
        if (message.role === 'assistant') replayTurn(turnId);
        this.#renderStored(message, state.messages[index - 1]);
        if (message.role === 'user') replayTurn(turnId);
      });
      for (const [turnId, events] of byTurn) {
        if (!replayed.has(turnId)) replay(events);
      }
      replay(loose);
    } finally {
      this.#replayingActivity = false;
    }

    // A bridge restart cannot resume an old provider process. Keep its useful receipt, but never
    // leave a dead approval button or an endlessly "Working" card behind.
    if (!state.busy) {
      const pending = new Set((state.approvals ?? []).map((approval) => approval.id));
      for (const id of requested) {
        if (resolved.has(id) || pending.has(id)) continue;
        this.#changes.onEvent({ seq: 0, epoch: '', type: 'approval.resolved', ts: Date.now(), data: { id, outcome: 'rejected', detail: 'interrupted' } }, () => this.#els.log);
      }
      if (this.#live) this.#finishRecoveredLive(this.#live);
      this.#setBusy(false);
    }
  }

  /** Avoid the terminal-like dead canvas before a chat has started. Suggestions only fill the box. */
  #renderEmpty(): void {
    const empty = this.#h('section', 'lsai-empty');
    const title = this.#h('h2', 'lsai-empty-title', this.#page ? `Work with ${this.#page.title}` : 'What are you working on?');
    const copy = this.#h('p', 'lsai-empty-copy', this.#page ? 'Your open-page context is ready for the next message. Start with a question or choose a useful first step.' : 'Ask about your notes, turn an idea into tasks, or find connections across pages.');
    const suggestions = this.#h('div', 'lsai-empty-actions');
    const choose = (label: string, prompt: string): HTMLButtonElement =>
      this.#button('lsai-empty-action', label, label, () => {
        this.#els.input.value = prompt;
        this.#updateSend();
        this.#els.input.focus();
      });
    suggestions.append(
      choose('Summarize this page', 'Summarize the current page and list the key points.'),
      choose('Find related notes', 'Find notes related to the current page and explain the strongest connections.'),
      choose('Turn this into tasks', 'Suggest actionable tasks based on the current page.'),
    );
    empty.append(title, copy, suggestions);
    this.#els.log.replaceChildren(empty);
  }

  // ---------- sending ----------

  /** Resolve context at send time, so a page opened/closed after the popover was shown is accurate. */
  async #contextItems(): Promise<ContextItem[]> {
    // Native beta tool calls make their own policy-checked reads. Do not collect
    // implicit editor/sidebar context that the local route does not consume.
    if (this.#dependencies.engine === 'plugin') return [];
    const options = this.#contextPreferences();
    const items = new Map<string, ContextItem>();
    const add = (uuid: string, metadata: boolean, text: boolean): void => {
      if ((!metadata && !text) || uuid === '') return;
      const key = uuid.toLowerCase();
      const prior = items.get(key);
      items.set(key, { uuid: key, metadata: prior?.metadata === true || metadata, text: prior?.text === true || text });
    };
    if (this.#page) add(this.#page.uuid, options.leftMetadata, options.leftText);
    if (options.rightMetadata || options.rightText) {
      const pages = await this.#dependencies.editor.rightSidebarPages().catch(() => []);
      for (const page of pages) {
        if (!options.rightCollapsed && page.collapsed) continue;
        add(page.uuid, options.rightMetadata, options.rightText);
      }
    }
    // Existing explicit block pins remain deliberate full context, independent of the page picker.
    for (const uuid of this.#pinned.keys()) add(uuid, true, true);
    return [...items.values()].slice(0, 20);
  }

  async send(): Promise<void> {
    const bridge = this.#dependencies.bridge;
    const text = this.#els.input.value.trim();
    const attachments = [...this.#attachments];
    if (!bridge || (text === '' && attachments.length === 0) || this.#asking || this.#attaching > 0) return;
    const provider = this.#providerId();
    const model = this.#modelId();
    if (!provider || !model) return;
    if (attachments.some((attachment) => attachment.type === 'image') && this.#dependencies.providers().find((item) => item.id === provider)?.imageInput !== true) {
      const label = this.#dependencies.providers().find((item) => item.id === provider)?.label ?? 'This provider';
      this.#setAttachmentNotice(`${label} cannot receive image attachments. Choose Codex, Ollama, or a vision-capable API model.`);
      return;
    }
    const wasBusy = this.#busy;
    if (!wasBusy) this.#setBusy(true);
    try {
      if (!this.tab.chatId) {
        const title = text || attachments.map((attachment) => attachment.name).join(', ') || 'New chat';
        const chat = await bridge.createChat(title.slice(0, 60));
        this.tab.chatId = chat.id;
        this.#title = chat.title;
        this.#dependencies.onChatCreated(chat);
        this.#els.log.replaceChildren();
        this.#unsub = bridge.subscribe(chat.id, 0, (event) => this.#onEvent(chat.id, event), (connection) => this.#dependencies.onConn(connection));
      }
      const contextItems = await this.#contextItems();
      // A queued request is not in the transcript until it starts, so don't draw it as if the
      // model had already received it. The queue list below the transcript makes that explicit.
      if (!wasBusy) {
        this.#renderUser(text, Date.now(), true, attachments);
        const live = this.#ensureLive(undefined);
        live.label = this.#modelLabel(provider, model);
        this.#setRunPhase(live, 'working');
        this.#say(live, provider === 'ollama' ? 'Local model is preparing a response' : 'Starting task');
        this.#scroll(true);
      }
      this.#els.input.value = '';
      this.#attachments = [];
      this.#setAttachmentNotice(null);
      this.#renderAttachments();
      this.#updateSend();
      this.#picked();
      const options = optionsForProvider(this.#options(), provider);
      const started = await bridge.send(this.tab.chatId, {
        text,
        ...(attachments.length > 0 ? { attachments } : {}),
        provider,
        model,
        effort: this.#effort,
        context: {
          items: contextItems,
        },
        ...(this.#canSearch() && this.#webOn() ? { web: true } : {}),
        ...(options ? { options } : {}),
      });
      this.#startLiveRecovery();
      if (started.queued) {
        this.#addQueued(
          {
            id: started.turnId,
            queuedAt: Date.now(),
            text: text || attachments.map((attachment) => `[${attachment.type === 'image' ? 'image' : 'file'}: ${attachment.name}]`).join(' '),
            ...(attachments.length > 0 ? { attachments } : {}),
            providerId: provider,
            model,
            effort: this.#effort,
            contextUuids: [],
          },
          started.queuePosition,
        );
      } else if (wasBusy) {
        // The prior reply happened to finish while this request was on its way. Reloading puts
        // the now-started user message before the stream instead of leaving the transcript out
        // of order.
        void this.load();
      }
    } catch (error) {
      if (!wasBusy) this.#setBusy(false);
      this.#els.input.value = text;
      this.#attachments = attachments;
      this.#renderAttachments();
      this.#els.log.appendChild(this.#h('div', 'lsai-error', `Could not send: ${(error as Error).message}`));
      this.#scroll(true);
    }
  }

  async #stop(): Promise<void> {
    if (!this.tab.chatId || this.#cancelling) return;
    this.#cancelling = true;
    this.#paintStop();
    try {
      const result = await this.#dependencies.bridge?.cancel(this.tab.chatId);
      // The bridge rejected the cancellation because that turn already ended. Restore the normal
      // control immediately; otherwise turn.end owns the transition back to idle.
      if (!result?.cancelled) this.#cancelling = false;
    } catch {
      this.#cancelling = false;
    }
    this.#paintStop();
  }

  #setBusy(busy: boolean): void {
    if (this.#busy !== busy) {
      this.#busy = busy;
      this.#dependencies.onChange();
    }
    if (!busy) {
      this.#cancelling = false;
      this.#stopLiveRecovery();
    } else {
      this.#startLiveRecovery();
    }
    this.#els.stop.hidden = !busy;
    // Sending while one reply runs adds a FIFO request; Stop still affects only the active one.
    this.#els.send.hidden = false;
    const pluginEngine = this.#dependencies.engine === 'plugin';
    this.#els.input.disabled = pluginEngine && busy;
    this.#els.input.placeholder = busy
      ? (pluginEngine ? 'Local model is responding…' : 'Add a task to the queue…')
      : (pluginEngine ? 'Message local Plugin engine…' : 'Message Logseq AI…');
    this.#paintStop();
    this.#updateSend();
  }

  #paintStop(): void {
    const stop = this.#els.stop;
    stop.classList.toggle('lsai-cancelling', this.#cancelling);
    stop.disabled = this.#cancelling;
    stop.title = this.#cancelling ? 'Cancelling…' : 'Stop the reply';
    stop.setAttribute('aria-label', this.#cancelling ? 'Cancelling reply' : 'Stop the reply');
    stop.setAttribute('aria-busy', String(this.#cancelling));
  }

  /**
   * The normal SSE stream paints each token. Electron can occasionally drop a long local stream;
   * the stored chat is the source of truth, so quietly reload it when its event sequence advances.
   */
  #startLiveRecovery(): void {
    if (this.#liveRecovery || !this.#busy || !this.tab.chatId) return;
    this.#liveRecovery = setInterval(() => void this.#recoverLive(), LIVE_RECOVERY_MS);
  }

  #stopLiveRecovery(): void {
    if (this.#liveRecovery) clearInterval(this.#liveRecovery);
    this.#liveRecovery = undefined;
    this.#recoveringLive = false;
  }

  async #recoverLive(): Promise<void> {
    const bridge = this.#dependencies.bridge;
    const chatId = this.tab.chatId;
    if (!bridge || !chatId || !this.#busy || this.#recoveringLive) return;
    this.#recoveringLive = true;
    try {
      const state = await bridge.chat(chatId);
      if (this.#destroyed || this.tab.chatId !== chatId || !this.#busy) return;
      if (!state.busy || state.epoch !== this.#epoch || state.lastSeq > this.#seq) void this.load(state);
    } catch {
      // The SSE/long-poll path already owns connection errors and retries.
    } finally {
      this.#recoveringLive = false;
    }
  }

  #updateSend(): void {
    this.#resizeInput();
    this.#els.send.disabled = this.#asking || this.#attaching > 0 || (this.#dependencies.engine === 'plugin' && this.#busy) || (this.#els.input.value.trim() === '' && this.#attachments.length === 0);
  }

  /** Let drafts grow to six lines, then scroll only inside the textarea. */
  #resizeInput(): void {
    const input = this.#els.input;
    input.style.height = 'auto';
    const line = Number.parseFloat(this.#doc.defaultView?.getComputedStyle(input).lineHeight ?? '') || 22;
    const max = line * 6 + 4;
    const needed = input.scrollHeight;
    input.style.height = `${Math.min(needed, max)}px`;
    input.style.overflowY = needed > max ? 'auto' : 'hidden';
  }

  #addQueued(item: QueuedTurn, position?: number): void {
    const existing = this.#queue.findIndex((queued) => queued.id === item.id);
    if (existing !== -1) this.#queue.splice(existing, 1);
    const at = position === undefined ? this.#queue.length : Math.max(0, Math.min(position - 1, this.#queue.length));
    this.#queue.splice(at, 0, item);
    this.#renderQueue();
  }

  #removeQueued(id: string): void {
    const at = this.#queue.findIndex((queued) => queued.id === id);
    if (at === -1) return;
    this.#queue.splice(at, 1);
    this.#renderQueue();
  }

  #renderQueue(): void {
    const host = this.#els.queue;
    host.hidden = this.#queue.length === 0;
    if (this.#queue.length === 0) return host.replaceChildren();
    const head = this.#h('div', 'lsai-queue-head', `${this.#queue.length} queued ${this.#queue.length === 1 ? 'task' : 'tasks'}`);
    const rows = this.#queue.map((item, index) => {
      const row = this.#h('div', 'lsai-queue-row');
      row.title = item.text;
      row.append(this.#h('span', 'lsai-queue-number', String(index + 1)), this.#h('span', 'lsai-queue-text', item.text));
      return row;
    });
    host.replaceChildren(head, ...rows);
  }

  /** A mirror helps you find an approval without creating a second place that can approve it. */
  #renderReviewTray(): void {
    // Once a decision has been sent, its source card stays as the audit surface but it no
    // longer belongs under "Needs review". Keeping it here would imply a second action exists.
    const cards = this.#reviews.filter((card) => card.reviewable && card.state === 'waiting');
    const render = (host: HTMLElement, compact: boolean): void => {
      host.replaceChildren();
      if (cards.length === 0) {
        // The wide review rail earns its space only when there is a decision in it. Otherwise
        // the conversation should take the full surface instead of carrying an empty dashboard.
        host.hidden = true;
        return;
      }
      host.hidden = false;
      const title = this.#h('div', compact ? 'lsai-review-dock-head' : 'lsai-review-head', compact ? `${cards.length} ${cards.every((card) => card.kind === 'banned') ? (cards.length === 1 ? 'item needs review' : 'items need review') : cards.length === 1 ? 'change needs review' : 'changes need review'}` : 'Needs review');
      const rows = cards.map((card) => {
        const row = this.#button('lsai-review-item', '', `Review ${card.title}`, () => this.#changes.focus(card.id));
        if (card.warnings.length > 0 || /remove|delete/.test(card.tool)) row.classList.add('lsai-review-risk');
        const state = this.#h('span', 'lsai-review-state', card.state === 'applying' ? (card.kind === 'banned' ? 'Sending' : 'Applying') : card.kind === 'consult' ? 'Question' : card.kind === 'banned' ? 'Banned words' : 'Review');
        const text = this.#h('span', 'lsai-review-text');
        text.append(this.#h('span', 'lsai-review-title', card.title), this.#h('span', 'lsai-review-target', card.target));
        row.append(state, text, icon(this.#doc, 'chevron', 14));
        return row;
      });
      host.append(title, ...rows);
    };
    this.#els.rail.hidden = cards.length === 0;
    render(this.#els.review, false);
    render(this.#els.reviewDock, true);
  }

  #paintJump(): void {
    const jump = this.#els.jump;
    jump.hidden = this.#nearBottom();
  }

  // ---------- streaming ----------

  #ensureLive(turnId: string | undefined): Live {
    if (this.#live && (turnId === undefined || this.#live.turnId === undefined || this.#live.turnId === turnId)) {
      if (turnId !== undefined) this.#live.turnId = turnId;
      return this.#live;
    }
    // One chat can only have one active turn. This can occur while replaying an older bridge's
    // unfinished receipt just before a queued request starts on the new bridge.
    if (this.#live) this.#finishRecoveredLive(this.#live);
    const root = this.#h('section', 'lsai-msg lsai-assistant lsai-run lsai-streaming lsai-new');
    root.setAttribute('aria-label', 'Agent activity');
    root.classList.add('lsai-run-open');
    root.addEventListener('animationend', (event) => {
      if (event.target === root) root.classList.remove('lsai-new');
    });
    let live!: Live;
    const header = this.#h('header', 'lsai-run-header');
    const head = this.#button('lsai-run-head', '', 'Show or hide this task’s activity', () => {
      live.stepsTouched = true;
      const open = root.classList.toggle('lsai-run-open');
      head.setAttribute('aria-expanded', String(open));
    });
    // The detail area is created eagerly but remains absent until the run has something useful
    // to show. A blank divider and chevron read like broken UI while the model is still starting.
    head.disabled = true;
    head.setAttribute('aria-expanded', 'true');
    const marker = this.#h('span', 'lsai-run-marker');
    marker.setAttribute('aria-hidden', 'true');
    const state = this.#h('span', 'lsai-run-state', 'Working');
    const summary = this.#h('span', 'lsai-run-summary', 'Starting task');
    const count = this.#h('span', 'lsai-run-count');
    head.append(marker, state, summary, count, icon(this.#doc, 'chevron', 14));
    const contextButton = this.#button('lsai-run-context', '', 'Show context use for this turn', () => this.#toggleRunContext(live));
    const contextLabel = this.#h('span', 'lsai-run-context-label');
    contextButton.setAttribute('aria-haspopup', 'dialog');
    contextButton.setAttribute('aria-expanded', 'false');
    contextButton.hidden = true;
    const runContextRing = contextRing(this.#doc, null, 13);
    contextButton.append(runContextRing, contextLabel);
    header.append(head, contextButton);
    const trace = this.#h('div', 'lsai-run-trace');
    const steps = this.#h('div', 'lsai-steps');
    const stepsBody = this.#h('div', 'lsai-steps-body');
    const stepsHead = this.#button('lsai-steps-head', '', 'Show or hide the steps', () => {
      live.stepsTouched = true;
      const expanded = !steps.classList.contains('lsai-steps-expanded');
      steps.classList.toggle('lsai-steps-expanded', expanded);
      steps.classList.toggle('lsai-collapsed', !expanded);
      stepsHead.setAttribute('aria-expanded', String(expanded));
    });
    stepsHead.hidden = true;
    stepsHead.setAttribute('aria-expanded', 'false');
    steps.append(stepsHead, stepsBody);
    // Opening the outer activity card is an explicit request to inspect it, so summary mode
    // must not leave a second, apparently empty, actions expander behind.
    head.addEventListener('click', () => {
      if (!root.classList.contains('lsai-run-open')) return;
      steps.classList.add('lsai-steps-expanded');
      steps.classList.remove('lsai-collapsed');
      stepsHead.setAttribute('aria-expanded', 'true');
    });
    const thinking = this.#h('section', 'lsai-thinking');
    thinking.hidden = true;
    thinking.setAttribute('aria-label', 'Thinking activity');
    const thinkingHead = this.#h('div', 'lsai-thinking-head', 'Thinking');
    const thinkingBody = this.#h('div', 'lsai-thinking-body');
    thinkingBody.setAttribute('role', 'log');
    thinkingBody.setAttribute('aria-live', 'off');
    thinking.append(thinkingHead, thinkingBody);
    trace.append(steps, thinking);
    const slot = this.#h('div', 'lsai-slot');
    const body = this.#h('div', 'lsai-body lsai-plain');
    const status = this.#h('div', 'lsai-live');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const foot = this.#h('div', 'lsai-reply-foot');
    // The answer is a neighbour from the beginning. It becomes visible with the first token,
    // so streamed prose never looks like part of the task receipt above it.
    const answer = this.#h('section', 'lsai-msg lsai-assistant lsai-answer');
    answer.setAttribute('aria-label', 'Agent response');
    answer.hidden = true;
    answer.append(body, foot);
    root.append(header, trace, slot, status);
    this.#els.log.append(root, answer);
    live = {
      turnId, root, answer, header, head, state, summary, count, contextButton, contextLabel, contextRing: runContextRing, trace, body, steps, stepsHead, stepsBody, stepsCurrent: false, thinking, thinkingBody, thinkingPasses: 0, thinkingOpen: false, thinkingSaid: undefined, stepsTouched: false, slot, status, word: 'Starting', timed: true,
      startedAt: Date.now(), timer: undefined, foot, label: this.#modelLabel(this.#providerId(), this.#modelId()), text: '', ragSources: [], phase: 'working', stepRows: new Map(),
    };
    live.timer = setInterval(() => this.#paintStatus(live), 1000);
    this.#paintStatus(live);
    this.#live = live;
    return live;
  }

  #setRunPhase(live: Live, phase: Live['phase']): void {
    live.phase = phase;
    live.root.dataset.state = phase;
    live.root.classList.remove('lsai-run-working', 'lsai-run-review', 'lsai-run-completed', 'lsai-run-failed', 'lsai-run-stopped');
    live.root.classList.add(`lsai-run-${phase}`);
    live.state.textContent = phase === 'review' ? 'Review required' : phase === 'completed' ? 'Completed' : phase === 'failed' ? 'Failed' : phase === 'stopped' ? 'Stopped' : 'Working';
  }

  /** A run without turn.end belongs to a bridge process that no longer exists. */
  #finishRecoveredLive(live: Live): void {
    clearInterval(live.timer);
    live.root.classList.remove('lsai-streaming');
    this.#setRunPhase(live, 'stopped');
    this.#paintStatus(live);
    live.stepsCurrent = false;
    this.#updateSteps(live);
    this.#fillFoot(live.foot, [live.label, 'interrupted'], '', false);
    this.#live = null;
  }

  /** Keep the prominent run state and the screen-reader status in sync without exposing reasoning. */
  #paintStatus(live: Live): void {
    const waiting = this.#reviews.some((card) => card.reviewable && card.state === 'waiting');
    if (live.phase === 'working' || live.phase === 'review') this.#setRunPhase(live, waiting ? 'review' : 'working');
    const activity =
      live.phase === 'review'
        ? 'Review a proposed change'
        : live.phase === 'completed'
          ? live.text ? 'Response ready' : 'Task complete'
          : live.phase === 'failed'
            ? 'Task ended with an error'
            : live.phase === 'stopped'
              ? 'Task stopped'
              : live.word ?? (live.text ? 'Writing response' : 'Working');
    // Seconds ticking up is how you can tell a slow model from a stuck one.
    const running = live.phase === 'working' || live.phase === 'review';
    live.summary.textContent = running && live.timed ? `${activity} · ${formatElapsedTime(Date.now() - live.startedAt)}` : activity;
    // The header is the terminal receipt. A second status line below it only
    // duplicates "Completed · Response ready" and used to expose an old
    // native-model progress notice after the answer arrived.
    live.status.hidden = !running;
    if (!running) return;
    // This is a polite live region. Do not churn a timer into it every second: screen readers
    // should hear state changes, not an ever-growing queue of elapsed-time announcements.
    const announcement = `${live.state.textContent}: ${activity}`;
    if (live.status.textContent !== announcement) live.status.textContent = announcement;
  }

  #say(live: Live, word: string | null, timed = true): void {
    live.word = word;
    live.timed = timed;
    this.#paintStatus(live);
  }

  /** Keep the useful context number in the receipt header; full counts live in a small popover. */
  #setRunContext(live: Live, context: { used: number; window: number }): void {
    live.context = context;
    const percent = Math.max(0, Math.min(100, Math.round((context.used / context.window) * 100)));
    live.contextLabel.textContent = `Context ${compactTokenLabel(context.used)}`;
    paintContextRing(live.contextRing, context);
    live.contextButton.hidden = false;
    // The newest turn is what the composer's ring shows.
    if (live === this.#live || !this.#live) {
      this.#lastContext = context;
      this.#renderChips();
    }
    live.contextButton.title = `Context: ${traceNumberLabel(context.used)} of ${traceNumberLabel(context.window)} tokens (${percent}%). Show details.`;
    live.contextButton.setAttribute('aria-label', live.contextButton.title);
    this.#paintRunContextPopover(live);
  }

  #paintRunContextPopover(live: Live): void {
    const context = live.context;
    const popover = live.contextPopover;
    if (!context || !popover) return;
    const percent = Math.max(0, Math.min(100, Math.round((context.used / context.window) * 100)));
    const heading = this.#h('strong', 'lsai-run-context-pop-title', 'Context');
    const value = this.#h('span', 'lsai-run-context-pop-value', `${traceNumberLabel(context.used)} / ${traceNumberLabel(context.window)} tokens`);
    const detail = this.#h('span', 'lsai-run-context-pop-detail', `${percent}% of this model’s context window`);
    const meter = this.#h('span', 'lsai-run-context-pop-meter');
    meter.setAttribute('role', 'meter');
    meter.setAttribute('aria-label', 'Context window used');
    meter.setAttribute('aria-valuemin', '0');
    meter.setAttribute('aria-valuemax', String(context.window));
    meter.setAttribute('aria-valuenow', String(context.used));
    const fill = this.#h('span', 'lsai-run-context-pop-fill');
    fill.style.width = `${percent}%`;
    meter.append(fill);
    popover.replaceChildren(heading, value, meter, detail);
  }

  #toggleRunContext(live: Live): void {
    if (!live.context) return;
    if (live.closeContextPopover) {
      live.closeContextPopover();
      return;
    }
    this.#closeRunContext?.();
    const popover = this.#h('section', 'lsai-run-context-pop');
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', 'Context use');
    const close = (): void => {
      popover.remove();
      this.#doc.removeEventListener('pointerdown', outside, true);
      this.#doc.removeEventListener('keydown', onKeydown, true);
      if (live.closeContextPopover === close) {
        live.closeContextPopover = undefined;
        live.contextPopover = undefined;
        live.contextButton.setAttribute('aria-expanded', 'false');
      }
      if (this.#closeRunContext === close) this.#closeRunContext = null;
    };
    const outside = (event: Event): void => {
      const target = event.target as Node | null;
      if (!target || (!popover.contains(target) && !live.contextButton.contains(target))) close();
    };
    const onKeydown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
      live.contextButton.focus();
    };
    live.contextPopover = popover;
    live.closeContextPopover = close;
    this.#closeRunContext = close;
    live.header.appendChild(popover);
    live.contextButton.setAttribute('aria-expanded', 'true');
    this.#paintRunContextPopover(live);
    this.#doc.addEventListener('pointerdown', outside, true);
    this.#doc.addEventListener('keydown', onKeydown, true);
  }

  /**
   * What the model thinks, as plain text: a label per pass, and only the end of a long thought.
   * Keeping only recent passes prevents a long tool loop from expanding the run card forever.
   */
  #noteThinking(live: Live, text: string): boolean {
    // Some providers send an empty marker before any actual reasoning. It is useful to their
    // stream protocol, but rendering it made an empty "Thinking / Reasoning" panel that looked
    // like the task had stalled. Once a pass has started, preserve whitespace-only chunks: a
    // streamed space may be the separator between two otherwise separate text chunks.
    if (text.trim() === '' && (!live.thinkingOpen || !live.thinkingSaid)) return false;
    if (live.thinkingOpen && live.thinkingSaid) {
      this.#addThinking(live, text);
      return true;
    }
    live.thinkingOpen = true;
    this.#foldStepsForNextActivity(live);
    this.#revealTrace(live);
    live.thinkingPasses += 1;
    const local = this.#providerId() === 'ollama';
    const label = live.thinkingPasses === 1
      ? (local ? 'Reasoning locally' : 'Reasoning')
      : `${local ? 'Local reasoning' : 'Reasoning'} pass ${live.thinkingPasses}`;
    const row = this.#h('div', 'lsai-thinking-row');
    row.append(this.#h('span', 'lsai-thinking-dot'), this.#h('span', 'lsai-thinking-text', label));
    const said = this.#h('div', 'lsai-thinking-said');
    said.hidden = true;
    live.thinkingBody.append(row, said);
    live.thinkingSaid = said;
    // Two elements per pass: a label row and its text.
    while (live.thinkingBody.children.length > 10) live.thinkingBody.firstElementChild?.remove();
    live.thinking.hidden = false;
    this.#addThinking(live, text);
    return true;
  }

  #addThinking(live: Live, text: string): void {
    const said = live.thinkingSaid;
    if (!said || text === '') return;
    const box = live.thinkingBody;
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
    said.textContent = `${said.textContent ?? ''}${text}`.slice(-THINKING_KEEP).replace(/^\s+/, '');
    said.hidden = said.textContent === '';
    // Follow the newest text, unless you scrolled up to read.
    if (atEnd) box.scrollTop = box.scrollHeight;
  }

  /** Reveal task detail only when an actual milestone is available to inspect. */
  #revealTrace(live: Live): void {
    live.root.classList.add('lsai-has-trace');
    live.head.disabled = false;
  }

  /** A compact, content-free explanation of where a turn spent its time. */
  #renderTurnInspector(live: Live, turnTrace: TurnTrace): void {
    live.turnTrace = turnTrace;
    this.#revealTrace(live);
    let inspector = live.inspector;
    if (!inspector) {
      inspector = this.#h('section', 'lsai-turn-inspector');
      inspector.setAttribute('aria-label', 'Turn inspector');
      // Keep timing above human-readable tool labels and thinking so it is useful even for a
      // model that waited for minutes before its first visible event.
      live.trace.prepend(inspector);
      live.inspector = inspector;
    }

    const models = turnTrace.steps.filter((step) => step.kind === 'model').length;
    const tools = turnTrace.steps.filter((step) => step.kind === 'tool').length;
    const approvals = turnTrace.steps.filter((step) => step.kind === 'approval').length;
    const open = live.inspectorOpen === true;
    inspector.classList.toggle('lsai-turn-inspector-open', open);
    const header = this.#button('lsai-turn-inspector-head', '', 'Show or hide timing for this turn', () => {
      live.inspectorOpen = !live.inspectorOpen;
      if (live.turnTrace) this.#renderTurnInspector(live, live.turnTrace);
    });
    header.setAttribute('aria-expanded', String(open));
    const title = this.#h('strong', 'lsai-turn-inspector-title', 'Turn inspector');
    const summaryParts = [traceDuration(turnTrace.durationMs)];
    if (models > 0) summaryParts.push(`${models} model ${models === 1 ? 'call' : 'calls'}`);
    if (tools > 0) summaryParts.push(`${tools} ${tools === 1 ? 'tool' : 'tools'}`);
    if (approvals > 0) summaryParts.push(`${approvals} ${approvals === 1 ? 'approval' : 'approvals'}`);
    header.append(title, this.#h('span', 'lsai-turn-inspector-summary', summaryParts.join(' · ')), icon(this.#doc, 'chevron', 13));

    const latestContext = [...turnTrace.steps]
      .reverse()
      .map((step) => {
        const window = step.counts?.contextWindowTokens;
        const used = step.counts?.contextTokens ?? step.usage?.inputTokens;
        return window !== undefined && window > 0 && used !== undefined ? { used, window } : null;
      })
      .find((entry): entry is { used: number; window: number } => entry !== null);
    const contextSummary = latestContext
      ? (() => {
          const percent = Math.max(0, Math.min(100, Math.round((latestContext.used / latestContext.window) * 100)));
          const section = this.#h('div', 'lsai-turn-context');
          const label = this.#h('span', 'lsai-turn-context-label', `Context ${traceNumberLabel(latestContext.used)} / ${traceNumberLabel(latestContext.window)} tokens (${percent}%)`);
          const meter = this.#h('span', 'lsai-turn-context-meter');
          meter.setAttribute('role', 'meter');
          meter.setAttribute('aria-label', 'Context window used');
          meter.setAttribute('aria-valuemin', '0');
          meter.setAttribute('aria-valuemax', String(latestContext.window));
          meter.setAttribute('aria-valuenow', String(latestContext.used));
          const fill = this.#h('span', 'lsai-turn-context-fill');
          fill.style.width = `${percent}%`;
          meter.append(fill);
          section.append(label, meter);
          return section;
        })()
      : null;
    if (latestContext) this.#setRunContext(live, latestContext);

    const timeline = this.#h('ol', 'lsai-turn-timeline');
    for (const step of turnTrace.steps) {
      const row = this.#h('li', `lsai-turn-timeline-row lsai-turn-trace-${step.status}`);
      const offset = Math.max(0, step.startedAt - turnTrace.startedAt);
      const marker = this.#h('span', 'lsai-turn-timeline-marker');
      marker.setAttribute('aria-hidden', 'true');
      const at = this.#h('span', 'lsai-turn-timeline-at', `+${traceDuration(offset)}`);
      const body = this.#h('span', 'lsai-turn-timeline-body');
      const top = this.#h('span', 'lsai-turn-timeline-top');
      top.append(this.#h('span', 'lsai-turn-timeline-operation', traceOperationLabel(step)), this.#h('span', 'lsai-turn-timeline-duration', traceDuration(step.durationMs)));
      const details: string[] = [];
      if (step.ttftMs !== undefined) details.push(`first token ${traceDuration(step.ttftMs)}`);
      const usage = traceUsageLabel(step.usage);
      const counts = traceCountsLabel(step.counts);
      if (usage) details.push(usage);
      if (counts) details.push(counts);
      if (step.counts?.contextWindowTokens !== undefined && (step.counts.contextTokens ?? step.usage?.inputTokens) !== undefined) {
        details.push(`context ${traceNumberLabel(step.counts.contextTokens ?? step.usage?.inputTokens ?? 0)} / ${traceNumberLabel(step.counts.contextWindowTokens)}`);
      }
      if (step.error) details.push(step.error.replace(/_/gu, ' '));
      if (details.length > 0) body.append(top, this.#h('span', 'lsai-turn-timeline-details', details.join(' · ')));
      else body.append(top);
      row.append(marker, at, body);
      timeline.append(row);
    }
    // Folded, only the header shows; the context chip above still carries the number.
    inspector.replaceChildren(header, ...(open ? [...(contextSummary ? [contextSummary] : []), timeline] : []));
  }

  /** Keep the actions you are watching open, then fold them as soon as work moves on. */
  #updateSteps(live: Live, done = false): void {
    const stepRows = [...live.stepsBody.children].filter((row) => !row.classList.contains('lsai-as-change'));
    const stepCount = stepRows.length;
    const detailed = this.#dependencies.prefs.get().activityDetail === 'detailed';
    live.steps.classList.toggle('lsai-detailed', detailed);
    live.stepsHead.hidden = stepCount === 0;
    live.count.textContent = stepCount === 0 ? '' : `${stepCount} ${stepCount === 1 ? 'action' : 'actions'}`;
    if (stepCount === 0) return;
    const failedCount = stepRows.filter((row) => row.classList.contains('lsai-fail')).length;
    const label = this.#h('span', undefined, `${done ? `Activity · ${formatElapsedTime(Date.now() - live.startedAt)} · ` : ''}${stepCount} ${stepCount === 1 ? 'action' : 'actions'}${failedCount ? ` · ${failedCount} failed` : ''}`);
    live.stepsHead.replaceChildren(label, icon(this.#doc, 'chevron', 14));
    this.#syncStepsVisibility(live, detailed);
  }

  #syncStepsVisibility(live: Live, detailed = this.#dependencies.prefs.get().activityDetail === 'detailed'): void {
    if (detailed || (!live.stepsTouched && live.stepsCurrent)) {
      live.steps.classList.add('lsai-steps-expanded');
      live.steps.classList.remove('lsai-collapsed');
      live.stepsHead.setAttribute('aria-expanded', 'true');
    } else if (!live.stepsTouched) {
      live.steps.classList.remove('lsai-steps-expanded');
      live.steps.classList.add('lsai-collapsed');
      live.stepsHead.setAttribute('aria-expanded', 'false');
    }
  }

  /** A thought, card, status, or response supersedes the previously visible actions. */
  #foldStepsForNextActivity(live: Live): void {
    if (!live.stepsCurrent) return;
    live.stepsCurrent = false;
    this.#syncStepsVisibility(live);
  }

  #paintLiveState(): void {
    if (this.#live) this.#paintStatus(this.#live);
  }

  /** Called by the global Appearance setting; no activity is lost when the view switches modes. */
  setActivityDetail(detail: ActivityDetail): void {
    this.root.classList.toggle('lsai-activity-detailed', detail === 'detailed');
    if (this.#live) this.#updateSteps(this.#live, this.#live.phase === 'completed');
  }

  /** Opens the fixed bridge setup/restart controls from the compact composer status. */
  #openBridgeControls(): void {
    if (this.#dependencies.engine === 'plugin') return;
    const host = this.root.closest<HTMLElement>('#lsai-panel');
    if (!host) return;
    openBridgeControlDialog({
      doc: this.#doc,
      host,
      bridge: this.#dependencies.bridge,
      setup: this.#dependencies.bridgeSetup,
      probe: this.#dependencies.bridgeProbe,
      openPluginSettings: this.#dependencies.editor.openPluginSettings,
      onReconnected: this.#dependencies.onBridgeRestart,
    });
  }

  #openEngineControls(): void {
    const host = this.root.closest<HTMLElement>('#lsai-panel');
    if (!host) return;
    const provider = this.#dependencies.providers().find((item) => item.id === this.#providerId());
    openEngineControlDialog({
      doc: this.#doc,
      host,
      current: this.#engineLabel(provider).replace(/^Engine: /u, ''),
      nativeQwen: this.#dependencies.pluginEngine,
      ...(this.#dependencies.engine === 'plugin' && this.#choice ? { nativeModel: this.#choice.model, nativeModelLabel: this.#modelInfo()?.label } : {}),
      bridge: this.#dependencies.bridgeService ?? (this.#dependencies.engine === 'plugin' ? null : this.#dependencies.bridge),
      onProvidersChanged: this.#dependencies.onBridgeRestart,
    });
  }

  #engineLabel(provider: ProviderInfo | undefined): string {
    if (this.#dependencies.engine === 'plugin') return 'Engine: Browser local';
    if (provider?.id === 'ollama') return 'Engine: Bridge · Ollama';
    if (provider && /^(?:claude|codex)$/iu.test(provider.id)) return 'Engine: Bridge CLI';
    return 'Engine: Bridge';
  }

  #paintEngine(): void {
    const provider = this.#dependencies.providers().find((item) => item.id === this.#providerId());
    const label = this.#engineLabel(provider);
    this.#els.engine.replaceChildren(this.#h('span', undefined, label), icon(this.#doc, 'chevron', 14));
    this.#els.engine.title = 'Engine status and restart controls';
  }

  /** A compact local status at the lower-left of every composer. */
  setConnection(connection: ConnState): void {
    this.#connection = connection;
    if (this.#dependencies.engine === 'plugin') {
      const detail = 'Plugin engine beta · Local read-only route';
      this.#els.bridge.dataset.state = 'connected';
      this.#els.bridge.disabled = true;
      this.#els.bridge.title = detail;
      this.#els.bridge.setAttribute('aria-label', detail);
      this.#els.bridge.replaceChildren(this.#h('span', 'lsai-bridge-dot'), this.#h('span', 'lsai-bridge-text', 'Plugin beta'));
      this.#paintLocalStatus();
      return;
    }
    const state = connection.state === 'live' ? 'connected' : connection.state === 'retrying' ? 'reconnecting' : 'connecting';
    const detail = connection.state === 'live' ? `Bridge · Connected${connection.mode === 'proxy' ? ' via Logseq' : ''}` : connection.state === 'retrying' ? 'Bridge · Reconnecting' : 'Bridge · Connecting';
    // Once the bridge is healthy, the compact name is enough. Keep the full state visible while
    // it is connecting/reconnecting, and available as the tooltip and accessible name either way.
    const label = connection.state === 'live' ? 'Bridge' : detail;
    this.#els.bridge.dataset.state = state;
    const accessibleDetail = connection.error ? `${detail}: ${connection.error}` : detail;
    this.#els.bridge.title = `${accessibleDetail}. Click for bridge controls.`;
    this.#els.bridge.setAttribute('aria-label', `${accessibleDetail}. Open bridge controls.`);
    this.#els.bridge.replaceChildren(this.#h('span', 'lsai-bridge-dot'), this.#h('span', 'lsai-bridge-text', label));
    this.#paintLocalStatus();
  }

  /** The model list is fetched from Ollama itself, so a listed local model is a recent readiness check. */
  #paintLocalStatus(): void {
    const local = this.#els?.local;
    if (!local) return;
    const provider = this.#dependencies.providers().find((item) => item.id === this.#providerId());
    const model = this.#modelInfo();
    if (!provider || provider.locality !== 'local') {
      local.hidden = true;
      return;
    }
    const ready = this.#connection.state === 'live' && model !== undefined;
    const state = ready ? 'ready' : this.#connection.state === 'retrying' ? 'unavailable' : 'checking';
    const label = ready ? `${provider.label} · Ready` : state === 'checking' ? `${provider.label} · Checking` : `${provider.label} · Unavailable`;
    local.hidden = false;
    local.dataset.state = state;
    local.title = ready
      ? `${model.label} is available locally. Your chat and notes stay on this Mac.`
      : `${provider.label} could not be confirmed. Open its app, then reopen the model picker.`;
    local.replaceChildren(this.#h('span', 'lsai-local-dot'), this.#h('span', 'lsai-local-text', label));
  }

  #showApiTimeoutWarning(chatId: string, live: Live, warning: ApiTimeoutWarning): void {
    if (live.timeoutWarning) return;
    const elapsed = formatTimeoutDuration(warning.elapsedMs, 30);
    const remaining = formatTimeoutDuration(warning.remainingMs, 30);
    const root = this.#h('div', 'lsai-timeout-warning');
    root.setAttribute('role', 'status');
    const text = this.#h(
      'div',
      'lsai-timeout-warning-text',
      `This API reply has been running for ${elapsed}. To prevent accidental loops, it will automatically stop in ${remaining}. You can change the API reply timeout in Settings.`,
    );
    const button = this.#button('lsai-timeout-continue', 'Continue without a time limit', 'Let this API reply continue until it finishes or you press Stop', () => {
      const bridge = this.#dependencies.bridge;
      const turnId = warning.turnId;
      if (!bridge || !turnId) return;
      button.disabled = true;
      button.textContent = 'Continuing…';
      void bridge
        .continueWithoutTimeout(chatId, turnId)
        .then(({ continued }) => {
          if (continued) return;
          button.disabled = true;
          button.textContent = 'Reply already ended';
        })
        .catch(() => {
          button.disabled = false;
          button.textContent = 'Try again';
        });
    });
    root.append(text, button);
    live.root.insertBefore(root, live.status);
    live.timeoutWarning = { root, text, button };
  }

  #showApiTimeoutContinued(live: Live): void {
    const warning = live.timeoutWarning;
    if (!warning) return;
    warning.text.textContent = 'This API reply will continue without a time limit. You can still press Stop at any time.';
    warning.button.remove();
  }

  /**
   * A Bridge model's search_knowledge call or an approved page rename: answered by the shared
   * handler (block refs or done/failed, never text). Old events from history are ignored.
   */
  #panelRequest(event: BridgeEvent): boolean {
    if (event.type !== 'notes.search' && event.type !== 'editor.rename_page') return false;
    if (this.#replayingActivity) return true;
    const editor = this.#dependencies.editor;
    return answerPanelRequest(event, {
      bridge: this.#dependencies.bridge ?? null,
      ...(this.#dependencies.showsGraph ? { showsGraph: this.#dependencies.showsGraph } : {}),
      ...(this.#dependencies.searchNotes ? { searchNotes: this.#dependencies.searchNotes } : {}),
      renamePage: (oldTitle, newTitle, pageUuid) => editor.renamePage(oldTitle, newTitle, pageUuid),
    });
  }

  /** Executes a bridge-reviewed UI action once. Stale/history events are intentionally ignored. */
  #editorEvent(event: BridgeEvent): boolean {
    if (event.type !== 'editor.open_page' && event.type !== 'editor.open_block') return false;
    if (this.#replayingActivity || event.seq <= 0 || !Number.isFinite(event.ts) || Date.now() - event.ts > EDITOR_EVENT_FRESH_MS) return true;
    if (event.type === 'editor.open_page') {
      const title = typeof event.data.title === 'string' ? event.data.title : '';
      if (title !== '' && title.length <= 300) {
        try {
          this.#dependencies.editor.openPage(title);
        } catch {
          // Navigation is best-effort. It has no graph side effect to acknowledge.
        }
      }
      return true;
    }
    const uuid = typeof event.data.uuid === 'string' ? event.data.uuid : '';
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid)) {
      try {
        this.#dependencies.editor.openBlock(uuid.toLowerCase());
      } catch {
        // Navigation is best-effort. It has no graph side effect to acknowledge.
      }
    }
    return true;
  }

  #onEvent(chatId: string, event: BridgeEvent): void {
    if (this.#destroyed || chatId !== this.tab.chatId) return;
    if (event.type === 'log.gap' || (this.#epoch !== null && event.epoch && event.epoch !== this.#epoch)) {
      // The bridge restarted or events were dropped: reload the transcript.
      const waiting = this.#busy;
      this.#epoch = event.epoch || null;
      void this.load().then(() => {
        if (waiting && !this.#busy) this.#els.log.appendChild(this.#h('div', 'lsai-notice', 'The bridge restarted, so this reply was lost. Send your message again.'));
      });
      this.#dependencies.onBridgeRestart();
      return;
    }
    this.#epoch = event.epoch || this.#epoch;
    if (event.seq > 0) this.#seq = event.seq;
    if (this.#editorEvent(event)) return;
    if (this.#panelRequest(event)) return;
    const near = this.#nearBottom();
    if (event.type === 'approval.request' && event.data.auto !== true && !this.#visible && !this.#replayingActivity) {
      this.#attention = true;
      this.#dependencies.onChange();
    }
    // A change card is the next visible thing after its tool actions.
    if (event.type === 'approval.request' && this.#live) this.#foldStepsForNextActivity(this.#live);
    // Saving a chat is no reply, so its card goes in the chat itself.
    if (this.#changes.onEvent(event, () => (event.data.tool === 'save_chat' ? this.#els.log : this.#ensureLive(event.turnId).slot))) {
      if (event.type === 'approval.resolved' && this.#live) this.#say(this.#live, 'Working');
      if (!this.#replayingActivity) this.#scroll(near);
      return;
    }
    switch (event.type) {
      case 'turn.queued': {
        const turnId = String(event.data.id ?? '');
        if (turnId) {
          this.#addQueued(
            {
              id: turnId,
              queuedAt: Number(event.data.queuedAt ?? Date.now()),
              text: String(event.data.text ?? ''),
              providerId: String(event.data.provider ?? ''),
              model: String(event.data.model ?? ''),
              effort: '',
              contextUuids: [],
            },
            Number(event.data.position ?? this.#queue.length + 1),
          );
        }
        break;
      }
      case 'turn.dequeued':
        this.#removeQueued(String(event.data.id ?? ''));
        break;
      case 'turn.queue.failed': {
        this.#removeQueued(String(event.data.id ?? ''));
        this.#els.log.appendChild(this.#h('div', 'lsai-error', `Could not start a queued task: ${String(event.data.message ?? 'unknown error')}`));
        break;
      }
      case 'turn.start': {
        this.#setBusy(true);
        const live = this.#ensureLive(event.turnId);
        if (Number.isFinite(event.ts)) live.startedAt = event.ts;
        live.label = this.#modelLabel(String(event.data.provider), String(event.data.model));
        this.#setRunPhase(live, 'working');
        this.#say(live, 'Starting task');
        break;
      }
      case 'rag.context': {
        const live = this.#ensureLive(event.turnId);
        const rawSources = Array.isArray(event.data.sources) ? event.data.sources : [];
        live.ragSources = rawSources
          .filter((source): source is RagSource => {
            const candidate = source as { uuid?: unknown; label?: unknown } | null;
            return typeof candidate?.uuid === 'string' && typeof candidate.label === 'string';
          });
        const message = typeof event.data.message === 'string' ? event.data.message : '';
        if (!live.text) this.#say(live, live.ragSources.length > 0 ? `Using ${live.ragSources.length} note source${live.ragSources.length === 1 ? '' : 's'}` : message ? 'Continuing without note retrieval' : 'Searching your notes');
        break;
      }
      case 'text.delta': {
        const live = this.#ensureLive(event.turnId);
        this.#foldStepsForNextActivity(live);
        live.thinkingOpen = false;
        live.text += String(event.data.text ?? '');
        live.answer.hidden = live.text === '';
        live.body.textContent = live.text; // plain text while streaming; Markdown at the end
        this.#say(live, null);
        break;
      }
      case 'status': {
        const live = this.#ensureLive(event.turnId);
        this.#foldStepsForNextActivity(live);
        if (!live.text) this.#say(live, String(event.data.text ?? 'Working').slice(0, 120));
        break;
      }
      case 'thinking.delta': {
        const live = this.#ensureLive(event.turnId);
        if (this.#noteThinking(live, String(event.data.text ?? '')) && !live.text) {
          this.#say(live, this.#providerId() === 'ollama' ? 'Thinking locally' : 'Thinking');
        }
        break;
      }
      case 'tool.start': {
        const live = this.#ensureLive(event.turnId);
        live.thinkingOpen = false;
        this.#revealTrace(live);
        const name = String(event.data.name ?? '');
        const { verb, rest } = stepWords(String(event.data.label ?? (name || 'working')));
        const row = this.#h('div', `lsai-step lsai-running${showsAsChange(String(event.data.name ?? '')) ? ' lsai-as-change' : ''}`);
        const text = this.#h('span', 'lsai-step-text', rest);
        row.title = [verb, rest].filter(Boolean).join(' ');
        const stepIcon = icon(this.#doc, stepIconName(name, verb), 13);
        stepIcon.classList.add('lsai-step-icon');
        row.append(stepIcon, this.#h('b', 'lsai-step-verb', verb), text);
        live.stepsBody.appendChild(row);
        live.stepRows.set(String(event.data.callId), { row, text, rest });
        live.stepsCurrent = true;
        this.#updateSteps(live);
        this.#say(live, rest ? `${verb} ${rest}` : verb);
        break;
      }
      case 'tool.end': {
        const live = this.#ensureLive(event.turnId);
        const step = live.stepRows.get(String(event.data.callId));
        if (step) {
          const hidden = Number(event.data.hiddenCount ?? 0);
          step.text.textContent = event.data.ok ? `${step.rest}${hidden > 0 ? ` · ${hidden} hidden by your privacy settings` : ''}` : `${step.rest}: ${String(event.data.summary ?? 'failed')}`;
          step.row.classList.remove('lsai-running');
          step.row.classList.add(event.data.ok ? 'lsai-ok' : 'lsai-fail');
          // One that failed before it got to a card has no other place to say so.
          if (!event.data.ok) step.row.classList.remove('lsai-as-change');
          this.#updateSteps(live);
        }
        break;
      }
      case 'tool.waiting': {
        // The card says that for itself.
        const live = this.#ensureLive(event.turnId);
        this.#foldStepsForNextActivity(live);
        this.#say(live, null);
        break;
      }
      case 'plan.usage':
        this.#dependencies.onUsage(event.data as unknown as Usage);
        break;
      case 'turn.timeout.warning': {
        if (typeof event.turnId === 'string') {
          this.#showApiTimeoutWarning(chatId, this.#ensureLive(event.turnId), {
            turnId: event.turnId,
            elapsedMs: Number(event.data.elapsedMs),
            remainingMs: Number(event.data.remainingMs),
            timeoutMs: Number(event.data.timeoutMs),
          });
        }
        break;
      }
      case 'turn.timeout.continued':
        this.#showApiTimeoutContinued(this.#ensureLive(event.turnId));
        break;
      case 'notice': {
        const notice = this.#h('div', 'lsai-notice', String(event.data.message ?? ''));
        if (this.#live) {
          this.#foldStepsForNextActivity(this.#live);
          this.#live.root.insertBefore(notice, this.#live.status);
        }
        else this.#els.log.appendChild(notice);
        break;
      }
      case 'error': {
        const errorNotice = this.#h('div', 'lsai-error', String(event.data.message ?? 'error'));
        if (this.#live) {
          this.#foldStepsForNextActivity(this.#live);
          this.#setRunPhase(this.#live, 'failed');
          this.#paintStatus(this.#live);
          this.#live.root.insertBefore(errorNotice, this.#live.status);
        }
        else this.#els.log.appendChild(errorNotice);
        break;
      }
      case 'turn.trace': {
        const turnTrace = readTurnTrace(event.data.trace, event.turnId);
        if (turnTrace) this.#renderTurnInspector(this.#ensureLive(event.turnId), turnTrace);
        break;
      }
      case 'turn.end': {
        const live = this.#live;
        if (live) {
          const elapsedMs = Number(event.data.elapsedMs);
          if (Number.isFinite(elapsedMs) && elapsedMs >= 0) live.startedAt = Date.now() - elapsedMs;
          else if (Number.isFinite(event.ts) && event.ts >= live.startedAt) live.startedAt = Date.now() - (event.ts - live.startedAt);
          live.body.classList.remove('lsai-plain');
          live.body.replaceChildren(renderMarkdown({ doc: this.#doc, editor: this.#dependencies.editor }, live.text));
          clearInterval(live.timer);
          live.root.classList.remove('lsai-streaming');
          const reason = String(event.data.stopReason ?? 'end');
          this.#setRunPhase(live, reason === 'end' ? 'completed' : /stop|cancel|abort|timeout/i.test(reason) ? 'stopped' : 'failed');
          this.#paintStatus(live);
          // The response is now the current thing; retain actions as a one-line receipt.
          live.stepsCurrent = false;
          this.#updateSteps(live, true);
          this.#fillFoot(live.foot, [live.label, formatElapsedTime(Date.now() - live.startedAt), reason === 'end' ? '' : reason], live.text, event.data.fast === true);
          this.#appendRagSources(live.foot, live.ragSources);
          live.answer.hidden = live.text === '';
        }
        this.#live = null;
        this.#attention = false;
        this.#setBusy(false);
        if (!this.#visible) this.#release();
        if (this.#shareLater) {
          this.#shareLater = false;
          void this.#checkShare();
        }
        break;
      }
      default:
        break;
    }
    if (!this.#replayingActivity) this.#scroll(near);
  }

  #nearBottom(): boolean {
    const log = this.#els.log;
    return log.scrollHeight - log.scrollTop - log.clientHeight < 96;
  }

  #scroll(force: boolean): void {
    if (force) this.#els.log.scrollTop = this.#els.log.scrollHeight;
    this.#paintJump();
  }
}
