import type { PropertyInfo } from '../graph-entities/index.ts';
import type { CliRequest, CliResult } from '../../tools/logseq-cli/index.ts';

export type CliRunner = (request: CliRequest) => Promise<CliResult>;
export type GraphReaderOptions = { run: CliRunner; graph: string | null; propsTtlMs?: number };
export type GraphPullPattern = { pattern: string; props: Map<string, PropertyInfo> };
