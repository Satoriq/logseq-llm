import type { NativeChatMessage } from '../gpu/native-huggingface-runtime.ts';
import type { PluginOllamaContextPassage } from '../ollama/types.ts';

/** Shortens a chat request until it fits the model's prompt limit. */

/** What the chat template adds around each message, estimated high enough to keep trimming moving. */
const MESSAGE_OVERHEAD_CHARS = 16;

/** Each pass shortens the longest tool result by at least a quarter. */
const MIN_SHORTENING_DIVISOR = 4;

export const CONTEXT_HEADER = 'Retrieved Logseq context (answer from this only when relevant):';

const SHORTENED_MARKER = '\n[shortened to fit the browser-local model]';

/** A tool result is never cut below this; past it, the request is reported as too long. */
const MIN_TOOL_RESULT_CHARS = 400;

function withPassages(content: string, passages: readonly PluginOllamaContextPassage[]): string {
  if (passages.length === 0) return content;

  return `${CONTEXT_HEADER}\n${passages.map((passage) => `[${passage.label}]\n${passage.text}`).join('\n\n')}\n\nUser question:\n${content}`;
}

/**
 * The trimmed view of one request. Context passages go first (least relevant
 * first), then the oldest history, then the longest current-turn tool result
 * is shortened. The system prompt and the current question are never cut.
 */
export class PromptTrimmer {
  readonly #messages: readonly NativeChatMessage[];
  readonly #passages: readonly PluginOllamaContextPassage[];
  readonly #latestUser: number;
  /** The oldest message still sent after the system prompt. */
  #firstKept: number;
  readonly #firstHistory: number;
  #keptPassages: number;
  readonly #shortened = new Map<number, number>();

  constructor(messages: readonly NativeChatMessage[], passages: readonly PluginOllamaContextPassage[]) {
    this.#messages = messages;
    this.#passages = passages;
    this.#latestUser = messages.map((message) => message.role).lastIndexOf('user');
    this.#firstHistory = messages[0]?.role === 'system' ? 1 : 0;
    this.#firstKept = this.#firstHistory;
    this.#keptPassages = this.#latestUser === -1 ? 0 : passages.length;
  }

  messages(): NativeChatMessage[] {
    return this.#messages.flatMap((message, index) =>
      index >= this.#firstHistory && index < this.#firstKept ? [] : [this.#trimmed(message, index)],
    );
  }

  /** Removes the least valuable text left; false when nothing more may be cut. */
  trim(excessChars: number): boolean {
    if (this.#keptPassages > 0) {
      this.#keptPassages -= 1;
      return true;
    }

    return this.#dropHistory(excessChars) || this.#shortenToolResult(excessChars);
  }

  summary(): { passages: number; droppedHistory: number; shortenedToolResults: number } {
    return {
      passages: this.#keptPassages,
      droppedHistory: this.#firstKept - this.#firstHistory,
      shortenedToolResults: this.#shortened.size,
    };
  }

  #trimmed(message: NativeChatMessage, index: number): NativeChatMessage {
    if (index === this.#latestUser) {
      return { ...message, content: withPassages(message.content, this.#passages.slice(0, this.#keptPassages)) };
    }

    return this.#shortened.has(index)
      ? { ...message, content: message.content.slice(0, this.#shortened.get(index)) + SHORTENED_MARKER }
      : message;
  }

  #dropHistory(excessChars: number): boolean {
    if (this.#latestUser <= this.#firstKept) return false;

    let removed = 0;

    while (this.#latestUser > this.#firstKept && removed < excessChars) {
      removed += (this.#messages[this.#firstKept]?.content.length ?? 0) + MESSAGE_OVERHEAD_CHARS;
      this.#firstKept += 1;
    }

    // Keep the remaining history user-led, as every chat template expects.
    while (this.#latestUser > this.#firstKept && this.#messages[this.#firstKept]?.role !== 'user') this.#firstKept += 1;

    return true;
  }

  /** The current turn's longest tool result, at its present length. */
  #longestToolResult(): { index: number; length: number } {
    let longest = { index: -1, length: 0 };

    for (const [index, message] of this.#messages.entries()) {
      if (index <= this.#latestUser || message.role !== 'tool') continue;

      const length = this.#shortened.get(index) ?? message.content.length;
      if (length > longest.length) longest = { index, length };
    }

    return longest;
  }

  #shortenToolResult(excessChars: number): boolean {
    const { index, length } = this.#longestToolResult();
    if (length <= MIN_TOOL_RESULT_CHARS) return false;

    const cut = Math.max(excessChars, Math.ceil(length / MIN_SHORTENING_DIVISOR));
    this.#shortened.set(index, Math.max(MIN_TOOL_RESULT_CHARS, length - cut));
    return true;
  }
}
