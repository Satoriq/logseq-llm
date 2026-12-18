import type { GraphPort } from '../contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../graph/graph-entities.ts';
import type { Policy } from '../policy/privacy-policy.ts';
import type { ToolImage } from '../contracts/tool.ts';

/** names: "(props: a, b)" on each block; values: "key:: value" lines; off: nothing unless asked. */
export type PropertyMode = 'names' | 'values' | 'off';

export type PropertyView = PropertyMode;

export type ReadToolDeps = {
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  /** Throws if the graph isn't open in the Logseq app (see GraphGuard). */
  ensureGraph: () => Promise<void>;
  /** What reads show of properties when the model doesn't ask (default names). */
  propertyMode?: PropertyMode;
  /** Bounded local asset images from visible blocks; only requested for MCP image results. */
  assetImages?: (nodes: readonly GNode[]) => Promise<readonly ToolImage[]>;
};

export type GraphBlockTree = { page: GNode; children: Map<number, GNode[]> };
