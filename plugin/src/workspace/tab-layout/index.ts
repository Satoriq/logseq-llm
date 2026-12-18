/**
 * The panel's tabs and splits, as plain data. A group is a row of tabs showing one of them; a
 * split shares its space between two children. No DOM here, so it's tested on its own.
 */

import { isRecord } from '../../../../core/src/shared/guards.ts';
import type { Group, LayoutNode, Split, Tab, Zone } from './types';

export type { Group, LayoutNode, Split, Tab, Zone } from './types';

const BASE_36 = 36;
/** Skips the "0." of a random fraction and keeps six characters. */
const RANDOM_ID_RANGE = { start: 2, end: 8 } as const;
const SPLIT_RATIO = { min: 0.15, max: 0.85 } as const;
/** Closer to an edge than this share of the group, a drop splits it. */
const SPLIT_ZONE_SHARE = 0.25;

const HALF = 0.5;

/** Browser-local id for a new tab, group, or related panel element. */
export function createTabLayoutId(): string {
  return `${Date.now().toString(BASE_36)}${Math.random().toString(BASE_36).slice(RANDOM_ID_RANGE.start, RANDOM_ID_RANGE.end)}`;
}

/** Neither side can be dragged out of reach. */
export function clampRatio(ratio: number): number {
  return Math.min(SPLIT_RATIO.max, Math.max(SPLIT_RATIO.min, ratio));
}

export function newGroup(id: string, tab: Tab): Group {
  return { kind: 'group', id, tabs: [tab], active: tab.id };
}

/** Moves a tab to an engine. A new model choice also clears what only suited the previous one. */
export function routeTab(tab: Tab, route: 'bridge' | 'plugin', choice?: { provider: string; model: string }): void {
  Object.assign(tab, { engine: route === 'plugin' ? route : undefined } satisfies Partial<Tab>);
  if (!choice) return;

  const { provider, model } = choice;
  Object.assign(tab, {
    provider,
    model,
    effort: undefined,
    options: tab.options?.instructions ? { instructions: tab.options.instructions } : undefined,
  } satisfies Partial<Tab>);
}

export function allGroups(node: LayoutNode): Group[] {
  return node.kind === 'group' ? [node] : [...allGroups(node.a), ...allGroups(node.b)];
}

export function allTabs(node: LayoutNode): Tab[] {
  return allGroups(node).flatMap((group) => group.tabs);
}

export function groupOf(root: LayoutNode, tabId: string): Group | null {
  return allGroups(root).find((group) => group.tabs.some((tab) => tab.id === tabId)) ?? null;
}

/** Changes one group. Returning null removes it, and the other side of its split takes the space. */
function mapGroup(
  node: LayoutNode,
  groupId: string,
  transformGroup: (group: Group) => LayoutNode | null,
): LayoutNode | null {
  if (node.kind === 'group') return node.id === groupId ? transformGroup(node) : node;

  const firstChild = mapGroup(node.a, groupId, transformGroup);
  const secondChild = mapGroup(node.b, groupId, transformGroup);
  if (!firstChild) return secondChild;
  if (!secondChild) return firstChild;

  return { ...node, a: firstChild, b: secondChild };
}

export function addTab(root: LayoutNode, groupId: string, tab: Tab): LayoutNode {
  return mapGroup(root, groupId, (group) => ({ ...group, tabs: [...group.tabs, tab], active: tab.id })) as LayoutNode;
}

export function activateTab(root: LayoutNode, tabId: string): LayoutNode {
  const group = groupOf(root, tabId);
  return group ? (mapGroup(root, group.id, (targetGroup) => ({ ...targetGroup, active: tabId })) as LayoutNode) : root;
}

/** Null when that was the last tab of all. */
export function closeTab(root: LayoutNode, tabId: string): LayoutNode | null {
  const group = groupOf(root, tabId);
  if (!group) return root;

  return mapGroup(root, group.id, (targetGroup) => {
    const removedTabIndex = targetGroup.tabs.findIndex((tab) => tab.id === tabId);
    const remainingTabs = targetGroup.tabs.filter((tab) => tab.id !== tabId);
    const nextTab = remainingTabs[Math.min(removedTabIndex, remainingTabs.length - 1)];
    if (!nextTab) return null;

    return {
      ...targetGroup,
      tabs: remainingTabs,
      active: targetGroup.active === tabId ? nextTab.id : targetGroup.active,
    };
  });
}

/** Sets a split's share. `path` walks down from the root: 'a' or 'b' at each split, '' for the root. */
export function setRatio(node: LayoutNode, path: string, ratio: number): LayoutNode {
  if (node.kind !== 'split') return node;
  if (path === '') return { ...node, ratio: clampRatio(ratio) };

  const remainingPath = path.slice(1);
  return path[0] === 'a'
    ? { ...node, a: setRatio(node.a, remainingPath, ratio) }
    : { ...node, b: setRatio(node.b, remainingPath, ratio) };
}

export type TabMove = { targetId: string; zone: Zone; newGroupId: string; index?: number };

/** Puts the tab into the group at `index` (default: the end) and makes it active. */
function placeTab(group: Group, tab: Tab, index: number | undefined): Group {
  const tabs = group.tabs.filter((candidateTab) => candidateTab.id !== tab.id);
  tabs.splice(Math.min(index ?? tabs.length, tabs.length), 0, tab);
  return { ...group, tabs, active: tab.id };
}

function splitGroup(group: Group, addedGroup: Group, zone: Exclude<Zone, 'center'>): Split {
  const isAddedFirst = zone === 'left' || zone === 'top';
  return {
    kind: 'split',
    dir: zone === 'left' || zone === 'right' ? 'row' : 'col',
    ratio: HALF,
    a: isAddedFirst ? addedGroup : group,
    b: isAddedFirst ? group : addedGroup,
  };
}

/** Center joins the target's tabs, at `index` if given. An edge splits the target and takes that half. */
export function moveTab(root: LayoutNode, tabId: string, move: TabMove): LayoutNode {
  const { targetId, zone, newGroupId, index } = move;
  const sourceGroup = groupOf(root, tabId);
  const tab = sourceGroup?.tabs.find((candidateTab) => candidateTab.id === tabId);
  const targetGroup = allGroups(root).find((group) => group.id === targetId);
  if (!sourceGroup || !tab || !targetGroup) return root;

  if (zone === 'center') {
    const remaining = sourceGroup.id === targetGroup.id ? root : (closeTab(root, tabId) as LayoutNode);
    return mapGroup(remaining, targetGroup.id, (group) => placeTab(group, tab, index)) as LayoutNode;
  }

  // A group's only tab has nothing to split away from.
  if (sourceGroup.id === targetGroup.id && sourceGroup.tabs.length === 1) return root;

  return mapGroup(closeTab(root, tabId) as LayoutNode, targetGroup.id, (group) =>
    splitGroup(group, newGroup(newGroupId, tab), zone),
  ) as LayoutNode;
}

/** Which part of a group the pointer is over: the middle half joins it, the rest splits it. */
export function zoneAt(
  bounds: { left: number; top: number; width: number; height: number },
  x: number,
  y: number,
): Zone {
  const horizontalFraction = (x - bounds.left) / bounds.width;
  const verticalFraction = (y - bounds.top) / bounds.height;
  const edgeDistances: [Zone, number][] = [
    ['left', horizontalFraction],
    ['right', 1 - horizontalFraction],
    ['top', verticalFraction],
    ['bottom', 1 - verticalFraction],
  ];
  const [zone, distance] = edgeDistances.reduce((closestEdge, edge) => (edge[1] < closestEdge[1] ? edge : closestEdge));
  return distance < SPLIT_ZONE_SHARE ? zone : 'center';
}

function isNonEmptyText(candidate: unknown): candidate is string {
  return typeof candidate === 'string' && candidate !== '';
}

function nonEmptyTexts<Key extends string>(fields: Record<Key, unknown>): Partial<Record<Key, string>> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => isNonEmptyText(value))) as Partial<
    Record<Key, string>
  >;
}

function cleanTab(value: unknown, seenTabIds: Set<string>): Tab | null {
  const tab = value as Partial<Tab> | null;
  if (typeof tab?.id !== 'string' || seenTabIds.has(tab.id)) return null;

  seenTabIds.add(tab.id);
  const { engine, options } = tab;
  return {
    id: tab.id,
    chatId: isNonEmptyText(tab.chatId) ? tab.chatId : null,
    ...(engine === 'plugin' ? { engine } : {}),
    ...nonEmptyTexts({ provider: tab.provider, model: tab.model, effort: tab.effort }),
    // The bridge checks these with every message, so damage here can't do more than be refused.
    ...(isRecord(options) ? { options } : {}),
  };
}

/** A split that lost one side becomes the other side. */
function cleanSplit({ dir, ratio, a, b }: Partial<Split>, seenTabIds: Set<string>): LayoutNode | null {
  if (dir !== 'row' && dir !== 'col') return null;

  const firstChild = cleanNode(a, seenTabIds);
  const secondChild = cleanNode(b, seenTabIds);
  if (!firstChild || !secondChild) return firstChild ?? secondChild;

  const isUsableRatio = typeof ratio === 'number' && Number.isFinite(ratio);
  return { kind: 'split', dir, ratio: isUsableRatio ? clampRatio(ratio) : HALF, a: firstChild, b: secondChild };
}

function cleanGroup({ id, tabs: rawTabs, active }: Partial<Group>, seenTabIds: Set<string>): Group | null {
  if (typeof id !== 'string' || !Array.isArray(rawTabs)) return null;

  const tabs = rawTabs.map((tab) => cleanTab(tab, seenTabIds)).filter((tab): tab is Tab => tab !== null);
  const firstTab = tabs[0];
  if (!firstTab) return null;

  const activeTab = tabs.find((tab) => tab.id === active) ?? firstTab;
  return { kind: 'group', id, tabs, active: activeTab.id };
}

function cleanNode(value: unknown, seenTabIds: Set<string>): LayoutNode | null {
  const node = value as (Partial<Group> & Partial<Split>) | null;
  if (node?.kind === 'split') return cleanSplit(node, seenTabIds);

  return node?.kind === 'group' ? cleanGroup(node, seenTabIds) : null;
}

/** What was saved, or null if it can't be used. Anything damaged is dropped rather than trusted. */
export function parseLayout(text: string): LayoutNode | null {
  try {
    return cleanNode(JSON.parse(text), new Set());
  } catch {
    return null;
  }
}
