import type { BridgeEventPayloads } from '../../../../core/src/contracts/bridge-events.ts';
import type { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { classNames } from '../../shared/dom/class-names.ts';
import { setChildren, createElement, DOM_ATTRIBUTE, setAttributes, updateElement } from '../../shared/dom/element.ts';
import { icon } from '../../shared/icon-library/index.ts';
import type { IconName } from '../../shared/icon-library/index.ts';
import { formatElapsedTime, showsAsChange, stepWords } from '../chat-view-utils.ts';
import { CHAT_ICON_SIZE_PX, CHAT_VIEW_CLASS, RUN_CLASS, RUN_TEXT, STEPS_CLASS } from './chat-view-constants.ts';

/** Fixed bridge tool names get a quiet, recognisable symbol; note/model text never chooses SVG. */
const ACTION_ICONS: readonly (readonly [RegExp, IconName])[] = [
  [/^subagent /u, 'chat'],
  [/backlink|link|reference/u, 'link'],
  [/search|find|query|lookup|retrieve/u, 'search'],
  [/read|get|open|page|block/u, 'page'],
  [/list|tree/u, 'list'],
  [/save|export/u, 'save'],
  [/write|edit|update|create|insert/u, 'pencil'],
  [/web|browse/u, 'globe'],
];

type ToolStart = BridgeEventPayloads[typeof BRIDGE_EVENT.toolStart];
type ToolEnd = BridgeEventPayloads[typeof BRIDGE_EVENT.toolEnd];
type Step = { row: HTMLElement; text: HTMLElement; rest: string };

function stepIconName(name: string, verb: string): IconName {
  const action = `${name} ${verb}`.toLowerCase();
  return ACTION_ICONS.find(([pattern]) => pattern.test(action))?.[1] ?? 'bolt';
}

function outcomeText(rest: string, { ok, hiddenCount = 0, summary = 'failed' }: ToolEnd): string {
  if (!ok) return `${rest}: ${summary}`;

  return hiddenCount > 0 ? `${rest}${RUN_TEXT.hiddenByPrivacy(hiddenCount)}` : rest;
}

/** A run's tool actions. They stay open while they are current, then fold to one summary line. */
export class RunSteps {
  readonly root: HTMLElement;
  /** How many actions there were, for the run's header. */
  readonly count: HTMLElement;
  readonly #doc: Document;
  readonly #isDetailed: () => boolean;
  readonly #head: HTMLButtonElement;
  readonly #body: HTMLElement;
  readonly #tokens: HTMLElement;
  readonly #steps = new Map<string, Step>();
  /** Tool actions are the most recent visible activity in this run. */
  #isCurrent = false;
  /** You opened or closed the steps yourself: don't fold them for you. */
  #isTouched = false;
  #usage: string | null = null;
  #elapsedMs?: number;

  setUsage(usage: string | null, exact: string | null): void {
    if (!usage || this.#usage === (exact ?? usage) || (usage === RUN_TEXT.inspect && this.#usage)) return;

    this.#usage = exact ?? usage;
    updateElement(this.#tokens, {
      text: usage,
      hidden: false,
      title: this.#tokens.tagName === 'BUTTON' ? `Inspect turn context · ${RUN_TEXT.usageTitle}` : RUN_TEXT.usageTitle,
    });
    this.update();
  }

  constructor(doc: Document, isDetailed: () => boolean, inspect?: (usage: string) => void) {
    this.#doc = doc;
    this.#isDetailed = isDetailed;
    this.count = createElement(doc, 'span', { className: RUN_CLASS.count });
    this.#tokens = inspect
      ? createButton(doc, {
          className: STEPS_CLASS.tokens,
          title: RUN_TEXT.inspect,
          content: [],
          onClick: () => inspect(this.#usage ?? ''),
        })
      : createElement(doc, 'div', { className: STEPS_CLASS.tokens });
    this.#tokens.hidden = true;
    this.#body = createElement(doc, 'div', { className: STEPS_CLASS.body });
    this.#head = createButton(doc, {
      className: STEPS_CLASS.head,
      title: RUN_TEXT.stepsTitle,
      content: [],
      onClick: () => {
        this.markTouched();
        this.#setExpanded(!this.root.classList.contains(STEPS_CLASS.expanded));
      },
    });
    updateElement(this.#head, { hidden: true });
    setAttributes(this.#head, { [DOM_ATTRIBUTE.ariaExpanded]: 'false' });
    this.root = createElement(doc, 'div', {
      className: STEPS_CLASS.root,
      children: [this.#head, this.#tokens, this.#body],
    });
  }

  markTouched(): void {
    this.#isTouched = true;
  }

  expand(): void {
    this.#setExpanded(true);
  }

  /** Adds a running action. Returns what it does in words. */
  start({ callId, name, label }: ToolStart): string {
    const { verb, rest } = stepWords(label ?? (name || 'working'));
    const stepIcon = icon(this.#doc, stepIconName(name, verb), CHAT_ICON_SIZE_PX.step);
    stepIcon.classList.add(STEPS_CLASS.icon);
    const text = createElement(this.#doc, 'span', { className: STEPS_CLASS.text, text: rest });
    const words = [verb, rest].filter(Boolean).join(' ');
    const row = createElement(this.#doc, 'div', {
      className: classNames(STEPS_CLASS.runningStep, { [STEPS_CLASS.shownAsChange]: showsAsChange(name) }),
      title: words,
      children: [stepIcon, createElement(this.#doc, 'b', { className: STEPS_CLASS.verb, text: verb }), text],
    });
    this.#body.append(row);
    this.#steps.set(callId, { row, text, rest });
    this.#isCurrent = true;
    this.update();
    return words;
  }

  end(result: ToolEnd): void {
    const step = this.#steps.get(result.callId);
    if (!step) return;

    updateElement(step.text, { text: outcomeText(step.rest, result) });
    step.row.classList.remove(STEPS_CLASS.running);
    step.row.classList.add(result.ok ? STEPS_CLASS.succeeded : STEPS_CLASS.failed);
    // One that failed before it got to a card has no other place to say so.
    if (!result.ok) step.row.classList.remove(STEPS_CLASS.shownAsChange);

    this.update();
  }

  /** A thought, card, status, or response supersedes the previously visible actions. */
  fold(): void {
    if (!this.#isCurrent) return;

    this.#isCurrent = false;
    this.#syncVisibility();
  }

  /** The run is over: the actions stay as a one-line receipt, with the time when it finished normally. */
  settle(elapsedMs?: number): void {
    this.#isCurrent = false;
    this.update(elapsedMs);
  }

  update(elapsedMs = this.#elapsedMs): void {
    this.#elapsedMs = elapsedMs;
    const rows = [...this.#body.children].filter((row) => !row.classList.contains(STEPS_CLASS.shownAsChange));
    const failedCount = rows.filter((row) => row.classList.contains(STEPS_CLASS.failed)).length;
    this.root.classList.toggle(STEPS_CLASS.detailed, this.#isDetailed());
    const empty = rows.length === 0;
    const hidden = empty && !this.#usage;
    this.#head.disabled = empty;
    updateElement(this.#head, { hidden });
    updateElement(this.count, { text: rows.length === 0 ? '' : RUN_TEXT.actionCount(rows.length) });
    if (hidden) return;

    const summary =
      [
        elapsedMs === undefined ? '' : RUN_TEXT.activityDuration(formatElapsedTime(elapsedMs)),
        empty ? '' : RUN_TEXT.actionCount(rows.length),
        failedCount === 0 ? '' : RUN_TEXT.failedCount(failedCount),
      ]
        .filter(Boolean)
        .join(' · ') || 'Activity';
    setChildren(this.#head, [
      createElement(this.#doc, 'span', { text: summary }),
      !empty && icon(this.#doc, 'chevron', CHAT_ICON_SIZE_PX.chevron),
    ]);
    this.#syncVisibility();
  }

  /** Keeps the actions you are watching open, then folds them as soon as work moves on. */
  #syncVisibility(): void {
    if (this.#isDetailed()) this.#setExpanded(true);
    else if (!this.#isTouched) this.#setExpanded(this.#isCurrent);
  }

  #setExpanded(isExpanded: boolean): void {
    this.root.classList.toggle(STEPS_CLASS.expanded, isExpanded);
    this.root.classList.toggle(CHAT_VIEW_CLASS.collapsed, !isExpanded);
    setAttributes(this.#head, { [DOM_ATTRIBUTE.ariaExpanded]: String(isExpanded) });
  }
}
