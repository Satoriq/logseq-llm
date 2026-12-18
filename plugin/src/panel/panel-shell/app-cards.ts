import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import { ChangeCards } from '../../chat/approval-cards/index.ts';
import type { BridgeEvent } from '../../contracts/plugin-contracts.ts';
import { createElement } from '../../shared/dom/element.ts';
import type { BridgeClient } from '../../transport/bridge-client/index.ts';
import { PANEL_CLASS, PANEL_TEXT } from './panel-shell-constants.ts';

/** How long a finished card from a connected app stays in view unless dismissed with its ×. */
const APP_CARD_KEPT_MS = 60_000;

/** Cards from connected apps, in their own place: they belong to no chat. */
export class AppCards {
  readonly root: HTMLElement;
  readonly #changes: ChangeCards;

  constructor(doc: Document, bridge: BridgeClient | null) {
    const root = createElement(doc, 'div', { className: PANEL_CLASS.apps });
    this.root = root;
    this.#changes = new ChangeCards({
      doc,
      bridge: () => bridge,
      onChange: () => {
        root.scrollTop = root.scrollHeight;
      },
      applyAllHint: PANEL_TEXT.autoApplyApp,
      dismissFinished: true,
    });
  }

  draw(event: BridgeEvent): void {
    this.#changes.onEvent(event, () => this.root);
    if (event.type !== BRIDGE_EVENT.approvalResolved) return;

    // These cards belong to no chat, so a finished one leaves. One from the backlog goes at once.
    const { id } = event.data;
    const isOld = Date.now() - event.ts > APP_CARD_KEPT_MS;
    setTimeout(() => this.#changes.removeFinished(id), isOld ? 0 : APP_CARD_KEPT_MS);
  }

  clear(): void {
    this.#changes.clear();
  }
}
