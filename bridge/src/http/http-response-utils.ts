import type { ServerResponse } from 'node:http';

export function sendJson(
  response: ServerResponse,
  { status, body, headers = {} }: { status: number; body: unknown; headers?: Record<string, string> },
): void {
  const responseBody = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  response.end(responseBody);
}

export function corsHeaders(origin: string | undefined): Record<string, string> {
  if (!origin) return {};

  return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
}
