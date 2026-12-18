import { withChatInstructions } from '../../../../core/src/prompts/chat-instructions.ts';
import { isLowercaseUuid } from '../../../../core/src/shared/guards.ts';
import type { IdentityPort } from '../../../../core/src/contracts/runtime.ts';
import type { AuditEntry } from '../../../../core/src/contracts/audit.ts';
import {
  isPluginOllamaCloudModel,
  pluginOllamaCompletionEvents,
  pluginOllamaModelStartEvent,
} from '../ollama/index.ts';
import type { PluginOllamaCompletion, PluginOllamaMessage } from '../ollama/types.ts';
import { boundedPluginEngineTranscript, pluginEnginePromptCharacterBudget } from './transcript.ts';
import type {
  PluginEngineTurnEvent,
  PluginEngineTurnInput,
  PluginEngineTurnResult,
  PluginEngineTurnRunnerOptions,
} from './types.ts';

import { CONTROL_CHARACTER } from '../../../../core/src/shared/text-patterns.ts';

export type {
  PluginEngineChatPort,
  PluginEngineOllamaPort,
  PluginEngineTurnEvent,
  PluginEngineTurnInput,
  PluginEngineTurnResult,
  PluginEngineTurnRunnerOptions,
} from './types.ts';
export {
  PLUGIN_ENGINE_CONTEXT_CHARS_PER_TOKEN,
  PLUGIN_ENGINE_REPLY_RESERVE_TOKENS,
  boundedPluginEngineTranscript,
  pluginEnginePromptCharacterBudget,
} from './transcript.ts';
export type { PluginEngineTranscriptMessage } from './transcript.ts';

const MAX_IDENTIFIER_CHARS = 200;

export const PLUGIN_ENGINE_TURN_LOCK_PREFIX = 'turns/';

/** Control characters beyond ASCII (U+0080 to U+009F) were always accepted in an id. */
const MODEL_ID = /^(?:[\u0080-\u009F]|[^\s\p{Cc}]){1,256}$/u;
const EFFORTS = new Set(['auto', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

function defaultIdentity(): IdentityPort {
  return {
    randomUUID(): string {
      const id = globalThis.crypto?.randomUUID?.();
      if (typeof id !== 'string') throw new Error('secure UUID generation is unavailable for plugin-engine turns');

      return id;
    },
  };
}

function assertSystemPrompt(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.trim() === '' || value.includes('\0')) {
    throw new Error('plugin-engine system prompt must be non-empty text');
  }
}

function assertTurnText(text: unknown): void {
  const isValid = typeof text === 'string' && text.trim() !== '' && !text.includes('\0');
  if (!isValid) throw new Error('plugin-engine turn text must be non-empty text');
}

function assertModelRequest({ model, contextTokens, effort }: PluginEngineTurnInput): void {
  if (typeof model !== 'string' || !MODEL_ID.test(model) || isPluginOllamaCloudModel(model)) {
    throw new Error('plugin-engine turn model must be a local Ollama model id');
  }

  pluginEnginePromptCharacterBudget(contextTokens);
  if (effort !== undefined && !EFFORTS.has(effort)) throw new Error('plugin-engine turn effort is invalid');
}

function assertInput(input: PluginEngineTurnInput): void {
  if (!input || typeof input !== 'object') throw new TypeError('plugin-engine turn input must be an object');
  if (typeof input.chatId !== 'string' || !isLowercaseUuid(input.chatId)) throw new Error('invalid engine chat id');
  if (input.turnId !== undefined) assertCallId(input.turnId);

  assertTurnText(input.text);
  assertModelRequest(input);

  if (!input.signal || typeof input.signal.aborted !== 'boolean') {
    throw new Error('plugin-engine turn needs an AbortSignal');
  }

  if (input.signal.aborted) {
    const error = new Error('The request was aborted.');
    error.name = 'AbortError';
    throw error;
  }
}

function assertCallId(value: string): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.length > MAX_IDENTIFIER_CHARS ||
    CONTROL_CHARACTER.test(value)
  ) {
    throw new Error('plugin-engine turn identity returned an invalid call id');
  }

  return value;
}

function messagesFor(
  systemPrompt: string,
  chat: { messages: readonly { role: 'user' | 'assistant'; text: string }[] },
  contextTokens: number,
): PluginOllamaMessage[] {
  return boundedPluginEngineTranscript(
    systemPrompt,
    chat.messages.map((message) => ({ role: message.role, content: message.text })),
    contextTokens,
  );
}

/** A turn whose user message is saved: its visible id and the prompt the model gets. */
type StartedTurn = PluginEngineTurnInput & { callId: string; messages: PluginOllamaMessage[] };

function failedEvent({ callId, contextTokens }: StartedTurn, cancelled: boolean): PluginEngineTurnEvent {
  return {
    type: 'model.end',
    callId,
    ok: false,
    error: cancelled ? 'cancelled' : 'model call failed',
    contextWindowTokens: contextTokens,
  };
}

function wasCancelled(turn: StartedTurn, error: unknown): boolean {
  return turn.signal.aborted || (error instanceof Error && error.name === 'AbortError');
}

function turnAuditEntry(turn: StartedTurn, outcome?: string): AuditEntry {
  return {
    kind: outcome === undefined ? 'turn.start' : 'turn.end',
    chatId: turn.chatId,
    turnId: turn.callId,
    provider: 'ollama',
    model: turn.model,
    ...(turn.effort === undefined ? {} : { effort: turn.effort }),
    locality: 'local',
    ...(outcome === undefined ? { sentUuids: [] } : { outcome }),
  };
}

/**
 * An intentionally unconstructed local text-turn coordinator. It persists one
 * user/assistant exchange behind a per-chat lock and has no graph or tool
 * dependency. Tool calls stay unavailable until the reviewed tool lifecycle is
 * deliberately composed.
 */
export class PluginEngineTurnRunner {
  readonly #options: PluginEngineTurnRunnerOptions;
  readonly #identity: IdentityPort;

  constructor(options: PluginEngineTurnRunnerOptions) {
    if (
      !options ||
      !options.chats ||
      !options.ollama ||
      !options.lock ||
      typeof options.lock.runExclusive !== 'function'
    ) {
      throw new Error('plugin-engine turns require chat, Ollama, and exclusive-lock ports');
    }

    assertSystemPrompt(options.systemPrompt);
    this.#options = options;
    this.#identity = options.identity ?? defaultIdentity();
  }

  async preview(
    chatId: string | null,
    { text, contextTokens, instructions }: Pick<PluginEngineTurnInput, 'text' | 'contextTokens' | 'instructions'>,
  ) {
    await this.#options.beforeRun?.();
    const prior = chatId ? ((await this.#options.chats.read(chatId))?.messages ?? []) : [];
    return messagesFor(
      withChatInstructions(this.#options.systemPrompt, instructions),
      { messages: [...prior, { role: 'user', text }] },
      contextTokens,
    );
  }

  async run(input: PluginEngineTurnInput): Promise<PluginEngineTurnResult> {
    assertInput(input);
    // Fail before the journal/lock when even this turn's immutable prompt cannot fit.
    boundedPluginEngineTranscript(
      withChatInstructions(this.#options.systemPrompt, input.instructions),
      [{ role: 'user', content: input.text }],
      input.contextTokens,
    );
    // A concrete host-backed runtime uses this to verify that the graph and
    // imported policy have not moved before it writes the user turn or opens a
    // local model request. The source-only coordinator keeps it optional.
    await this.#options.beforeRun?.();
    return this.#options.lock.runExclusive(PLUGIN_ENGINE_TURN_LOCK_PREFIX + input.chatId, () =>
      this.#runExchange(input),
    );
  }

  async #runExchange(input: PluginEngineTurnInput): Promise<PluginEngineTurnResult> {
    const turn = await this.#start(input);
    // A full runtime records the exposure boundary before a local model sees
    // even the user's turn. The standalone dormant coordinator keeps this
    // optional so it remains usable as a narrow source-only seam.
    await this.#options.audit?.record(turnAuditEntry(turn));
    this.#emit(pluginOllamaModelStartEvent(turn));
    const completion = await this.#complete(turn);
    const assistant = await this.#saveReply(turn, completion);
    for (const event of pluginOllamaCompletionEvents(completion, turn)) this.#emit(event);
    return { assistant, completion };
  }

  async #start(input: PluginEngineTurnInput): Promise<StartedTurn> {
    const { chats, systemPrompt } = this.#options;
    if (!(await chats.read(input.chatId))) throw new Error('engine chat not found');

    await chats.append(input.chatId, 'user', input.text, input.instructions ?? '');
    const transcript = await chats.read(input.chatId);
    if (!transcript) throw new Error('engine chat disappeared while starting a turn');

    return {
      ...input,
      // Older durable messages are omitted only from this request; the journal is never pruned.
      messages: messagesFor(withChatInstructions(systemPrompt, input.instructions), transcript, input.contextTokens),
      // A selected panel route creates its visible turn id first. Reuse it for
      // the tool loop, audit trail, and provider lifecycle so the UI never
      // splits one local turn into separate activity cards.
      callId: input.turnId ?? assertCallId(this.#identity.randomUUID()),
    };
  }

  async #complete(turn: StartedTurn): Promise<PluginOllamaCompletion> {
    try {
      const completion = await this.#askModel(turn);
      // Record the successful local completion before persisting/announcing
      // it. If the audit boundary is unavailable, the response is withheld.
      const outcome = completion.doneReason === 'length' ? 'length' : 'completed';
      await this.#options.audit?.record(turnAuditEntry(turn, outcome));
      return completion;
    } catch (error) {
      const isCancelled = wasCancelled(turn, error);

      try {
        await this.#options.audit?.record(turnAuditEntry(turn, isCancelled ? 'cancelled' : 'error'));
      } catch {
        // Preserve the original model/audit failure; a future route can
        // report it without exposing implementation detail in the event.
      }

      this.#emit(failedEvent(turn, isCancelled));
      throw error;
    }
  }

  async #askModel(turn: StartedTurn): Promise<PluginOllamaCompletion> {
    const { toolLoop, ollama } = this.#options;
    const request = {
      model: turn.model,
      messages: turn.messages,
      contextTokens: turn.contextTokens,
      ...(turn.effort === undefined ? {} : { effort: turn.effort }),
      signal: turn.signal,
    };
    if (!toolLoop) return ollama.complete(request);

    const result = await toolLoop.run({ ...request, chatId: turn.chatId, turnId: turn.callId, locality: 'local' });
    return result.completion;
  }

  async #saveReply(
    turn: StartedTurn,
    completion: PluginOllamaCompletion,
  ): Promise<PluginEngineTurnResult['assistant']> {
    try {
      return await this.#options.chats.append(turn.chatId, 'assistant', completion.text);
    } catch (error) {
      this.#emit(failedEvent(turn, false));
      throw error;
    }
  }

  #emit(event: PluginEngineTurnEvent): void {
    this.#options.emit?.(event);
  }
}
