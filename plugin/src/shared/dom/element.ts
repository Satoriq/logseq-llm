export type AttributeValue = string | number | boolean | null | undefined;

export const DOM_ATTRIBUTE = {
  type: 'type',
  role: 'role',
  ariaLabel: 'aria-label',
  ariaPressed: 'aria-pressed',
  ariaSelected: 'aria-selected',
  ariaControls: 'aria-controls',
  ariaLabelledBy: 'aria-labelledby',
  ariaDescribedBy: 'aria-describedby',
  ariaHasPopup: 'aria-haspopup',
  ariaModal: 'aria-modal',
  ariaExpanded: 'aria-expanded',
  ariaChecked: 'aria-checked',
  ariaLive: 'aria-live',
  ariaBusy: 'aria-busy',
  ariaHidden: 'aria-hidden',
  ariaValueMin: 'aria-valuemin',
  ariaValueMax: 'aria-valuemax',
  ariaValueNow: 'aria-valuenow',
  disabled: 'disabled',
  placeholder: 'placeholder',
  spellcheck: 'spellcheck',
  autocomplete: 'autocomplete',
  htmlFor: 'for',
  rows: 'rows',
  value: 'value',
} as const;

export type ElementChildren = readonly (Node | null | false | undefined)[];

export type ElementProperties = {
  className?: string;
  text?: string;
  id?: string;
  title?: string;
  hidden?: boolean;
  tabIndex?: number;
  dataset?: Readonly<Record<string, string>>;
};

export type ElementOptions = ElementProperties & {
  attributes?: Readonly<Record<string, AttributeValue>>;
  children?: ElementChildren;
};

function assertSafeAttributeName(name: string): void {
  const normalizedName = name.toLowerCase();
  if (normalizedName === 'style' || normalizedName.startsWith('on')) throw new Error(`Unsafe attribute: ${name}`);
}

function setAttribute(element: Element, name: string, value: AttributeValue): void {
  assertSafeAttributeName(name);

  if (value === false || value === null || value === undefined) {
    element.removeAttribute(name);
    return;
  }

  element.setAttribute(name, value === true ? '' : String(value));
}

/** Assigns only inert attributes. Event handlers and inline styles stay out of the DOM API. */
export function setAttributes(element: Element, attributes: Readonly<Record<string, AttributeValue>>): void {
  for (const [name, value] of Object.entries(attributes)) setAttribute(element, name, value);
}

function setDataset(element: HTMLElement, dataset: ElementOptions['dataset']): void {
  if (!dataset) return;

  const target = element;
  for (const [name, value] of Object.entries(dataset)) target.dataset[name] = value;
}

/** Sets the given properties of an existing element and leaves the others alone. */
export function updateElement(element: HTMLElement, options: ElementProperties): void {
  const target = element;
  if (options.className !== undefined) target.className = options.className;
  if (options.text !== undefined) target.textContent = options.text;
  if (options.id !== undefined) target.id = options.id;
  if (options.title !== undefined) target.title = options.title;
  if (options.hidden !== undefined) target.hidden = options.hidden;
  if (options.tabIndex !== undefined) target.tabIndex = options.tabIndex;

  setDataset(element, options.dataset);
}

function appendChildren(element: HTMLElement, children: ElementOptions['children']): void {
  for (const child of children ?? []) {
    if (child) element.append(child);
  }
}

/** Creates an element with text nodes and declarative, non-scriptable attributes only. */
export function createElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  options: ElementOptions = {},
): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tag);
  updateElement(element, options);
  if (options.attributes) setAttributes(element, options.attributes);

  appendChildren(element, options.children);
  return element;
}

/** Replaces an element's children, skipping absent optional ones (null, false, undefined). */
export function setChildren(element: Element, children: ElementChildren): void {
  element.replaceChildren(...children.filter((child): child is Node => Boolean(child)));
}

/**
 * True for any DOM node. The panel's code runs in the plugin iframe but works on Logseq's page, whose nodes are
 * not `instanceof` the iframe's `Node`, so this checks the shape instead.
 */
export function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && typeof (value as Partial<Node>).nodeType === 'number';
}
