import type { ToolDef } from '../contracts/tool.ts';
import { listNodesTool, listPagesTool, listTagsTool, listTasksTool, searchTagsTool } from './graph-listing-tools.ts';
import { outlineTools } from './graph-outline-tools.ts';
import { findByPropertyTool, listPropertiesTool, searchPropertiesTool } from './graph-property-tools.ts';
import type { ReadToolDeps } from './graph-read-contracts.ts';

export type { PropertyMode, ReadToolDeps } from './graph-read-contracts.ts';
export { tagSuffix, valueText } from './graph-read-rendering.ts';

/**
 * Read-only graph tools. Every result passes through the privacy filter for the
 * requester's locality before the model sees it:
 * - hidden blocks are dropped together with everything under them;
 * - references to hidden pages/blocks inside visible text become "[hidden]";
 * - a hidden page answers exactly like a page that doesn't exist;
 * - property values that link to hidden pages/blocks become "[hidden]".
 *
 * Properties: the bridge always reads them (the privacy rules need them), but by default the
 * model only sees their names on each block, "(props: priority, deadline)". It asks for values
 * with properties:true, or uses find_by_property / list_properties. Config "readProperties".
 */
export function readTools(dependencies: ReadToolDeps): ToolDef[] {
  return [
    ...outlineTools(dependencies),
    listTasksTool(dependencies),
    listPagesTool(dependencies),
    listTagsTool(dependencies),
    searchTagsTool(dependencies),
    searchPropertiesTool(dependencies),
    listNodesTool(dependencies),
    listPropertiesTool(dependencies),
    findByPropertyTool(dependencies),
  ];
}
