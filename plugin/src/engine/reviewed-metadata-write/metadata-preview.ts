import type { ApprovalPreviewBody } from '../../../../core/src/contracts/approval.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import { formatTag } from '../../../../core/src/tools/graph-write-text.ts';
import type { PropertySet } from './property-changes.ts';
import type { ExistingTag, RequestedTag } from './tag-changes.ts';

export type MetadataTarget = { node: GNode; label: string };

/** One resolved change, the same for every target. */
export type MetadataChange = {
  addedTags: RequestedTag[];
  removedTags: ExistingTag[];
  sets: PropertySet[];
  removals: PropertyInfo[];
};

function includesTitle(titles: readonly string[], title: string): boolean {
  return titles.some((candidate) => candidate.toLowerCase() === title.toLowerCase());
}

function userTags(node: GNode): string[] {
  return node.tags.filter((tag) => !tag.ident?.startsWith('logseq.class/')).map((tag) => tag.title);
}

function tagsAfter(current: readonly string[], change: MetadataChange): string[] {
  const removed = change.removedTags.map((tag) => tag.title);
  const added = change.addedTags.map((tag) => tag.title);
  return [
    ...current.filter((title) => !includesTitle(removed, title)),
    ...added.filter((title) => !includesTitle(current, title)),
  ];
}

function currentValue(node: GNode, info: PropertyInfo): string | undefined {
  return node.properties
    .find((entry) => entry.info.ident === info.ident)
    ?.values.map((value) => value.text)
    .join(', ');
}

/** The tags and the touched properties on one line, or "(none)". */
function describeLine(tags: readonly string[], properties: readonly [PropertyInfo, string | undefined][]): string {
  const shown = properties.flatMap(([info, value]) => (value === undefined ? [] : [`${info.title}:: ${value}`]));
  const line = [tags.map(formatTag).join(' '), ...shown].filter((part) => part !== '').join(' · ');
  return line === '' ? '(none)' : line;
}

function beforeAndAfter(node: GNode, change: MetadataChange): { before: string; after: string } {
  const tags = userTags(node);
  const touched = [...change.sets.map((set) => set.info), ...change.removals];
  return {
    before: describeLine(
      tags,
      touched.map((info) => [info, currentValue(node, info)]),
    ),
    after: describeLine(
      tagsAfter(tags, change),
      change.sets.map((set) => [set.info, set.shown]),
    ),
  };
}

export function metadataPreview(targets: readonly MetadataTarget[], change: MetadataChange): ApprovalPreviewBody {
  const [first, ...others] = targets;
  if (first && others.length === 0) return { kind: 'diff', ...beforeAndAfter(first.node, change) };

  return {
    kind: 'diffs',
    items: targets.map(({ node, label }) => {
      const { before, after } = beforeAndAfter(node, change);
      return { before: `${label}: ${before}`, after: `${label}: ${after}` };
    }),
  };
}
