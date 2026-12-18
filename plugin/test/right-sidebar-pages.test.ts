import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RIGHT_SIDEBAR_HEADER_SELECTOR,
  RIGHT_SIDEBAR_PAGE_SELECTOR,
  RIGHT_SIDEBAR_SELECTOR,
  RIGHT_SIDEBAR_TITLE_SELECTOR,
  rightSidebarPageCandidates,
} from '../src/app/right-sidebar-pages.ts';

function sidebarItem(title: string, options: { collapsed?: boolean; expanded?: 'true' | 'false' } = {}): HTMLElement {
  const toggle = { getAttribute: (name: string) => (name === 'aria-expanded' ? (options.expanded ?? null) : null) };
  const titleNode = { textContent: title };
  const header = {
    querySelector: (selector: string) => {
      if (selector === RIGHT_SIDEBAR_TITLE_SELECTOR) return titleNode;
      if (selector === 'button[aria-expanded]') return toggle;
      return null;
    },
  };
  return {
    classList: { contains: (name: string) => name === 'collapsed' && options.collapsed === true },
    querySelector: (selector: string) => (selector === RIGHT_SIDEBAR_HEADER_SELECTOR ? header : null),
  } as unknown as HTMLElement;
}

test('right-sidebar page candidates use Logseq page headers and recognise collapsed panels', () => {
  const first = sidebarItem('  Open page  ', { expanded: 'true' });
  const second = sidebarItem('Closed page', { expanded: 'false' });
  const third = sidebarItem('Transitioning page', { collapsed: true, expanded: 'true' });
  const empty = sidebarItem('   ', { expanded: 'true' });
  const document = {
    querySelector: (selector: string) => (selector === RIGHT_SIDEBAR_SELECTOR ? {} : null),
    querySelectorAll: (selector: string) => {
      assert.equal(selector, RIGHT_SIDEBAR_PAGE_SELECTOR);
      return [first, second, third, empty];
    },
  } as unknown as Document;

  assert.deepEqual(rightSidebarPageCandidates(document), [
    { title: 'Open page', collapsed: false },
    { title: 'Closed page', collapsed: true },
    { title: 'Transitioning page', collapsed: true },
  ]);
});

test('right-sidebar page candidates do not inspect the page when its native host is absent', () => {
  const document = {
    querySelector: () => null,
    querySelectorAll: () => {
      throw new Error('should not inspect a missing sidebar');
    },
  } as unknown as Document;
  assert.deepEqual(rightSidebarPageCandidates(document), []);
});
