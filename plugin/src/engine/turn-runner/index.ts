import type { IdentityPort } from '../../../../core/src/contracts/runtime.ts';
import type { AuditEntry } from '../../../../core/src/contracts/audit.ts';
import { isPluginOllamaCloudModel, pluginOllamaCompletionEvents, pluginOllamaModelStartEvent } from '../ollama/index.ts';
import type { PluginOllamaMessage } from '../ollama/types.ts';
import { boundedPluginEngineTranscript, pluginEnginePromptCharacterBudget } from './transcript.ts';
import type {
  PluginEngineTurnEvent,
  PluginEngineTurnInput,
  PluginEngineTurnResult,
  PluginEngineTurnRunnerOptions,
} from './types.ts';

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

export const PLUGIN_ENGINE_TURN_LOCK_PREFIX = 'turns/';
export const MAX_PLUGIN_ENGINE_SYSTEM_PROMPT_BYTES = 256 * 1024;
export const MAX_PLUGIN_ENGINE_TURN_TEXT_BYTES = 1024 * 1024;

const ENGINE_CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MODEL_ID = /^[^\s\u0000-\u001F\u007F]{1,256}$/u;
const EFFORTS = new Set(['auto', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const encoder = new TextEncoder();

function byteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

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
  if (typeof value !== 'string' || value.trim() === '' || value.includes('\0') || byteLength(value) > MAX_PLUGIN_ENGINE_SYSTEM_PROMPT_BYTES) {
    throw new Error('plugin-engine system prompt must be non-empty text within the configured bound');
  }
}

function assertInput(input: PluginEngineTurnInput): void {
  if (!input || typeof input !== 'object') throw new TypeError('plugin-engine turn input must be an object');
  if (typeof input.chatId !== 'string' || !ENGINE_CHAT_ID.test(input.chatId)) throw new Error('invalid engine chat id');
  if (input.turnId !== undefined) assertCallId(input.turnId);
  if (typeof input.text !== 'string' || input.text.trim() === '' || input.text.includes('\0') || byteLength(input.text) > MAX_PLUGIN_ENGINE_TURN_TEXT_BYTES) {
    throw new Error('plugin-engine turn text must be non-empty text within the configured bound');
  }
  if (typeof input.model !== 'string' || !MODEL_ID.test(input.model) || isPluginOllamaCloudModel(input.model)) {
    throw new Error('plugin-engine turn model must be a local Ollama model id');
  }
  pluginEnginePromptCharacterBudget(input.contextTokens);
  if (input.effort !== undefined && !EFFORTS.has(input.effort)) throw new Error('plugin-engine turn effort is invalid');
  if (!input.signal || typeof input.signal.aborted !== 'boolean') throw new Error('plugin-engine turn needs an AbortSignal');
  if (input.signal.aborted) {
    const error = new Error('The request was aborted.');
    error.name = 'AbortError';
    throw error;
  }
}

function assertCallId(value: string): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 200 || /[\u0000-\u001F\u007F]/u.test(value)) {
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

function failedEvent(callId: string, contextTokens: number, cancelled: boolean): PluginEngineTurnEvent {
  return {
    type: 'model.end',
    callId,
    ok: false,
    error: cancelled ? 'cancelled' : 'model call failed',
    contextWindowTokens: contextTokens,
  };
}

function turnAuditEntry(
  kind: 'turn.start' | 'turn.end',
  input: PluginEngineTurnInput,
  callId: string,
  outcome?: string,
): AuditEntry {
  return {
    kind,
    chatId: input.chatId,
    turnId: callId,
    provider: 'ollama',
    model: input.model,
    ...(input.effort === undefined ? {} : { effort: input.effort }),
    locality: 'local',
    ...(kind === 'turn.start' ? { sentUuids: [] } : {}),
    ...(outcome === undefined ? {} : { outcome }),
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
    if (!options || !options.chats || !options.ollama || !options.lock || typeof options.lock.runExclusive !== 'function') {
      throw new Error('plugin-engine turns require chat, Ollama, and exclusive-lock ports');
    }
    assertSystemPrompt(options.systemPrompt);
    this.#options = options;
    this.#identity = options.identity ?? defaultIdentity();
  }

  async run(input: PluginEngineTurnInput): Promise<PluginEngineTurnResult> {
    assertInput(input);
    // Fail before the journal/lock when even this turn's immutable prompt cannot fit.
    boundedPluginEngineTranscript(this.#options.systemPrompt, [{ role: 'user', content: input.text }], input.contextTokens);
    // A concrete host-backed runtime uses this to verify that the graph and
    // imported policy have not moved before it writes the user turn or opens a
    // local model request. The source-only coordinator keeps it optional.
    await this.#options.beforeRun?.();
    return this.#options.lock.runExclusive(PLUGIN_ENGINE_TURN_LOCK_PREFIX + input.chatId, async () => {
      const original = await this.#options.chats.read(input.chatId);
      if (!original) throw new Error('engine chat not found');
      await this.#options.chats.append(input.chatId, 'user', input.text);
      const transcript = await this.#options.chats.read(input.chatId);
      if (!transcript) throw new Error('engine chat disappeared while starting a turn');

      // Older durable messages are omitted only from this request; the journal is never pruned.
      const promptMessages = messagesFor(this.#options.systemPrompt, transcript, input.contextTokens);

      // A selected panel route creates its visible turn id first. Reuse it for
      // the tool loop, audit trail, and provider lifecycle so the UI never
      // splits one local turn into separate activity cards.
      const callId = input.turnId === undefined ? assertCallId(this.#identity.randomUUID()) : input.turnId;
      const eventContext = { callId, model: input.model, contextTokens: input.contextTokens };
      // A full runtime records the exposure boundary before a local model sees
      // even the user's turn. The standalone dormant coordinator keeps this
      // optional so it remains usable as a narrow source-only seam.
      await this.#options.audit?.record(turnAuditEntry('turn.start', input, callId));
      this.#emit(pluginOllamaModelStartEvent(eventContext));

      let completion;
      let completedAudit = false;
      try {
        if (this.#options.toolLoop) {
          completion = (await this.#options.toolLoop.run({
            chatId: input.chatId,
            turnId: callId,
            locality: 'local',
            model: input.model,
            messages: promptMessages,
            contextTokens: input.contextTokens,
            ...(input.effort === undefined ? {} : { effort: input.effort }),
            signal: input.signal,
          })).completion;
        } else {
          completion = await this.#options.ollama.complete({
            model: input.model,
            messages: promptMessages,
            contextTokens: input.contextTokens,
            ...(input.effort === undefined ? {} : { effort: input.effort }),
            signal: input.signal,
          });
        }
        // Record the successful local completion before persisting/announcing
        // it. If the audit boundary is unavailable, the response is withheld.
        await this.#options.audit?.record(turnAuditEntry('turn.end', input, callId, completion.doneReason === 'length' ? 'length' : 'completed'));
        completedAudit = true;
      } catch (error) {
        if (!completedAudit) {
          const outcome = input.signal.aborted || (error instanceof Error && error.name === 'AbortError') ? 'cancelled' : 'error';
          try {
            await this.#options.audit?.record(turnAuditEntry('turn.end', input, callId, outcome));
          } catch {
            // Preserve the original model/audit failure; a future route can
            // report it without exposing implementation detail in the event.
          }
        }
        this.#emit(failedEvent(callId, input.contextTokens, input.signal.aborted || (error instanceof Error && error.name === 'AbortError')));
        throw error;
      }

      let assistant;
      try {
        assistant = await this.#options.chats.append(input.chatId, 'assistant', completion.text);
      } catch (error) {
        this.#emit(failedEvent(callId, input.contextTokens, false));
        throw error;
      }
      for (const event of pluginOllamaCompletionEvents(completion, eventContext)) this.#emit(event);
      return { assistant, completion };
    });
  }

  #emit(event: PluginEngineTurnEvent): void {
    this.#options.emit?.(event);
  }
}
