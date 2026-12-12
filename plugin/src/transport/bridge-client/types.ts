import type { ChatAttachment, ChatOptions, ContextItem, Effort } from '../../contracts/plugin-contracts';

export type HttpResult = { status: number; json: unknown };
export type ProxyRequest = (request: { url: string; method: string; headers: Record<string, string>; body?: string; timeoutMs: number }) => Promise<HttpResult>;
export type ConnState = { state: 'connecting' | 'live' | 'retrying'; mode: 'direct' | 'proxy'; error?: string };

export type SendInput = {
  text: string;
  /** Deliberate local files/images; the bridge validates and stores them with the chat. */
  attachments?: ChatAttachment[];
  provider: string;
  model: string;
  effort: Effort;
  context: { items?: ContextItem[]; /** Legacy bridge compatibility. */ pageUuid?: string; blockUuids?: string[] };
  /** Let the model search the web for this message. */
  web?: boolean;
  /** Claude only: the bridge checks them against its own model list. */
  options?: Omit<ChatOptions, 'web'>;
  /**
   * Sources found in the panel's native index (block UUID and matched
   * fragment, never text). When present, even empty, the bridge does no
   * retrieval of its own and re-renders only these through its privacy view.
   */
  retrieved?: { uuid: string; ordinal: number }[];
};

export type BridgeClientOptions = {
  baseUrl: string;
  token: string;
  proxy?: ProxyRequest;
  fetchImpl?: typeof fetch;
  /** Last step before a message is sent (the panel adds native-index sources here). */
  prepareSend?: (input: SendInput) => Promise<SendInput>;
};
