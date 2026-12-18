import type { BlockEntity } from '@logseq/libs/dist/LSPlugin';

/** Logseq blocks can use either title or content depending on the SDK call. */
export function blockText(block: BlockEntity | null | undefined): string {
  const blockWithTitle = block as (BlockEntity & { title?: string }) | null | undefined;
  return String(blockWithTitle?.title ?? blockWithTitle?.content ?? '');
}

export function blockTitle(block: BlockEntity | null | undefined): string {
  return blockText(block).split('\n')[0] ?? '';
}
