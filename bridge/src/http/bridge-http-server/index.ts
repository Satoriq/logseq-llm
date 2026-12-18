import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { RequestHandler } from './request-handler.ts';
import type { ServerDeps } from './types.ts';

export type { ServerDeps } from './types.ts';

/** The HTTP API on 127.0.0.1. See RequestHandler for the checks every request passes. */
export function createBridgeServer(dependencies: ServerDeps): Server {
  const server = createServer((request, response) => {
    handler.handle(request, response).catch((error: unknown) => {
      handler.fail(request, response, error);
    });
  });
  const handler = new RequestHandler(dependencies, () => {
    const listeningAddress = server.address() as AddressInfo | null;
    return listeningAddress ? listeningAddress.port : dependencies.port;
  });
  return server;
}

/** Stops accepting requests and ends open SSE streams and keep-alive connections. */
export function shutdown(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

/** Starts listening on 127.0.0.1 only. */
export function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}
