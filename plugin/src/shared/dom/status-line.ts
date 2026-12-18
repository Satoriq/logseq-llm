import { classNames } from './class-names.ts';
import { createElement, DOM_ATTRIBUTE } from './element.ts';
import { STATE_CLASS } from './state-classes.ts';

export type StatusTone = 'neutral' | 'good' | 'bad';

/** A short message under a control, with the tone that colors it. */
export type StatusMessage = { text: string; tone: StatusTone };

export function statusLineClassName(tone: StatusTone): string {
  return classNames(STATE_CLASS.hint, { [STATE_CLASS.good]: tone === 'good', [STATE_CLASS.bad]: tone === 'bad' });
}

/** Creates the muted hint line used for explanations and notices; the tone only adds a color class. */
export function createStatusLine(doc: Document, text: string, tone: StatusTone = 'neutral'): HTMLDivElement {
  return createElement(doc, 'div', { className: statusLineClassName(tone), text });
}

/** Keep the indicator beside the service name even when the status text wraps. */
export function serviceHeading(doc: Document, name: string, online?: boolean | null): HTMLElement {
  return createElement(doc, 'strong', {
    text: name,
    children: [
      online !== undefined &&
        createElement(doc, 'span', {
          className: 'lsai-dot',
          dataset: { state: online === null ? 'unknown' : online ? 'online' : 'offline' },
          attributes: { [DOM_ATTRIBUTE.ariaHidden]: 'true' },
        }),
    ],
  });
}
