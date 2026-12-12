import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const files = {
  '/': { path: resolve(here, 'harness.html'), type: 'text/html; charset=utf-8' },
  '/harness.html': { path: resolve(here, 'harness.html'), type: 'text/html; charset=utf-8' },
  '/ui-harness.js': { path: resolve(here, '../../build/ui/ui-harness.js'), type: 'text/javascript; charset=utf-8' },
  '/ui-harness.js.map': { path: resolve(here, '../../build/ui/ui-harness.js.map'), type: 'application/json; charset=utf-8' },
};

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const file = files[url.pathname];
  if (!file) {
    response.writeHead(404).end('Not found');
    return;
  }
  try {
    response.writeHead(200, { 'content-type': file.type, 'cache-control': 'no-store' }).end(await readFile(file.path));
  } catch {
    response.writeHead(500).end('The visual fixture bundle has not been built.');
  }
});

server.listen(Number(process.env.PORT ?? 4173), '127.0.0.1');
