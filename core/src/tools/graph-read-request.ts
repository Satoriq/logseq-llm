import type { GNode } from '../graph/graph-entities.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../contracts/tool.ts';
import { displayText } from '../shared/text-format.ts';
import { MAX_QUOTED_TEXT_CHARS } from '../shared/text-limits.ts';
import type { PropertyView, ReadToolDeps } from './graph-read-contracts.ts';
import { GraphReadCollector, clipText } from './graph-read-rendering.ts';
import type { GraphReadSession } from './graph-read-rendering.ts';
import { argBool } from './tool-contracts.ts';

/** What every graph read tool shares: one request object, its options, and common schema parts. */

/** Matches read from the graph before privacy filtering and the caller's own limit. */
export const MAX_CANDIDATES = 200;
export const MAX_STANDARD_RESULTS = 50;
export const MAX_DISCOVERY_RESULTS = 100;
/** Extra candidates per requested result, because filtering drops some. */
export const CANDIDATES_PER_RESULT = 3;

export const PROPERTIES_ARG = {
  type: 'boolean',
  description: 'Include property values ("key:: value" under each block). Default: only property names.',
} as const;

/** UUIDs are useful only as a handle for a follow-up read or an exact edit, not ordinary reading. */
export const IDS_ARG = {
  type: 'boolean',
  description: 'Add block IDs for an exact follow-up; default false except search results.',
} as const;

export type ReadRequest = GraphReadSession & { args: Record<string, unknown>; toolContext: ToolContext };
export type ReadOperation = (request: ReadRequest) => Promise<ToolOutput>;

/** Checks the open graph, then runs the read with a fresh collector for the requester's locality. */
export function readRun(dependencies: ReadToolDeps, operation: ReadOperation): ToolDef['run'] {
  return async (args, toolContext) => {
    await dependencies.ensureGraph();
    const collector = new GraphReadCollector(dependencies.policy, toolContext.locality, toolContext.toolChars);
    return operation({ dependencies, collector, args, toolContext });
  };
}

export function propertyView({ args, dependencies }: ReadRequest): PropertyView {
  return argBool(args, 'properties', false) ? 'values' : (dependencies.propertyMode ?? 'names');
}

export function wantsIds({ args }: ReadRequest, fallback = false): boolean {
  return argBool(args, 'include_ids', fallback);
}

export function candidateLimit(limit: number): number {
  return Math.min(MAX_CANDIDATES, limit * CANDIDATES_PER_RESULT);
}

export function linesOutput({ collector }: ReadRequest, lines: readonly string[], emptyText: string): ToolOutput {
  return collector.output(lines.length > 0 ? lines.join('\n') : emptyText);
}

export async function withImages(
  { dependencies, toolContext }: ReadRequest,
  output: ToolOutput,
  nodes: readonly GNode[],
): Promise<ToolOutput> {
  if (!toolContext.imageOutput || !dependencies.assetImages) return output;

  // A missing image never fails the read: the text already answers the question.
  const images = await dependencies.assetImages(nodes).catch(() => []);
  return images.length > 0 ? { ...output, images } : output;
}

/** An untrusted argument, short enough for an activity label. */
export function quotedArgument(value: unknown, maxChars = MAX_QUOTED_TEXT_CHARS): string {
  return `"${clipText(displayText(value), maxChars)}"`;
}
