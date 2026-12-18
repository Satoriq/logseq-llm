/**
 * Logseq DB currently renders native right-sidebar pages under this container.  We only use
 * this host DOM to identify what the user has open; graph content always comes from the bridge.
 * Keep the selectors narrow and structural: Tailwind utility classes are not stable API.
 */
export const RIGHT_SIDEBAR_SELECTOR = '#right-sidebar-container';
export const RIGHT_SIDEBAR_PAGE_SELECTOR = '#right-sidebar-container .sidebar-item.item-type-page';
export const RIGHT_SIDEBAR_HEADER_SELECTOR = '.sidebar-item-header';
export const RIGHT_SIDEBAR_TITLE_SELECTOR = '.page-title > span:last-child';

export type RightSidebarPageCandidate = { title: string; collapsed: boolean };

/**
 * `aria-expanded` is preferable to the current `collapsed` class; both are checked so a
 * transition does not accidentally expose a collapsed page.
 */
function isCollapsed(item: HTMLElement, header: HTMLElement | null): boolean {
  const toggle = header?.querySelector<HTMLButtonElement>('button[aria-expanded]');
  return item.classList.contains('collapsed') || toggle?.getAttribute('aria-expanded') === 'false';
}

/** Reads the title and expansion state of each page panel in Logseq's own right sidebar. */
export function rightSidebarPageCandidates(document: Document): RightSidebarPageCandidate[] {
  if (!document.querySelector<HTMLElement>(RIGHT_SIDEBAR_SELECTOR)) return [];

  const items = document.querySelectorAll<HTMLElement>(RIGHT_SIDEBAR_PAGE_SELECTOR);
  return [...items].flatMap((item) => {
    const header = item.querySelector<HTMLElement>(RIGHT_SIDEBAR_HEADER_SELECTOR);
    const title = header?.querySelector<HTMLElement>(RIGHT_SIDEBAR_TITLE_SELECTOR)?.textContent?.trim() ?? '';
    return title === '' ? [] : [{ title, collapsed: isCollapsed(item, header) }];
  });
}
