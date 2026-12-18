import type { BRIDGE_EVENT, BridgeEventPayloads } from '../../../../core/src/contracts/bridge-events.ts';
import { MS_PER_SECOND } from '../../../../core/src/shared/units.ts';
import type { ApiTimeoutWarning, EditorPort, TurnTrace } from '../../contracts/plugin-contracts.ts';
import type { ContextUse } from '../../shared/context-ring/index.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { createElement, DOM_ATTRIBUTE, setAttributes, updateElement } from '../../shared/dom/element.ts';
import { icon } from '../../shared/icon-library/index.ts';
import { formatElapsedTime } from '../chat-view-utils.ts';
import { traceUsage } from '../../../../core/src/observability/turn-traces.ts';
import { turnUsage, activityUsage, usageLabel } from '../turn-inspector/trace-labels.ts';
import { latestContext, TurnInspector } from '../turn-inspector/index.ts';
import { AnswerView } from './answer-view.ts';
import {
  CHAT_ICON_SIZE_PX,
  MESSAGE_CLASS,
  RUN_CLASS,
  RUN_PHASE_CLASS,
  RUN_PHASE_LABEL,
  RUN_TEXT,
} from './chat-view-constants.ts';
import { RunContext } from './run-context.ts';
import { RunSteps } from './run-steps.ts';
import { RunThinking } from './run-thinking.ts';
import { TimeoutWarning } from './timeout-warning.ts';
import type { ContinueWithoutTimeout } from './timeout-warning.ts';

const STOPPED_TURN_REASON = /stop|cancel|abort|timeout/i;

type RunPhase = keyof typeof RUN_PHASE_CLASS;
type TurnEnd = BridgeEventPayloads[typeof BRIDGE_EVENT.turnEnd];
type RagContext = BridgeEventPayloads[typeof BRIDGE_EVENT.ragContext];

export type RunViewOptions = {
  doc: Document;
  editor: EditorPort;
  turnId: string | undefined;
  /** How the reply is made, for the line under it. */
  label: string;
  isDetailed: () => boolean;
  /** A change card is waiting for you. */
  hasWaitingCard: () => boolean;
  /** The context popover is about to open. */
  onContextOpen: (run: RunView) => void;
  inspect?: (root: HTMLElement, id: string, usage: string) => void;
  onContextUse: (context: ContextUse) => void;
};

function finishedPhase(reason: string): RunPhase {
  if (reason === 'end') return 'completed';

  return STOPPED_TURN_REASON.test(reason) ? 'stopped' : 'failed';
}

/**
 * One running reply: the compact receipt of what it does, and the streamed answer beside it. The
 * answer is a neighbour from the beginning. It becomes visible with the first token, so streamed
 * prose never looks like part of the task receipt above it.
 */
export class RunView {
  readonly root: HTMLElement;
  readonly answer: AnswerView;
  readonly steps: RunSteps;
  readonly thinking: RunThinking;
  readonly context: RunContext;
  /** Changes go here, so a reply reads after what it did. */
  readonly slot: HTMLElement;
  readonly #options: RunViewOptions;
  readonly #head: HTMLButtonElement;
  readonly #state: HTMLElement;
  readonly #summary: HTMLElement;
  /** The detail below the run header. It folds, never the answer itself. */
  readonly #trace: HTMLElement;
  readonly #status: HTMLElement;
  readonly #timer: ReturnType<typeof setInterval>;
  readonly #listeners = new AbortController();
  #inspector: TurnInspector | null = null;
  #timeoutWarning: TimeoutWarning | null = null;
  #turnId: string | undefined;
  #label: string;
  #phase: RunPhase = 'working';
  /** What's happening, or null to say it from the phase. */
  #word: string | null = RUN_TEXT.starting;
  #startedAt = Date.now();
  #text = '';
  /** Cloud-safe source labels that the bridge actually supplied to this answer. */
  #sources: RagContext['sources'] = [];

  constructor(options: RunViewOptions) {
    const { doc } = options;
    this.#options = options;
    this.#turnId = options.turnId;
    this.#label = options.label;
    this.answer = new AnswerView(doc, options.editor);
    this.answer.showPlain('');
    this.steps = new RunSteps(
      doc,
      options.isDetailed,
      options.inspect
        ? (usage) => {
            if (this.#turnId) options.inspect?.(this.root, this.#turnId, usage);
          }
        : undefined,
    );
    this.thinking = new RunThinking(doc, () => {
      this.steps.fold();
      this.#revealTrace();
    });
    this.context = new RunContext(doc, () => options.onContextOpen(this));
    this.#state = createElement(doc, 'span', { className: RUN_CLASS.state, text: RUN_TEXT.working });
    this.#summary = createElement(doc, 'span', { className: RUN_CLASS.summary, text: RUN_TEXT.startingTask });
    this.#head = this.#createHead();
    this.#trace = createElement(doc, 'div', {
      className: RUN_CLASS.trace,
      children: [this.steps.root, this.thinking.root],
    });
    this.slot = createElement(doc, 'div', { className: RUN_CLASS.slot });
    this.#status = createElement(doc, 'div', {
      className: RUN_CLASS.status,
      attributes: { [DOM_ATTRIBUTE.role]: 'status', [DOM_ATTRIBUTE.ariaLive]: 'polite' },
    });
    this.root = this.#createRoot();
    this.#timer = setInterval(() => this.paintStatus(), MS_PER_SECOND);
    this.paintStatus();
  }

  get hasText(): boolean {
    return this.#text !== '';
  }

  get turnId() {
    return this.#turnId;
  }
  get awaitingStart(): boolean {
    return this.#turnId === undefined;
  }

  /** True when `turnId` is this run's. A run that started without an id takes the first one it is asked about. */
  claims(turnId: string | undefined): boolean {
    if (turnId === undefined) return true;

    this.#turnId ??= turnId;
    return this.#turnId === turnId;
  }

  begin(label: string, startedAt?: number): void {
    this.#label = label;
    if (startedAt !== undefined) this.#startedAt = startedAt;

    this.#setPhase('working');
  }

  setWord(word: string | null): void {
    this.#word = word;
    this.paintStatus();
  }

  addText(text: string): void {
    this.steps.fold();
    this.thinking.endPass();
    this.#text += text;
    this.answer.showPlain(this.#text);
    this.setWord(null);
  }

  noteSources({ sources, message }: RagContext): void {
    this.#sources = sources;
    if (this.hasText) return;

    const withoutSources = message ? RUN_TEXT.withoutNotes : RUN_TEXT.searchingNotes;
    this.setWord(sources.length > 0 ? RUN_TEXT.usingSources(sources.length) : withoutSources);
  }

  startStep(step: Parameters<RunSteps['start']>[0]): void {
    this.thinking.endPass();
    this.#revealTrace();
    this.setWord(this.steps.start(step));
  }

  /** A notice or an error belongs to this run: it goes above the status line. */
  insertNotice(notice: HTMLElement, { isFailure = false } = {}): void {
    this.steps.fold();

    if (isFailure) {
      this.#setPhase('failed');
      this.paintStatus();
    }

    this.root.insertBefore(notice, this.#status);
  }

  /** Shows the turn's timing; it sits above tool labels and thinking, useful even before the first event. */
  showTrace(trace: TurnTrace): void {
    this.#revealTrace();

    if (!this.#inspector) {
      this.#inspector = new TurnInspector(this.#options.doc);
      this.#trace.prepend(this.#inspector.root);
    }

    this.#inspector.render(trace);
    const counts = turnUsage(trace);
    this.steps.setUsage(activityUsage(counts), usageLabel(counts));
    const context = latestContext(trace);
    if (!context) return;

    this.context.show(context);
    this.#options.onContextUse(context);
  }

  showTimeoutWarning(warning: ApiTimeoutWarning, continueTurn: ContinueWithoutTimeout): void {
    if (this.#timeoutWarning) return;

    this.#timeoutWarning = new TimeoutWarning(this.#options.doc, warning, continueTurn);
    this.root.insertBefore(this.#timeoutWarning.root, this.#status);
  }

  showTimeoutContinued(): void {
    this.#timeoutWarning?.showContinued();
  }

  /** The turn ended. `endedAt` is the event's own time, for a turn drawn again later. */
  finish({ elapsedMs, stopReason = 'end', fast, usage }: TurnEnd, endedAt: number): void {
    if (elapsedMs !== undefined && elapsedMs >= 0) this.#startedAt = Date.now() - elapsedMs;
    else if (Number.isFinite(endedAt) && endedAt >= this.#startedAt) {
      this.#startedAt = Date.now() - (endedAt - this.#startedAt);
    }

    this.answer.showMarkdown(this.#text);
    this.#end(finishedPhase(stopReason));
    this.#showUsage(usage, stopReason);
    this.steps.settle(this.#elapsedMs());
    this.answer.showFooter({
      details: [this.#label, formatElapsedTime(this.#elapsedMs()), stopReason === 'end' ? '' : stopReason],
      text: this.#text,
      isFast: fast === true,
      sources: this.#sources,
    });
  }

  #showUsage(usage: TurnEnd['usage'], stopReason: TurnEnd['stopReason']): void {
    const counts = traceUsage(usage);
    const totals = activityUsage(counts);

    if (totals || (this.#options.inspect && this.#turnId && stopReason === 'end')) {
      this.#revealTrace();
      this.steps.setUsage(totals ?? RUN_TEXT.inspect, usageLabel(counts));
    }
  }

  /** A run without turn.end belongs to a bridge process that no longer exists. */
  interrupt(): void {
    this.#end('stopped');
    this.steps.settle();
    this.answer.showFooter({ details: [this.#label, RUN_TEXT.interrupted], text: RUN_TEXT.emptyAnswer });
  }

  /** Nothing follows this run any more; what it drew stays until the chat is drawn again. */
  detach(): void {
    clearInterval(this.#timer);
  }

  destroy(): void {
    this.detach();
    this.context.close();
    this.#listeners.abort();
  }

  refreshSteps(): void {
    this.steps.update(this.#phase === 'completed' ? this.#elapsedMs() : undefined);
  }

  paintStatus(): void {
    const isRunning = this.#phase === 'working' || this.#phase === 'review';
    if (isRunning) this.#setPhase(this.#options.hasWaitingCard() ? 'review' : 'working');

    const activity = this.#activityText();
    // Seconds ticking up is how you can tell a slow model from a stuck one.
    const summary = isRunning ? `${activity} · ${formatElapsedTime(this.#elapsedMs())}` : activity;
    updateElement(this.#summary, { text: summary });
    // The header is the terminal receipt. A second status line below it only
    // duplicates "Completed · Response ready" and used to expose an old
    // native-model progress notice after the answer arrived.
    updateElement(this.#status, { hidden: !isRunning });
    // This is a polite live region. Do not churn a timer into it every second: screen readers
    // should hear state changes, not an ever-growing queue of elapsed-time announcements.
    const announcement = `${RUN_PHASE_LABEL[this.#phase]}: ${activity}`;
    if (isRunning && this.#status.textContent !== announcement) updateElement(this.#status, { text: announcement });
  }

  /** Keeps the prominent run state and the screen-reader status in sync without exposing reasoning. */
  #activityText(): string {
    switch (this.#phase) {
      case 'review':
        return RUN_TEXT.reviewChange;
      case 'completed':
        return this.hasText ? RUN_TEXT.responseReady : RUN_TEXT.taskComplete;
      case 'failed':
        return RUN_TEXT.taskFailed;
      case 'stopped':
        return RUN_TEXT.taskStopped;
      case 'working':
        return this.#word ?? (this.hasText ? RUN_TEXT.writingResponse : RUN_TEXT.working);
    }
  }

  #elapsedMs(): number {
    return Date.now() - this.#startedAt;
  }

  #end(phase: RunPhase): void {
    this.detach();
    this.root.classList.remove(RUN_CLASS.streaming);
    this.#setPhase(phase);
    this.paintStatus();
  }

  #setPhase(phase: RunPhase): void {
    this.#phase = phase;
    this.root.classList.remove(...Object.values(RUN_PHASE_CLASS));
    this.root.classList.add(RUN_PHASE_CLASS[phase]);
    updateElement(this.root, { dataset: { state: phase } });
    updateElement(this.#state, { text: RUN_PHASE_LABEL[phase] });
  }

  /** Reveal task detail only when an actual milestone is available to inspect. */
  #revealTrace(): void {
    this.root.classList.add(RUN_CLASS.hasTrace);
    this.#head.disabled = false;
  }

  #createHead(): HTMLButtonElement {
    const { doc } = this.#options;
    const head = createButton(doc, {
      className: RUN_CLASS.head,
      title: RUN_TEXT.headTitle,
      // The detail area is created eagerly but remains absent until the run has something useful
      // to show. A blank divider and chevron read like broken UI while the model is still starting.
      disabled: true,
      content: [
        createElement(doc, 'span', { className: RUN_CLASS.marker, attributes: { [DOM_ATTRIBUTE.ariaHidden]: 'true' } }),
        this.#state,
        this.#summary,
        this.steps.count,
        icon(doc, 'chevron', CHAT_ICON_SIZE_PX.chevron),
      ],
      onClick: () => this.#toggle(),
    });
    setAttributes(head, { [DOM_ATTRIBUTE.ariaExpanded]: 'true' });
    return head;
  }

  #toggle(): void {
    this.steps.markTouched();
    const isOpen = this.root.classList.toggle(RUN_CLASS.open);
    setAttributes(this.#head, { [DOM_ATTRIBUTE.ariaExpanded]: String(isOpen) });
    // Opening the outer activity card is an explicit request to inspect it, so summary mode
    // must not leave a second, apparently empty, actions expander behind.
    if (isOpen) this.steps.expand();
  }

  #createRoot(): HTMLElement {
    const { doc } = this.#options;
    const header = createElement(doc, 'header', {
      className: RUN_CLASS.header,
      children: [this.#head, this.context.button],
    });
    const root = createElement(doc, 'section', {
      className: RUN_CLASS.root,
      attributes: { [DOM_ATTRIBUTE.ariaLabel]: RUN_TEXT.activity },
      children: [header, this.#trace, this.slot, this.#status],
    });
    root.classList.add(RUN_CLASS.open);
    root.addEventListener(
      'animationend',
      (event) => {
        if (event.target === root) root.classList.remove(MESSAGE_CLASS.fresh);
      },
      { signal: this.#listeners.signal },
    );
    return root;
  }
}
