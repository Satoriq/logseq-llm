import { messageText } from '../chats/chat-store/index.ts';
import { ECHO_MODEL } from './echo-provider-constants.ts';
import type { ModelInfo, Provider, TurnRequest, TurnResult } from './provider-types.ts';

const WHITESPACE_SEPARATOR = /(\s+)/;

const DEFAULT_DELAY_MS = 40;

/**
 * Test provider: streams the last user message back word by word. No network,
 * no graph access. Lets you test the server, SSE and (later) the panel without
 * spending any model usage.
 */
export class EchoProvider implements Provider {
  readonly id = 'echo';
  readonly label = 'Echo (test)';
  readonly locality = 'local' as const;
  readonly delayMs: number;

  constructor(delayMs = DEFAULT_DELAY_MS) {
    this.delayMs = delayMs;
  }

  models(): Promise<ModelInfo[]> {
    return Promise.resolve([ECHO_MODEL]);
  }

  async runTurn(turnRequest: TurnRequest): Promise<TurnResult> {
    const modelCallId = 'chat-1';
    let sentFirstToken = false;
    turnRequest.emit({
      type: 'model.start',
      callId: modelCallId,
      operation: 'chat',
      provider: this.id,
      model: turnRequest.model,
    });
    const latestUserMessage = [...turnRequest.messages].reverse().find((message) => message.role === 'user');
    const userMessageText = latestUserMessage ? messageText(latestUserMessage) : '';
    const responseWords = `You said: ${userMessageText}`.split(WHITESPACE_SEPARATOR).filter((word) => word !== '');

    for (const responseWord of responseWords) {
      if (turnRequest.signal.aborted) {
        turnRequest.emit({ type: 'model.end', callId: modelCallId, ok: false, error: 'cancelled' });
        return { stopReason: 'cancelled' };
      }

      if (!sentFirstToken) {
        sentFirstToken = true;
        turnRequest.emit({ type: 'model.first_token', callId: modelCallId });
      }

      turnRequest.emit({ type: 'text.delta', text: responseWord });
      await sleep(this.delayMs, turnRequest.signal);
    }

    if (turnRequest.signal.aborted) {
      turnRequest.emit({ type: 'model.end', callId: modelCallId, ok: false, error: 'cancelled' });
      return { stopReason: 'cancelled' };
    }

    turnRequest.emit({
      type: 'model.end',
      callId: modelCallId,
      ok: true,
      usage: { outputTokens: responseWords.length },
    });
    return { stopReason: 'end', usage: { outputWords: responseWords.length } };
  }
}

function sleep(delayMilliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();

    const timeoutHandle = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMilliseconds);

    const onAbort = (): void => {
      clearTimeout(timeoutHandle);
      resolve();
    };

    signal.addEventListener('abort', onAbort, { once: true });
  });
}
