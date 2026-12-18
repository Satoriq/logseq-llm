const CONNECTION_ERROR = /signal is aborted|failed to fetch|network(?:\s|$)/i;

/** Electron can reject a local fetch as AbortError (not just TypeError) when its local-network
    policy changes underneath a plugin iframe. That is a transport failure, so use Logseq.Net. */
export function shouldUseProxy(error: unknown): boolean {
  if (error instanceof TypeError) return true;

  const value = error as { name?: unknown; message?: unknown } | null;
  const name = typeof value?.name === 'string' ? value.name : '';
  const message = typeof value?.message === 'string' ? value.message : '';
  return name === 'AbortError' || CONNECTION_ERROR.test(message);
}
