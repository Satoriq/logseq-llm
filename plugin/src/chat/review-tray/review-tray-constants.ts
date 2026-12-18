export const REVIEW_TRAY_CLASS = {
  rail: 'lsai-run-rail',
  railTitle: 'lsai-run-rail-title',
  tray: 'lsai-review-tray',
  head: 'lsai-review-head',
  dock: 'lsai-review-dock',
  dockHead: 'lsai-review-dock-head',
  item: 'lsai-review-item',
  risk: 'lsai-review-risk',
  state: 'lsai-review-state',
  text: 'lsai-review-text',
  title: 'lsai-review-title',
  target: 'lsai-review-target',
} as const;

export const REVIEW_TRAY_ICON_SIZE = 14;

/** A tool whose name says it takes something away gets the risk colour. */
export const RISKY_TOOL = /remove|delete/u;

export const REVIEW_TRAY_TEXT = {
  rail: 'Task details',
  head: 'Needs review',
  item: (title: string) => `Review ${title}`,
  /** "1 item needs review" for banned words only, "3 changes need review" otherwise. */
  dockHead: (count: number, isBannedOnly: boolean) => {
    const noun = isBannedOnly ? 'item' : 'change';
    return count === 1 ? `1 ${noun} needs review` : `${count} ${noun}s need review`;
  },
  state: {
    sending: 'Sending',
    applying: 'Applying',
    question: 'Question',
    banned: 'Banned words',
    review: 'Review',
  },
} as const;
