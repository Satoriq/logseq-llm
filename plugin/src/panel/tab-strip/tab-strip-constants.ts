export const TAB_STRIP_CLASS = {
  tabList: 'lsai-tabs',
  tabItem: 'lsai-tab-item',
  tab: 'lsai-tab',
  label: 'lsai-tab-label',
  closeButton: 'lsai-tab-close',
  newTabButton: 'lsai-tab-new',
  active: 'lsai-on',
  focused: 'lsai-focus',
  busy: 'lsai-busy',
  needsAttention: 'lsai-attn',
  hover: 'lsai-tab-hover',
  dragMark: 'lsai-drop',
  dragGhost: 'lsai-ghost',
  dragging: 'lsai-dragging',
} as const;

export const TAB_STRIP_TEXT = {
  closeTab: 'Close this tab',
  newTab: 'New chat in a new tab',
  waitingForApproval: (title: string): string => `${title} (waiting for your approval)`,
} as const;

export const TAB_STRIP_ICON_SIZE = { close: 12, newTab: 14 } as const;

export function tabElementId(tabId: string): string {
  return `lsai-tab-${tabId}`;
}

export function tabPanelId(tabId: string): string {
  return `lsai-panel-${tabId}`;
}
