import type { BridgeEvent, ChatAttachment, ChatOptions, ContextItem, Effort } from '../../contracts/plugin-contracts';

export type HttpResult = { status: number; json: unknown };
export type ProxyRequest = (request: {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
}) => Promise<HttpResult>;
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
  /** Chat instructions and approval choices, plus provider-specific options when supported. */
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
  requestPolicy?: () => { timeoutMs: number; retries: number };
  onRetry?: (message: string) => void;
  /** Last step before a message is sent (the panel adds native-index sources here). */
  prepareSend?: (input: SendInput) => Promise<SendInput>;
};

export type BridgeRequest = { method: string; path: string; body?: unknown; timeoutMs?: number };

/** What else the user answered on a card. `accepted` lists the banned-words blocks to send; every other one is denied. */
export type CardAnswer = { note?: string | undefined; accepted?: readonly string[] | undefined };

/** Who follows a chat's events, and the state of the connection that brings them. */
export type ChatSubscriber = {
  onEvent: (event: BridgeEvent) => void;
  onState: (connection: ConnState) => void;
};
