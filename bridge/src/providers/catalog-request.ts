import { MAX_CATALOG_BYTES } from './provider-constants.ts';

/** Read a fixed provider endpoint. Never forward credentials through a redirect. */
export async function catalogPage(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { headers, signal, redirect: 'error' });

  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_CATALOG_BYTES) {
    await response.body?.cancel();
    throw new Error('Model catalog unavailable.');
  }

  const chunks: Uint8Array[] = [];
  let size = 0;

  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_CATALOG_BYTES) throw new Error('Model catalog too large.');

    chunks.push(chunk);
  }

  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}
