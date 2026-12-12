import '@logseq/libs';
import { BridgeClient } from '../transport/bridge-client/index';
import type { HttpResult, ProxyRequest } from '../transport/bridge-client/index';
import type { BridgeClientOptions } from '../transport/bridge-client/types';
import { parseJson } from '../shared/json-utils';
import type { PluginSettings } from './plugin-shell-settings/index';

const LOCAL_BRIDGE_URL = /^http:\/\/127\.0\.0\.1:\d{2,5}\/?$/;

/** Safe, unauthenticated fact from `/v1/health`; it never exposes graph or chat data. */
export type BridgeProbe = {
  state: 'online' | 'offline' | 'invalid-url';
  url: string | null;
};

function bridgeUrlFrom(settings: Pick<PluginSettings, 'bridgeUrl'>): string | null {
  // Logseq can omit an untouched schema default from its raw settings object. Treat that as the
  // documented default, while an explicitly emptied field still remains invalid.
  const bridgeUrl = (settings.bridgeUrl === undefined ? 'http://127.0.0.1:47615' : settings.bridgeUrl).trim();
  return LOCAL_BRIDGE_URL.test(bridgeUrl) ? bridgeUrl.replace(/\/+$/, '') : null;
}

function logseqProxy(): ProxyRequest {
  return async (request) => {
    try {
      const response = await logseq.Net.request<string>({
        url: request.url,
        method: request.method as 'GET' | 'POST',
        headers: request.headers,
        ...(request.body !== undefined ? { body: request.body } : {}),
        responseType: 'text',
        timeout: request.timeoutMs,
      });
      return { status: response.status, json: parseJson(await response.text()) } satisfies HttpResult;
    } catch (error) {
      const errorResponse = (error as { response?: { status: number; text: () => Promise<string> } }).response;
      if (errorResponse) return { status: errorResponse.status, json: parseJson(await errorResponse.text().catch(() => '')) };
      throw error;
    }
  };
}

/**
 * Checks whether a local Bridge is listening even before the user has pasted its token. Health is
 * deliberately the only unauthenticated endpoint, so this is enough to avoid telling someone to
 * reinstall a Bridge that is already running.
 */
export async function probeLogseqBridge(settings: Pick<PluginSettings, 'bridgeUrl'>): Promise<BridgeProbe> {
  const bridgeUrl = bridgeUrlFrom(settings);
  if (!bridgeUrl) return { state: 'invalid-url', url: null };
  try {
    // An empty token omits Authorization (see BridgeClient), which selects the intentionally
    // minimal health route. Use Logseq.Net directly so browser CORS/local-network policy cannot
    // turn a healthy local process into a false "offline" result.
    const client = new BridgeClient({ baseUrl: bridgeUrl, token: '', proxy: logseqProxy() });
    client.mode = 'proxy';
    await client.health(2_000);
    return { state: 'online', url: bridgeUrl };
  } catch {
    return { state: 'offline', url: bridgeUrl };
  }
}

/** Creates the local-only bridge client through Logseq's network adapter when configured. */
export function createLogseqBridgeClient(settings: Pick<PluginSettings, 'bridgeUrl' | 'bridgeToken'>, options: Pick<BridgeClientOptions, 'prepareSend'> = {}): BridgeClient | null {
  const bridgeUrl = bridgeUrlFrom(settings);
  const token = (settings.bridgeToken ?? '').trim();
  if (!bridgeUrl || token === '') return null;
  return new BridgeClient({ baseUrl: bridgeUrl, token, proxy: logseqProxy(), ...(options.prepareSend ? { prepareSend: options.prepareSend } : {}) });
}
