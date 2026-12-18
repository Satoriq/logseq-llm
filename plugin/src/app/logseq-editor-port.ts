import type { BlockEntity } from '@logseq/libs/dist/LSPlugin';
import { displayText } from '../../../core/src/shared/text-format.ts';
import type { EditorPort, SidebarPage } from '../contracts/plugin-contracts.ts';
import { blockTitle } from './logseq-entity-utils.ts';
import { rightSidebarPageCandidates } from './right-sidebar-pages.ts';

type LogseqPage = Record<string, unknown> & { uuid?: string };

/**
 * The bridge checked these too, but re-check at the actual SDK boundary so a page replaced
 * while its card was open cannot be renamed by title alone.
 */
async function renamePage(oldTitle: string, newTitle: string, expectedPageUuid: string): Promise<void> {
  const expected = expectedPageUuid.toLowerCase();
  const page = await logseq.Editor.getPage(oldTitle);

  if (!page || page.uuid.toLowerCase() !== expected) {
    throw new Error('The page changed while its rename card was open. Read it again first.');
  }

  const collision = await logseq.Editor.getPage(newTitle);

  if (collision && collision.uuid.toLowerCase() !== expected) {
    throw new Error(`A page named "${newTitle}" now exists. Read it again first.`);
  }

  // Logseq DB 2.0.2 refuses a title here ("Invalid page uuid"); the checked UUID works.
  await logseq.Editor.renamePage(expected, newTitle);
}

async function currentPage(): ReturnType<EditorPort['currentPage']> {
  const page = (await logseq.Editor.getCurrentPage()) as LogseqPage | null;
  if (!page?.uuid) return null;

  // getCurrentPage returns a block when you've zoomed into one.
  return page.page
    ? { uuid: String(page.uuid), title: blockTitle(page as unknown as BlockEntity), kind: 'block' }
    : { uuid: String(page.uuid), title: displayText(page.title ?? page.originalName ?? page.name), kind: 'page' };
}

async function sidebarPage(candidate: { title: string; collapsed: boolean }): Promise<SidebarPage | null> {
  try {
    const page = (await logseq.Editor.getPage(candidate.title)) as LogseqPage | null;
    if (!page?.uuid) return null;

    const title = displayText(page.title ?? page.originalName ?? page.name ?? candidate.title).trim();
    return title === '' ? null : { uuid: String(page.uuid), title, collapsed: candidate.collapsed };
  } catch {
    // A just-closed panel can disappear between the DOM scan and this SDK lookup.
    return null;
  }
}

async function rightSidebarPages(): Promise<SidebarPage[]> {
  const pages = await Promise.all(rightSidebarPageCandidates(parent.document).map(sidebarPage));
  // A page can be represented in more than one native sidebar panel. It is one context source.
  const unique = new Map<string, SidebarPage>();

  for (const page of pages) {
    if (!page) continue;

    const key = page.uuid.toLowerCase();
    const earlier = unique.get(key);
    // If either native panel is open, treat the shared source as open for Include collapsed.
    unique.set(key, earlier ? { ...earlier, collapsed: earlier.collapsed && page.collapsed } : page);
  }

  return [...unique.values()];
}

export const logseqEditor: EditorPort = {
  openPage: (title) => logseq.App.pushState('page', { name: title }),
  openBlock: (uuid) => logseq.App.pushState('page', { name: uuid }),
  renamePage,
  openExternal: (url) => void logseq.App.openExternalLink(url),
  openPluginSettings: () => logseq.showSettingsUI(),
  currentPage,
  rightSidebarPages,
};
