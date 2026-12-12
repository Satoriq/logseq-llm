import type { PropEntry } from '../graph/graph-entities.ts';
import { GraphError } from '../graph/graph-query.ts';

const SAFE_IDENT_RE = /^[A-Za-z0-9.*+!_?<>=-]+\/[A-Za-z0-9.*+!_?<>=-]+$/;

/** Only idents read from the graph get here; this is a second guard before they go into EDN. */
export function ednKeyword(ident: string): string {
  if (!SAFE_IDENT_RE.test(ident)) throw new GraphError('bad-property', 'unsafe property ident');
  return `:${ident}`;
}

/** A property value as the user sees it on an approval card. */
export function cardValue(propertyEntry: PropEntry): string {
  return propertyEntry.values
    .map((propertyValue) =>
      propertyValue.target?.isPage && propertyValue.target.title === propertyValue.text
        ? `[[${propertyValue.text}]]`
        : propertyValue.target && !propertyValue.target.isPage && propertyValue.target.uuid
          ? `((${propertyValue.target.uuid}))`
          : propertyValue.text,
    )
    .join(', ');
}
