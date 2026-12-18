import { chainOf } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode } from '../../../../core/src/graph/graph-entities.ts';
import { isNoLessRestrictive } from '../../../../core/src/policy/privacy-policy.ts';
import type { Locality } from '../../../../core/src/policy/privacy-policy.ts';
import { visibleTo } from '../privacy/index.ts';
import type { ReviewedWritePorts } from '../reviewed-write/index.ts';
import { ToolInputError } from '../tool-runner/index.ts';

type RenameRequest = { page: GNode; newTitle: string; locality: Locality };

/**
 * A new title can change privacy: a page rule may stop matching it, and a
 * tag page is matched by its title wherever the tag is used. As in the
 * Bridge, every block of the page must be visible and none may become more
 * visible; a privacy tag (or a name that would become one) is user-only.
 */
export async function assertSafeRename(
  { reader, policy }: Pick<ReviewedWritePorts, 'reader' | 'policy'>,
  { page, newTitle, locality }: RenameRequest,
): Promise<void> {
  const collision = await reader.pageByTitle(newTitle);

  if (collision && collision.id !== page.id) {
    throw new ToolInputError(`A page or tag named "${newTitle}" already exists.`);
  }

  if (page.ident?.includes('class/') && [page.title, newTitle].some((title) => policy.tagWrite(title) !== 'normal')) {
    throw new ToolInputError('A privacy tag can only be added to notes; only the user may rename it.');
  }

  const renamed: GNode = { ...page, title: newTitle, name: newTitle.toLowerCase() };
  const afterRename = (node: GNode): GNode => (node.id === page.id ? renamed : node);
  const entries = [
    { node: page, chain: [] as GNode[] },
    ...(await reader.pageBlocksWithChains(page.id)).map((node) => ({ node, chain: chainOf(node) })),
  ];

  for (const { node, chain } of entries) {
    const current = policy.evaluate({ node, chain }).visibility;

    if (!visibleTo(current, locality)) {
      throw new ToolInputError('This page contains a block this AI cannot see, so it cannot safely rename the page.');
    }

    const proposed = policy.evaluate({ node: afterRename(node), chain: chain.map(afterRename) }).visibility;

    if (!isNoLessRestrictive(proposed, current)) {
      throw new ToolInputError(
        'This name would make the page or one of its blocks more visible, so only the user may rename it.',
      );
    }
  }
}
