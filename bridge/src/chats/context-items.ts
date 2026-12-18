import type { ContextItem, MessageMeta } from './chat-store/index.ts';
import { FULL_CONTEXT_VIEW } from './context-items-constants.ts';

/** Old stored turns and older panels attached only UUIDs; they retain their former full view. */
export function contextItemsFor(meta: MessageMeta | undefined): ContextItem[] {
  if (meta?.contextItems) return meta.contextItems;

  return (meta?.contextUuids ?? []).map((uuid) => ({ uuid, ...FULL_CONTEXT_VIEW }));
}
