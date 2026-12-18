import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import type { BridgeEvent } from '../../../../core/src/contracts/bridge-events.ts';
import type { StoredMessage } from '../../../../core/src/contracts/chat-records.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import { isPage } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import { propertyLines } from '../../../../core/src/tools/graph-read-rendering.ts';
import type { ChatStore } from '../../chats/chat-store/index.ts';

/** Steps that bring nothing into a chat but the user's own memories. */
const MEMORY_STEPS: ReadonlySet<string> = new Set(['remember', 'forget', 'read_memory']);

/** Note text, found notes or a file went to the model with this message. An attached page may be its name only. */
function hasOutsideText({ parts, meta }: StoredMessage): boolean {
  const pages = meta?.contextItems ?? [];
  const isAllListed = (meta?.contextUuids ?? []).every((uuid) => pages.some((page) => page.uuid === uuid));
  const hasNotes = !isAllListed || pages.some((page) => page.text) || (meta?.ragSources ?? []).length > 0;
  return hasNotes || parts.some((part) => part.type !== 'text');
}

function attachedUuids(messages: readonly StoredMessage[]): string[] {
  return [...new Set(messages.flatMap((message) => message.meta?.contextUuids ?? []))];
}

/**
 * True while everything in the chat was typed by the user or written by the model: no note text,
 * attachments, web results or other tool steps. Text from outside could ask a model to "remember"
 * something, and a model keeps seeing the earlier messages, so one such step counts for the whole
 * chat. A reply without its stored record of steps counts as unknown, so it isn't trusted either.
 * Pages attached without their text still need areNamesOnly.
 */
export function holdsOnlyTypedText(
  messages: readonly StoredMessage[],
  activities: readonly BridgeEvent[],
  turnId: string,
): boolean {
  if (messages.some(hasOutsideText)) return false;

  const recordedTurns = new Set<string | undefined>();

  for (const event of activities) {
    if (event.type === BRIDGE_EVENT.turnStart) recordedTurns.add(event.turnId);
    if (event.type === BRIDGE_EVENT.toolStart && !MEMORY_STEPS.has(event.data.name)) return false;
  }

  const turnIds = messages.map((message) => message.meta?.turnId);
  return [...turnIds, turnId].every((id) => id !== undefined && recordedTurns.has(id));
}

/** An attached page's name, tags and dates say nothing a note could plant; a property's value can be any text. */
export async function sendsNamesOnly(
  reader: Pick<GraphPort<GNode, PropertyInfo>, 'byUuids'>,
  uuids: readonly string[],
): Promise<boolean> {
  const nodes = await reader.byUuids(uuids);
  return (
    nodes.length === uuids.length &&
    nodes.every((node) => isPage(node) && propertyLines(node, '', new Map()).length === 0)
  );
}

export type MemorySavingOptions = {
  store: Pick<ChatStore, 'messages' | 'activities'>;
  settings: { memoryAuto: () => Promise<boolean> };
  /** For pages attached without their text: whether only their names went along, as none has properties. */
  areNamesOnly: (uuids: readonly string[]) => Promise<boolean>;
};

/** Whether a memory from this reply may be saved without a card. */
export function memorySaving({ store, settings, areNamesOnly }: MemorySavingOptions) {
  return async ({ chatId, turnId }: { chatId?: string; turnId?: string }): Promise<boolean> => {
    if (!chatId || !turnId || !(await settings.memoryAuto())) return false;

    const [messages, activities] = await Promise.all([store.messages(chatId), store.activities(chatId)]);
    if (!holdsOnlyTypedText(messages, activities, turnId)) return false;

    const uuids = attachedUuids(messages);
    return uuids.length === 0 || areNamesOnly(uuids);
  };
}
