/** The portable implementation lives in core so the bridge can use the same strict adapter. */
export {
  SDK_DB_SCHEMA_QUERY,
  SDK_GRAPH_PAGE_SIZE,
  SDK_LEGACY_SCHEMA_QUERY,
  SdkGraphPort,
} from '../../../../core/src/graph/sdk-graph-port.ts';
export type {
  SdkDatabase,
  SdkGraphPortOptions,
  SdkGraphReadiness,
  SdkGraphSchema,
} from '../../../../core/src/graph/sdk-graph-port.ts';
