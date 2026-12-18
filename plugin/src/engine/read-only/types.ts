import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo, Ref } from '../../../../core/src/graph/graph-entities.ts';
import type { Locality, Policy } from '../privacy/index.ts';

export type PluginEngineReadContext = {
  locality: Locality;
  /** An ephemeral native-write handle, never a graph UUID. */
  appendRef?: (node: GNode) => string;
};

export type PluginEngineReadResult = {
  /** Safe, privacy-filtered text for a future ToolRunner to wrap as untrusted note data. */
  text: string;
  /** UUIDs whose visible content appears in `text`; no values are persisted here. */
  sentUuids: string[];
  /** Count of hidden graph nodes, never exposed to a model by this boundary. */
  hiddenCount: number;
};

export type PluginEngineGetPageInput = {
  title: string;
  depth?: number;
};

export type PluginEngineSearchPagesInput = {
  query: string;
  limit?: number;
};

/** The narrow behavior port a later ToolDef adapter needs; no host is implied. */
export type PluginEngineReadOnlyToolPort = {
  getPage(input: PluginEngineGetPageInput, context: PluginEngineReadContext): Promise<PluginEngineReadResult>;
  searchPages(input: PluginEngineSearchPagesInput, context: PluginEngineReadContext): Promise<PluginEngineReadResult>;
};

export type PluginEngineReadOnlyToolsOptions = {
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  /** Confirms the host graph is the active supported DB graph before each read. */
  ensureGraph: () => Promise<void>;
};

export type PluginEngineHiddenReference = Ref;
