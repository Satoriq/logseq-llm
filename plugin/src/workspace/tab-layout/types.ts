import type { ChatOptions } from '../../contracts/plugin-contracts';

export type Zone = 'left' | 'right' | 'top' | 'bottom' | 'center';
/** One chat in one place. Its model is its own, so each tab can use a different one. */
export type Tab = {
  id: string;
  chatId: string | null;
  /** Absent remains the durable Bridge default; Plugin is an explicit beta route. */
  engine?: 'plugin';
  provider?: string;
  model?: string;
  effort?: string;
  options?: ChatOptions;
};
export type Group = { kind: 'group'; id: string; tabs: Tab[]; active: string };
/** `ratio` is the first child's share of the space. */
export type Split = { kind: 'split'; dir: 'row' | 'col'; ratio: number; a: LayoutNode; b: LayoutNode };
export type LayoutNode = Group | Split;
