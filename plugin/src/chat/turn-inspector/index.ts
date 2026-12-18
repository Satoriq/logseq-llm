import { createButton } from '../../shared/dom/buttons.ts';
import { Component } from '../../shared/dom/component.ts';
import { setChildren, createElement, DOM_ATTRIBUTE, setAttributes } from '../../shared/dom/element.ts';
import { icon } from '../../shared/icon-library/index';
import type { TurnTrace, TurnTraceStep } from '../../contracts/plugin-contracts';
import {
  contextPercent,
  fullNumber,
  inspectorSummary,
  latestContext,
  operationLabel,
  stepDetails,
  traceDuration,
} from './trace-labels.ts';
import {
  TURN_INSPECTOR_CLASS,
  TURN_INSPECTOR_ICON_SIZE,
  TURN_INSPECTOR_TEXT,
  traceStatusClass,
} from './turn-inspector-constants.ts';

export { compactTokenLabel, fullNumber, latestContext } from './trace-labels.ts';

const CLASS = TURN_INSPECTOR_CLASS;
const TEXT = TURN_INSPECTOR_TEXT;

/**
 * A compact, content-free explanation of where a turn spent its time: a one-line summary that
 * opens to the context meter and a timeline of steps. A trace holds identifiers and numbers only.
 */
export class TurnInspector extends Component {
  readonly #doc: Document;
  #trace: TurnTrace | null = null;
  #isOpen = false;

  constructor(doc: Document) {
    super(
      createElement(doc, 'section', {
        className: CLASS.root,
        attributes: { [DOM_ATTRIBUTE.ariaLabel]: TEXT.title },
      }),
    );
    this.#doc = doc;
  }

  /** Shows the latest trace of the turn; the inspector stays open or folded as you left it. */
  render(trace: TurnTrace): void {
    this.#trace = trace;
    this.root.classList.toggle(CLASS.open, this.#isOpen);
    // Folded, only the header shows; the context chip above the run still carries the number.
    const details = this.#isOpen ? [this.#contextMeter(trace), this.#createTimeline(trace)] : [];
    setChildren(this.root, [this.#createHeader(trace), ...details]);
  }

  #toggleDetails(): void {
    this.#isOpen = !this.#isOpen;
    if (this.#trace) this.render(this.#trace);
  }

  #createHeader(trace: TurnTrace): HTMLButtonElement {
    const doc = this.#doc;
    const header = createButton(doc, {
      className: CLASS.head,
      title: TEXT.toggleTitle,
      content: [
        createElement(doc, 'strong', { className: CLASS.title, text: TEXT.title }),
        createElement(doc, 'span', { className: CLASS.summary, text: inspectorSummary(trace) }),
        icon(doc, 'chevron', TURN_INSPECTOR_ICON_SIZE),
      ],
      signal: this.signal,
      onClick: () => this.#toggleDetails(),
    });
    setAttributes(header, { [DOM_ATTRIBUTE.ariaExpanded]: String(this.#isOpen) });
    return header;
  }

  #contextMeter(trace: TurnTrace): HTMLElement | null {
    const context = latestContext(trace);
    if (!context) return null;

    const doc = this.#doc;
    const percent = contextPercent(context);
    const fill = createElement(doc, 'span', { className: CLASS.fill });
    fill.style.width = `${percent}%`;
    const meter = createElement(doc, 'span', {
      className: CLASS.meter,
      attributes: {
        [DOM_ATTRIBUTE.role]: 'meter',
        [DOM_ATTRIBUTE.ariaLabel]: TEXT.meterLabel,
        [DOM_ATTRIBUTE.ariaValueMin]: '0',
        [DOM_ATTRIBUTE.ariaValueMax]: String(context.window),
        [DOM_ATTRIBUTE.ariaValueNow]: String(context.used),
      },
      children: [fill],
    });
    const label = TEXT.context(fullNumber(context.used), fullNumber(context.window), percent);
    return createElement(doc, 'div', {
      className: CLASS.context,
      children: [createElement(doc, 'span', { className: CLASS.contextLabel, text: label }), meter],
    });
  }

  #createTimeline(trace: TurnTrace): HTMLElement {
    return createElement(this.#doc, 'ol', {
      className: CLASS.timeline,
      children: trace.steps.map((step) => this.#timelineRow(step, Math.max(0, step.startedAt - trace.startedAt))),
    });
  }

  #timelineRow(step: TurnTraceStep, offset: number): HTMLElement {
    const doc = this.#doc;
    const details = stepDetails(step);
    const top = createElement(doc, 'span', {
      className: CLASS.top,
      children: [
        createElement(doc, 'span', { className: CLASS.operation, text: operationLabel(step) }),
        createElement(doc, 'span', { className: CLASS.duration, text: traceDuration(step.durationMs) }),
      ],
    });
    return createElement(doc, 'li', {
      className: `${CLASS.row} ${traceStatusClass(step.status)}`,
      children: [
        createElement(doc, 'span', { className: CLASS.marker, attributes: { [DOM_ATTRIBUTE.ariaHidden]: 'true' } }),
        createElement(doc, 'span', { className: CLASS.at, text: TEXT.offset(traceDuration(offset)) }),
        createElement(doc, 'span', {
          className: CLASS.body,
          children: [top, details ? createElement(doc, 'span', { className: CLASS.details, text: details }) : null],
        }),
      ],
    });
  }
}
