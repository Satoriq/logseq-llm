import { createElement, DOM_ATTRIBUTE, type ElementChildren } from './element.ts';

/**
 * A text button may go without a tooltip; an icon-only button's title is also its accessible name.
 * A button with `content` (a heading with a count, say) is named by that visible content instead.
 */
type ButtonContent =
  | { label: string; title?: string; icon?: Node; content?: undefined }
  | { label?: undefined; title: string; icon?: Node; content?: undefined }
  | { label?: undefined; title: string; icon?: undefined; content: ElementChildren };

export type ButtonOptions = ButtonContent & {
  className: string;
  signal?: AbortSignal;
  disabled?: boolean;
  pressed?: boolean;
  /** For a button inside a clickable container, such as a remove button on a pill. */
  stopsPropagation?: boolean;
  onClick: () => void;
};

/** Creates a semantic button; icon-only buttons inherit their accessible name from the title. */
export function createButton(doc: Document, options: ButtonOptions): HTMLButtonElement {
  const button = createElement(doc, 'button', {
    className: options.className,
    text: options.label,
    title: options.title,
    attributes: {
      [DOM_ATTRIBUTE.type]: 'button',
      [DOM_ATTRIBUTE.ariaLabel]:
        options.label === undefined && options.content === undefined ? options.title : undefined,
      [DOM_ATTRIBUTE.ariaPressed]: options.pressed === undefined ? undefined : String(options.pressed),
    },
    children: options.content ?? (options.icon ? [options.icon] : []),
  });
  button.disabled = options.disabled ?? false;
  button.addEventListener(
    'click',
    (event) => {
      event.preventDefault();
      if (options.stopsPropagation === true) event.stopPropagation();

      options.onClick();
    },
    options.signal ? { signal: options.signal } : undefined,
  );
  return button;
}

export type ButtonConfirmationOptions = { label: string; restoreLabel: string; durationMs: number };

/** Briefly shows a confirmation such as "Copied" on a text button, then restores its label. */
export function flashButtonLabel(button: HTMLButtonElement, options: ButtonConfirmationOptions): void {
  const target = button;
  target.textContent = options.label;
  setTimeout(() => {
    target.textContent = options.restoreLabel;
  }, options.durationMs);
}
