import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContextItem, ContextPreferences, SidebarPage } from '../src/contracts/plugin-contracts.ts';
import { contextItems, isContextOn } from '../src/chat/context-chips/context-items.ts';

const CHOICES: ContextPreferences = {
  leftMetadata: true,
  leftText: false,
  rightMetadata: true,
  rightText: false,
  rightCollapsed: false,
};
const sidePage = (uuid: string, collapsed: boolean): SidebarPage => ({ uuid, title: uuid, collapsed });
const item = (uuid: string, metadata: boolean, wantsText: boolean): ContextItem => ({
  uuid,
  metadata,
  text: wantsText,
});
const sidebar = [sidePage('OPEN', false), sidePage('FOLDED', true)];

test('the left page and open side pages follow your choices; pinned blocks always go in full', () => {
  const items = contextItems({ preferences: CHOICES, pageUuid: 'LEFT', sidebarPages: sidebar, pinnedUuids: ['PIN'] });
  assert.deepEqual(items, [item('left', true, false), item('open', true, false), item('pin', true, true)]);
});

test('a collapsed side page counts only when you include collapsed pages', () => {
  const items = contextItems({
    preferences: { ...CHOICES, rightCollapsed: true },
    pageUuid: null,
    sidebarPages: sidebar,
    pinnedUuids: [],
  });
  assert.deepEqual(
    items.map(({ uuid }) => uuid),
    ['open', 'folded'],
  );
});

test('a page asked for twice gets both asks, and a page asked for nothing is left out', () => {
  const items = contextItems({
    preferences: { ...CHOICES, leftMetadata: false },
    pageUuid: 'SAME',
    sidebarPages: [sidePage('same', false)],
    pinnedUuids: ['Same'],
  });
  assert.deepEqual(items, [item('same', true, true)]);
});

test('the panel leaves the attachment budget to the selected provider', () => {
  const pinned = Array.from({ length: 121 }, (_, index) => `pin-${index}`);
  assert.equal(
    contextItems({ preferences: CHOICES, pageUuid: null, sidebarPages: [], pinnedUuids: pinned }).length,
    pinned.length,
  );
});

test('Context is on when the next message would carry any page', () => {
  const off = { ...CHOICES, rightMetadata: false };
  assert.equal(isContextOn(off, false), false);
  assert.equal(isContextOn(off, true), true);
  assert.equal(isContextOn({ ...off, leftMetadata: false }, true), false);
  assert.equal(isContextOn({ ...off, rightText: true }, false), true);
});
