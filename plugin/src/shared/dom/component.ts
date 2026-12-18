/** Base lifecycle for DOM components that may be rebuilt while their panel stays mounted. */
export abstract class Component {
  readonly root: HTMLElement;
  #controller = new AbortController();

  protected constructor(root: HTMLElement) {
    this.root = root;
  }

  protected get signal(): AbortSignal {
    return this.#controller.signal;
  }

  destroy(): void {
    this.#controller.abort();
  }
}
