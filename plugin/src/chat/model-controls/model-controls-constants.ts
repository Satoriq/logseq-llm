import type { AutoApprove } from '../../contracts/plugin-contracts';

export const MODEL_CONTROLS_CLASS = {
  model: 'lsai-pill lsai-model',
  effort: 'lsai-pill lsai-effort',
  engine: 'lsai-pill lsai-engine',
  permission: 'lsai-pill lsai-permission',
  web: 'lsai-round lsai-web',
  fast: 'lsai-round lsai-fast',
  on: 'lsai-on',
  unavailable: 'lsai-unavailable',
} as const;

export const ENGINE_CHEVRON_SIZE = 14;

/** What the approval menu can set. It never grants edit or delete automation; Chat settings can. */
export const REVIEW_EVERY_CHANGE: AutoApprove = { writes: false, edits: false, deletes: false };
export const AUTO_APPROVE_NEW_BLOCKS: AutoApprove = { writes: true, edits: false, deletes: false };

export const MODEL_CONTROLS_TEXT = {
  model: 'Model',
  noModel: 'Choose a model',
  unknownModel: 'This model',
  effort: 'Effort',
  effortPrefix: 'Effort: ',
  engineTitle: 'Engine status and restart controls',
  engine: {
    browserLocal: 'Engine: Browser local',
    ollama: 'Engine: Bridge · Ollama',
    cli: 'Engine: Bridge CLI',
    bridge: 'Engine: Bridge',
  },
  web: {
    title: 'Web search',
    on: (provider: string) =>
      `Web search is on: ${provider} may search the internet for this chat. Click to turn it off.`,
    off: (provider: string) => `Web search is off for this chat. Click to let ${provider} search the internet.`,
    unavailable: (provider: string) => `Web search is unavailable for ${provider} in this bridge.`,
    labelOn: 'Web search on',
    labelOff: 'Web search off',
    labelUnavailable: (provider: string) => `Web search unavailable for ${provider}`,
  },
  fastTitle: 'Fast mode: up to 2.5× faster, paid from your usage credits at higher rates, not from your plan',
  permission: {
    title: 'How changes in this chat are reviewed',
    review: 'Review changes',
    additions: 'New blocks auto',
    all: 'Auto-approve all changes',
    custom: 'Custom auto-approval',
    inherited: (label: string) => `Global: ${label}`,
  },
  permissionMenu: {
    heading: 'Change approval for this chat',
    review: 'Review every change',
    reviewTitle: 'Keep every proposed write, edit and delete on a review card',
    additions: 'Auto-approve new blocks',
    additionsTitle: 'New blocks, tasks and pages can skip review. Edits, moves and deletes always require review.',
    moreHeading: 'More control',
    settings: 'Chat settings…',
    settingsTitle: 'Approval rules, backup model and compacting for this chat',
  },
} as const;
