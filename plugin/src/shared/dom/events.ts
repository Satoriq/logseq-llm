export type ListenerOptions = {
  target: EventTarget;
  type: string;
  listener: EventListenerOrEventListenerObject;
  signal: AbortSignal;
};

/** Adds a listener owned by an AbortSignal-backed component lifecycle. */
export function listen(options: ListenerOptions): void {
  options.target.addEventListener(options.type, options.listener, { signal: options.signal });
}
