import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeTab } from '../src/panel/tab-strip/presentation.ts';
import { TAB_STRIP_CLASS, TAB_STRIP_TEXT } from '../src/panel/tab-strip/tab-strip-constants.ts';
import { classNames } from '../src/shared/dom/class-names.ts';
import { setAttributes } from '../src/shared/dom/element.ts';
import { isActivationKey, rovingTargetIndex } from '../src/shared/dom/keyboard.ts';
import type { Tab } from '../src/workspace/tab-layout/index.ts';

const ACTIVE_TAB_ID = 'active-tab';
const OTHER_TAB_ID = 'other-tab';
const TAB_TITLE = 'Review current page';
const ATTRIBUTE_NAME = 'data-state';
const ATTRIBUTE_VALUE = 'ready';
const UNSAFE_ATTRIBUTE_NAME = 'onclick';
const STYLE_ATTRIBUTE_NAME = 'style';

class AttributeTarget {
  readonly values = new Map<string, string>();

  setAttribute(name: string, value: string): void {
    this.values.set(name, value);
  }

  removeAttribute(name: string): void {
    this.values.delete(name);
  }
}

function tab(id: string): Tab {
  return { id, chatId: null };
}

test('classNames keeps the base class and only enabled state classes', () => {
  assert.equal(
    classNames(TAB_STRIP_CLASS.tab, {
      [TAB_STRIP_CLASS.active]: true,
      [TAB_STRIP_CLASS.focused]: false,
    }),
    `${TAB_STRIP_CLASS.tab} ${TAB_STRIP_CLASS.active}`,
  );
});

test('tab presentation describes state and an attention title without changing its label', () => {
  assert.deepEqual(
    describeTab({
      tab: tab(ACTIVE_TAB_ID),
      activeTabId: ACTIVE_TAB_ID,
      focusedTabId: ACTIVE_TAB_ID,
      title: TAB_TITLE,
      isBusy: true,
      needsAttention: true,
    }),
    {
      accessibleTitle: TAB_STRIP_TEXT.waitingForApproval(TAB_TITLE),
      isActive: true,
      isBusy: true,
      isFocused: true,
      needsAttention: true,
      title: TAB_TITLE,
    },
  );
});

test('tab presentation keeps an ordinary tab unselected and unadorned', () => {
  assert.deepEqual(
    describeTab({
      tab: tab(OTHER_TAB_ID),
      activeTabId: ACTIVE_TAB_ID,
      focusedTabId: null,
      title: TAB_TITLE,
      isBusy: false,
      needsAttention: false,
    }),
    {
      accessibleTitle: TAB_TITLE,
      isActive: false,
      isBusy: false,
      isFocused: false,
      needsAttention: false,
      title: TAB_TITLE,
    },
  );
});

test('tab keyboard helpers activate with Enter or Space and wrap arrow navigation on either axis', () => {
  assert.equal(isActivationKey({ key: 'Enter' }), true);
  assert.equal(isActivationKey({ key: ' ' }), true);
  assert.equal(isActivationKey({ key: 'Escape' }), false);
  assert.equal(rovingTargetIndex('Home', { currentIndex: 1, count: 3 }), 0);
  assert.equal(rovingTargetIndex('End', { currentIndex: 1, count: 3 }), 2);
  assert.equal(rovingTargetIndex('ArrowRight', { currentIndex: 2, count: 3 }), 0);
  assert.equal(rovingTargetIndex('ArrowLeft', { currentIndex: 0, count: 3 }), 2);
  assert.equal(rovingTargetIndex('ArrowDown', { currentIndex: 2, count: 3, axis: 'vertical' }), 0);
  assert.equal(rovingTargetIndex('ArrowUp', { currentIndex: 0, count: 3, axis: 'vertical' }), 2);
  assert.equal(rovingTargetIndex('Escape', { currentIndex: 0, count: 3 }), null);
});

test('attribute helper omits false values and rejects scriptable or inline-style attributes', () => {
  const target = new AttributeTarget();
  setAttributes(target as unknown as Element, {
    [ATTRIBUTE_NAME]: ATTRIBUTE_VALUE,
    hidden: false,
  });
  assert.deepEqual([...target.values], [[ATTRIBUTE_NAME, ATTRIBUTE_VALUE]]);
  assert.throws(
    () => setAttributes(target as unknown as Element, { [UNSAFE_ATTRIBUTE_NAME]: ATTRIBUTE_VALUE }),
    /Unsafe attribute/,
  );
  assert.throws(
    () => setAttributes(target as unknown as Element, { [STYLE_ATTRIBUTE_NAME]: ATTRIBUTE_VALUE }),
    /Unsafe attribute/,
  );
});
