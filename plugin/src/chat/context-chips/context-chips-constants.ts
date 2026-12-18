import { PANEL_ROOT_ID } from '../../shared/dom/panel-root-constants.ts';

export const CONTEXT_CHIPS_CLASS = {
  chips: 'lsai-chips',
  slot: 'lsai-under-page',
  button: 'lsai-pill lsai-ctx',
  on: 'lsai-on',
  pinned: 'lsai-pinned',
} as const;

/** The popover mounts in the panel, so it can sit over the whole chat. */
export const PANEL_SELECTOR = `#${PANEL_ROOT_ID}`;

export const CONTEXT_RING_SIZE = 14;
export const PINNED_TITLE_MAX = 40;
export const PERCENT = 100;

export const CONTEXT_CHIPS_TEXT = {
  button: 'Context',
  title: 'Choose current-page and right-sidebar context',
  /** Leads the title once a reply has reported its context use. */
  used: (used: string, window: string, percent: number) =>
    `Context: the last reply used ${used} of ${window} tokens (${percent}%). `,
  pinned: (title: string) => `▦ ${title.slice(0, PINNED_TITLE_MAX) || 'block'}  ×`,
  pinnedTitle: 'Pinned block (click to remove)',
} as const;
