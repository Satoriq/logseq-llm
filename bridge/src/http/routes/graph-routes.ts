import { safeException } from '../../observability/bridge-logger/graph-exception.ts';
import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';
import { MAX_GRAPH_NAME_CHARS } from '../../../../core/src/shared/text-limits.ts';
import type { Worker } from '../../automation/graph-request-worker/index.ts';
import { log } from '../../observability/bridge-logger/index.ts';
import type { ServerDeps } from '../bridge-http-server/types.ts';
import { parseFoundNotes } from '../chat-request-parsers.ts';
import { isUuid, optionalString, readJsonBody } from '../request-body.ts';
import { badRequest, HttpError, notFound } from '../http-error.ts';
import { requireUuid } from './route-context.ts';
import type { RouteContext, Routes } from './route-context.ts';

const MAX_GRAPH_PATH_CHARS = 4_096;
const MAX_GRAPH_EVENTS = 200;

/** What the plugin reports about the open graph, and the @ai requests found in it. */
export const GRAPH_ROUTES: Routes = {
  'POST graph-events': receiveGraphEvents,
  'POST graph-assets': receiveGraphPath,
  'GET inbox': async (context) => {
    context.reply({ jobs: await requireWorker(context).inbox() });
  },
  'POST inbox/:id': decideInboxJob,
};

function requireWorker({ dependencies }: RouteContext): Worker {
  if (!dependencies.worker) throw notFound();

  return dependencies.worker;
}

async function receiveGraphEvents(context: RouteContext): Promise<void> {
  const worker = requireWorker(context);
  const body = await readJsonBody(context.request);
  const blockUuids = blockIds(body.uuids ?? [], 'uuids');
  const aiUuids = blockIds(body.aiUuids ?? blockUuids, 'aiUuids');
  // What the panel's note index found for each @ai note (ids only; the Bridge re-reads them).
  const found = parseFoundNotes(body.found, aiUuids);
  // A request can take a while, and whoever reported it doesn't wait for the answer.
  void worker.changed(aiUuids, found);
  if (body.scan === true)
    void worker.scan().catch((error) => log.warn('could not scan for @ai requests', safeException(error)));

  context.reply({ ok: true }, HTTP_STATUS.accepted);
}

function blockIds(value: unknown, key: string): string[] {
  const isValid =
    Array.isArray(value) &&
    value.length <= MAX_GRAPH_EVENTS &&
    value.every((blockUuid) => typeof blockUuid === 'string' && isUuid(blockUuid));
  if (!isValid) throw badRequest(`"${key}" must be a list of at most ${MAX_GRAPH_EVENTS} block ids`);

  return value as string[];
}

/**
 * The plugin knows the active graph's local directory; the bridge keeps it only in memory
 * so MCP read results can carry safely bounded images from that graph's own assets folder.
 */
async function receiveGraphPath({ request, dependencies, reply }: RouteContext): Promise<void> {
  const { graphAssets } = dependencies;
  if (!graphAssets) throw notFound('local asset images are unavailable in this bridge');

  const body = await readJsonBody(request);
  const graph = optionalString(body, 'graph', MAX_GRAPH_NAME_CHARS);
  const graphPath = optionalString(body, 'path', MAX_GRAPH_PATH_CHARS);
  if (!graph || !graphPath) throw badRequest('"graph" and "path" are required');

  if (!(await isOpenGraph(dependencies, graph))) {
    throw new HttpError(HTTP_STATUS.conflict, 'Logseq changed graphs; try again once it has finished switching.');
  }

  try {
    await graphAssets.setGraph(graph, graphPath);
  } catch (error) {
    log.warn('Graph assets path rejected', safeException(error));
    // Never echo a local path into the response or bridge log.
    throw badRequest('Logseq did not provide a usable local graph path.');
  }

  reply({ ok: true });
}

async function isOpenGraph({ followGraph, graphName }: ServerDeps, graph: string): Promise<boolean> {
  try {
    await followGraph?.(graph);
    const matches = graphName?.() === graph;
    if (!matches) log.warn('Graph selection · active graph mismatch');
    return matches;
  } catch (error) {
    log.warn('Graph selection failed', safeException(error));
    return false;
  }
}

async function decideInboxJob(context: RouteContext): Promise<void> {
  const worker = requireWorker(context);
  const jobId = requireUuid(context, 'that request is no longer in the Inbox');
  const { decision } = await readJsonBody(context.request);

  if (decision !== 'apply' && decision !== 'reject' && decision !== 'run') {
    throw badRequest('"decision" must be "apply", "reject" or "run"');
  }

  await worker.decide(jobId, decision);
  context.reply({ jobs: await worker.inbox() });
}
