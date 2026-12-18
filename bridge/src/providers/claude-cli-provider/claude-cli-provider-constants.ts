import type { Effort, ModelInfo } from '../provider-types.ts';

const ALL_EFFORTS: Effort[] = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'];

/** These aliases follow the installed CLI's current versions. Keep labels version-independent. */
export const CLAUDE_MODELS: ModelInfo[] = [
  { id: 'opus', label: 'Opus', efforts: ALL_EFFORTS },
  { id: 'sonnet', label: 'Sonnet', efforts: ALL_EFFORTS },
  { id: 'haiku', label: 'Haiku', efforts: ALL_EFFORTS },
  { id: 'fable', label: 'Fable', efforts: ALL_EFFORTS },
];
