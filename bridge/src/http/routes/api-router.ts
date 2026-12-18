import type { IncomingMessage, ServerResponse } from 'node:http';
import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';
import { BRIDGE_NAME, BRIDGE_VERSION } from '../../configuration/bridge-configuration/index.ts';
import type { Scope } from '../../security/token-authentication/index.ts';
import type { ServerDeps } from '../bridge-http-server/types.ts';
import { HttpError, notFound } from '../http-error.ts';
import { sendJson } from '../http-response-utils.ts';
import { ANSWER_ROUTES } from './answer-routes.ts';
import { BRIDGE_ROUTES } from './bridge-routes.ts';
import { CHAT_ROUTES } from './chat-routes.ts';
import { GRAPH_ROUTES } from './graph-routes.ts';
import type { RouteHandler } from './route-context.ts';
import { SETTINGS_ROUTES } from './settings-routes.ts';

const HEALTH_ROUTE = 'GET health';

/** Every route here is for the panel only. A Map, so a path like "constructor" never finds a handler. */
const PANEL_ROUTES: ReadonlyMap<string, RouteHandler> = new Map(
  [BRIDGE_ROUTES, SETTINGS_ROUTES, GRAPH_ROUTES, ANSWER_ROUTES, CHAT_ROUTES].flatMap((routes) =>
    Object.entries(routes),
  ),
);

export type AuthenticatedRequest = {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  scope: Scope;
  corsHeaders: Record<string, string>;
};

/** Answers one /v1 request whose host, origin and token were already checked. */
export async function routeRequest(
  { request, response, url, scope, corsHeaders }: AuthenticatedRequest,
  dependencies: ServerDeps,
): Promise<void> {
  const reply = (body: unknown, status: number = HTTP_STATUS.ok): void => {
    sendJson(response, { status, body, headers: corsHeaders });
  };

  const { route, resourceId } = routeOf(request.method ?? 'GET', url);

  if (route === HEALTH_ROUTE) {
    reply({ ok: true, name: BRIDGE_NAME, version: BRIDGE_VERSION, epoch: dependencies.turns.epoch, scope });
    return;
  }

  const handler = PANEL_ROUTES.get(route);
  if (!handler) throw notFound();
  if (scope !== 'plugin') throw new HttpError(HTTP_STATUS.forbidden, 'token scope does not allow this');

  await handler({ request, response, url, resourceId, corsHeaders, dependencies, reply });
}

/** "POST chats/:id/messages" for POST /v1/chats/<id>/messages, with the id apart. */
function routeOf(method: string, url: URL): { route: string; resourceId: string } {
  const [apiVersion, resource, resourceId, ...actions] = url.pathname.split('/').filter((segment) => segment !== '');
  if (apiVersion !== 'v1' || resource === undefined) throw notFound();

  const path = resourceId === undefined ? [resource] : [resource, ':id', ...actions];
  return { route: `${method} ${path.join('/')}`, resourceId: resourceId ?? '' };
}
