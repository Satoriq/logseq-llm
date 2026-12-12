/**
 * Pure text handling for browser-local chat models. Transformers.js returns
 * plain decoded text: it applies the chat template (tools included) but never
 * parses tool calls or reasoning back out. Qwen-family models write calls as
 * `<tool_call>{json}</tool_call>` and reasoning as `<think>...</think>`, which
 * must become structured data or stay hidden, never shown as answer text.
 */
import type { NativeToolCall } from './native-huggingface-runtime.ts';

const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/u;
const HIDDEN_TAGS = ['think', 'tool_call'] as const;
type HiddenTag = (typeof HIDDEN_TAGS)[number];

function plainObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** One `<tool_call>` body: `{"name", "arguments"}` or `{"function": {...}}`; arguments may be a JSON string. */
export function nativeToolCallFromJson(body: string): NativeToolCall | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.trim());
  } catch {
    return null;
  }
  const outer = plainObject(parsed);
  const fn = plainObject(outer?.function) ?? outer;
  const name = fn?.name;
  let args: unknown = fn?.arguments ?? fn?.parameters ?? {};
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      return null;
    }
  }
  const argumentsObject = plainObject(args);
  if (typeof name !== 'string' || !TOOL_NAME.test(name) || !argumentsObject) return null;
  return { function: { name, arguments: argumentsObject } };
}

export type ParsedNativeAssistantText = { text: string; thinking?: string; toolCalls: NativeToolCall[] };

/**
 * Splits decoded model output into visible text, reasoning and tool calls.
 * A malformed or truncated `<tool_call>` is dropped (never run, never shown).
 */
export function parseNativeAssistantText(raw: string): ParsedNativeAssistantText {
  let source = String(raw ?? '');
  const thinking: string[] = [];
  const toolCalls: NativeToolCall[] = [];
  // Some templates open <think> in the prompt, so the reply may start inside it.
  const strayClose = source.indexOf('</think>');
  const firstOpen = source.indexOf('<think>');
  if (strayClose !== -1 && (firstOpen === -1 || strayClose < firstOpen)) {
    if (source.slice(0, strayClose).trim() !== '') thinking.push(source.slice(0, strayClose).trim());
    source = source.slice(strayClose + '</think>'.length);
  }
  let text = '';
  let index = 0;
  const opening = /<(think|tool_call)>/gu;
  while (index < source.length) {
    opening.lastIndex = index;
    const open = opening.exec(source);
    if (!open) {
      text += source.slice(index);
      break;
    }
    text += source.slice(index, open.index);
    const tag = open[1] as HiddenTag;
    const closeTag = `</${tag}>`;
    const bodyStart = open.index + open[0].length;
    const close = source.indexOf(closeTag, bodyStart);
    const body = source.slice(bodyStart, close === -1 ? source.length : close);
    if (tag === 'think') {
      if (body.trim() !== '') thinking.push(body.trim());
    } else if (close !== -1) {
      const call = nativeToolCallFromJson(body);
      if (call) toolCalls.push(call);
    }
    index = close === -1 ? source.length : close + closeTag.length;
  }
  text = text.replace(/<\/?(?:think|tool_call)>/gu, '').trim();
  return { text, ...(thinking.length === 0 ? {} : { thinking: thinking.join('\n\n') }), toolCalls };
}

/** Length of the longest suffix of `text` that is a proper prefix of `tag`. */
function partialTagSuffix(text: string, tag: string): number {
  for (let length = Math.min(tag.length - 1, text.length); length > 0; length -= 1) {
    if (text.endsWith(tag.slice(0, length))) return length;
  }
  return 0;
}

const TAG_TOKENS = HIDDEN_TAGS.flatMap((tag) => [`<${tag}>`, `</${tag}>`]);

/**
 * Streaming counterpart of `parseNativeAssistantText`: passes visible text
 * through as it arrives and holds back anything inside `<think>`/`<tool_call>`
 * (and any trailing fragment that could still become such a tag).
 */
export class NativeVisibleTextFilter {
  #buffer = '';
  #hidden: HiddenTag | null = null;

  push(chunk: string): string {
    this.#buffer += String(chunk ?? '');
    return this.#drain(false);
  }

  /** End of generation: release held-back visible text, drop an unclosed hidden block. */
  flush(): string {
    return this.#drain(true);
  }

  #drain(final: boolean): string {
    let visible = '';
    for (;;) {
      if (this.#hidden) {
        const closeTag = `</${this.#hidden}>`;
        const close = this.#buffer.indexOf(closeTag);
        if (close === -1) {
          const keep = final ? 0 : partialTagSuffix(this.#buffer, closeTag);
          this.#buffer = keep === 0 ? '' : this.#buffer.slice(-keep);
          return visible;
        }
        this.#buffer = this.#buffer.slice(close + closeTag.length);
        this.#hidden = null;
        continue;
      }
      const tag = /<(think|tool_call)>|<\/(?:think|tool_call)>/u.exec(this.#buffer);
      if (tag) {
        visible += this.#buffer.slice(0, tag.index);
        if (tag[1]) this.#hidden = tag[1] as HiddenTag;
        this.#buffer = this.#buffer.slice(tag.index + tag[0].length);
        continue;
      }
      if (final) {
        visible += this.#buffer;
        this.#buffer = '';
        return visible;
      }
      const keep = Math.max(...TAG_TOKENS.map((token) => partialTagSuffix(this.#buffer, token)));
      visible += this.#buffer.slice(0, this.#buffer.length - keep);
      this.#buffer = keep === 0 ? '' : this.#buffer.slice(-keep);
      return visible;
    }
  }
}
