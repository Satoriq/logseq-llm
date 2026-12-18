const ACTIVATION_KEYS = new Set(['Enter', ' ']);

export type RovingAxis = 'horizontal' | 'vertical';
export type RovingTargetOptions = { currentIndex: number; count: number; axis?: RovingAxis };

export function isActivationKey(event: Pick<KeyboardEvent, 'key'>): boolean {
  return ACTIVATION_KEYS.has(event.key);
}

/** Finds the next roving-tabindex target, wrapping arrows on the requested axis. */
export function rovingTargetIndex(key: string, options: RovingTargetOptions): number | null {
  const { currentIndex, count, axis = 'horizontal' } = options;
  if (count <= 0) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;

  const forwardKey = axis === 'horizontal' ? 'ArrowRight' : 'ArrowDown';
  const backwardKey = axis === 'horizontal' ? 'ArrowLeft' : 'ArrowUp';
  if (key === forwardKey) return (currentIndex + 1) % count;
  if (key === backwardKey) return (currentIndex + count - 1) % count;

  return null;
}
