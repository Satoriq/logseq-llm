import type { ShareState } from '../../contracts/plugin-contracts.ts';

export const SHARE_CLASS = {
  root: 'lsai-share',
  text: 'lsai-share-text',
  actions: 'lsai-actions',
  no: 'lsai-btn2',
  yes: 'lsai-primary',
} as const;

const privateNote = (unseen: number): string => ` ${unseen === 1 ? 'It' : 'They'} may quote your #private notes.`;
const plural = (count: number): string => (count === 1 ? '' : 's');

export const SHARE_TEXT = {
  /** "Share this chat with Opus? It hasn't seen 3 earlier messages. They may quote your #private notes." */
  question: (name: string, { unseen, local }: Pick<ShareState, 'unseen' | 'local'>) =>
    `Share this chat with ${name}? It hasn't seen ${unseen} earlier message${plural(unseen)}.${local ? privateNote(unseen) : ''}`,
  no: 'No',
  yes: 'Yes',
  noTitle: (name: string) => `Keep the earlier messages from ${name}`,
  yesTitle: (name: string) => `Send the earlier messages to ${name}`,
  saveFailed: (message: string) => `Could not save your answer: ${message}`,
} as const;
