import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ednString } from '../../graph/edn-serialization.ts';
import { PROPERTIES_QUERY } from '../../graph/graph-reader/index.ts';
import type { CliResult, LogseqCli } from '../../tools/logseq-cli/index.ts';
import type { DoctorContext } from './types.ts';
import { userPropertyRefIds } from './user-property-refs.ts';

const MAX_FAILURE_REASON_CHARS = 200;
const MAX_SAMPLE_VALUE_IDS = 200;

const SAMPLE_BLOCKS_QUERY =
  '[:find (pull ?b [* {:block/tags [:db/id :db/ident :block/title]} {:block/refs [:db/id :block/title]}]) :in $ ?t :where [?p :block/title ?t] [?b :block/page ?p]]';
// The same property list the reader uses: types, cardinality, public flag, fixed choices.
const SAMPLE_PROPERTIES_QUERY = PROPERTIES_QUERY;
const SAMPLE_VALUES_QUERY =
  '[:find (pull ?e [:db/id :db/ident :block/uuid :block/title :block/name :block/journal-day :logseq.property/value ' +
  '{:logseq.property/created-from-property [:db/id]} {:block/closed-value-property [:db/id :block/title]}]) :in $ [?e ...]]';

type SampleRequest = { name: string; file: string; request: Parameters<LogseqCli['run']>[0] };

/** Saves the JSON the user asked to look at. These files contain note text. */
export async function saveRequestedSamples(
  context: DoctorContext,
  cli: LogseqCli,
  { samplePage, sampleSearch }: { samplePage?: string | undefined; sampleSearch?: string | undefined },
): Promise<void> {
  if (samplePage !== undefined) await savePageSamples(context, cli, samplePage);
  if (sampleSearch === undefined) return;

  await saveSample(context, cli, {
    name: 'sample search',
    file: 'sample-search.json',
    request: { command: ['search', 'block'], graph: context.config.graph, options: { content: sampleSearch } },
  });
}

async function savePageSamples(context: DoctorContext, cli: LogseqCli, samplePage: string): Promise<void> {
  const { graph } = context.config;
  const saveQuery = (name: string, file: string, options: { query: string; inputs?: string }): Promise<CliResult> =>
    saveSample(context, cli, { name, file, request: { command: ['query'], graph, options } });

  await saveSample(context, cli, {
    name: 'sample show',
    file: 'sample-show.json',
    request: { command: ['show'], graph, options: { page: samplePage, level: 2 } },
  });
  // `show` doesn't include user properties, so also pull the raw block entities. Step 1b reads
  // tags and properties this way for the privacy filter. The title goes in --inputs, never into the query text.
  const blocks = await saveQuery('sample query blocks', 'sample-query-blocks.json', {
    query: SAMPLE_BLOCKS_QUERY,
    inputs: `[${ednString(samplePage)}]`,
  });
  await saveQuery('sample query properties', 'sample-query-properties.json', { query: SAMPLE_PROPERTIES_QUERY });
  const ids = userPropertyRefIds(blocks.json).slice(0, MAX_SAMPLE_VALUE_IDS);
  if (ids.length === 0) return;

  await saveQuery('sample query values', 'sample-query-values.json', {
    query: SAMPLE_VALUES_QUERY,
    inputs: `[[${ids.join(' ')}]]`,
  });
}

async function saveSample(context: DoctorContext, cli: LogseqCli, sample: SampleRequest): Promise<CliResult> {
  const { config, paths, recordCheck } = context;
  const result = await cli.run(sample.request);
  const samplePath = join(paths.doctor, sample.file);
  await writeFile(samplePath, result.stdout || result.stderr, { mode: 0o600 });
  const graphLabel = config.graph === null ? "the CLI's current graph" : `graph "${config.graph}"`;
  recordCheck({
    name: sample.name,
    ok: result.ok,
    // A missing sample page is not a health problem, so this never fails doctor.
    warnOnly: true,
    detail: result.ok
      ? `${samplePath} from ${graphLabel} (contains note text: share only if harmless)`
      : `exit ${result.exitCode} on ${graphLabel}: ${failureReason(result)} (output saved to ${samplePath})`,
  });
  return result;
}

function failureReason({ stdout, stderr }: CliResult): string {
  return (stderr.trim() || stdout.trim()).split('\n')[0]?.slice(0, MAX_FAILURE_REASON_CHARS) ?? '';
}
