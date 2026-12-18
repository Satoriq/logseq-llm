import { createButton } from '../../shared/dom/buttons.ts';
import { createElement } from '../../shared/dom/element.ts';
import { icon } from '../../shared/icon-library/index.ts';
import { PANEL_CLASS, PANEL_ICON_SIZE_PX, PANEL_TEXT } from './panel-shell-constants.ts';

export type PanelHeadOptions = {
  /** What's wrong, between the buttons. */
  alert: HTMLElement;
  onToggleSidebar: () => void;
  onNewChat: () => void;
  onClose: () => void;
};

/** The panel's top bar. */
export function createPanelHead(doc: Document, options: PanelHeadOptions): HTMLElement {
  const toggle = createButton(doc, {
    className: PANEL_CLASS.sidebarToggle,
    title: PANEL_TEXT.toggleSidebar,
    icon: icon(doc, 'sidebar', PANEL_ICON_SIZE_PX),
    onClick: options.onToggleSidebar,
  });
  const newChat = createButton(doc, {
    className: PANEL_CLASS.newChatButton,
    title: PANEL_TEXT.newChat,
    icon: icon(doc, 'plus', PANEL_ICON_SIZE_PX),
    onClick: options.onNewChat,
  });
  const close = createButton(doc, {
    className: PANEL_CLASS.closeButton,
    title: PANEL_TEXT.close,
    icon: icon(doc, 'close', PANEL_ICON_SIZE_PX),
    onClick: options.onClose,
  });
  return createElement(doc, 'div', { className: PANEL_CLASS.head, children: [toggle, newChat, options.alert, close] });
}
