import type { IncomingMessage, ServerResponse } from 'node:http';
import { isUuid } from '../request-body.ts';
import { notFound } from '../http-error.ts';
import type { ServerDeps } from '../bridge-http-server/types.ts';

/** One authenticated API request, after the host, origin and token checks. */
export type RouteContext = {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  /** `:id` of the path, or '' for a path without one. */
  resourceId: string;
  /** Cross-origin headers for a reply that does not go through `reply`. */
  corsHeaders: Record<string, string>;
  dependencies: ServerDeps;
  reply: (body: unknown, status?: number) => void;
};

export type RouteHandler = (context: RouteContext) => Promise<void> | void;

/** Handlers by "METHOD path", where the path is relative to /v1 and may hold `:id`. */
export type Routes = Readonly<Record<string, RouteHandler>>;

/** The `:id` of the path in lower case. Anything else than a UUID was never an id here. */
export function requireUuid({ resourceId }: RouteContext, notFoundMessage: string): string {
  if (!isUuid(resourceId)) throw notFound(notFoundMessage);

  return resourceId.toLowerCase();
}

/** Audits a change the user made in the panel. Outcomes hold names and counts, never text or keys. */
export function recordSettingChange({ audit }: ServerDeps, tool: string, outcome: string): void {
  void audit?.record({ kind: 'settings', chatId: 'bridge', tool, outcome });
}
