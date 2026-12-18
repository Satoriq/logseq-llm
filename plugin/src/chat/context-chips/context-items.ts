import type { ContextItem, ContextPreferences, SidebarPage } from '../../contracts/plugin-contracts.ts';

export type ContextSources = {
  preferences: ContextPreferences;
  /** The page or block open on the left, if any. */
  pageUuid: string | null;
  sidebarPages: readonly SidebarPage[];
  pinnedUuids: Iterable<string>;
};

/**
 * What a message carries as context: the left page and the right sidebar as your Context choices
 * say, and every pinned block in full. A uuid that appears twice gets the union of what each asked.
 */
export function contextItems({ preferences, pageUuid, sidebarPages, pinnedUuids }: ContextSources): ContextItem[] {
  const items = new Map<string, ContextItem>();

  const add = (uuid: string, metadata: boolean, text: boolean): void => {
    if ((!metadata && !text) || uuid === '') return;

    const key = uuid.toLowerCase();
    const prior = items.get(key);
    items.set(key, { uuid: key, metadata: prior?.metadata === true || metadata, text: prior?.text === true || text });
  };

  if (pageUuid !== null) add(pageUuid, preferences.leftMetadata, preferences.leftText);

  for (const page of sidebarPages) {
    if (preferences.rightCollapsed || !page.collapsed) add(page.uuid, preferences.rightMetadata, preferences.rightText);
  }

  // Pinned blocks stay deliberate full context, whatever the page choices are.
  for (const uuid of pinnedUuids) add(uuid, true, true);
  return [...items.values()];
}

/** Context is on when the next message would carry any page. */
export function isContextOn(preferences: ContextPreferences, hasPage: boolean): boolean {
  return (
    (hasPage && (preferences.leftMetadata || preferences.leftText)) ||
    preferences.rightMetadata ||
    preferences.rightText
  );
}
