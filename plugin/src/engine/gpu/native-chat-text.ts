/**
 * Pure text handling for browser-local chat models. Transformers.js returns
 * plain decoded text: it applies the chat template (tools included) but never
 * parses tool calls or reasoning back out. Qwen-family models write calls as
 * `<tool_call>{json}</tool_call>` and reasoning as `<think>...</think>`, which
 * must become structured data or stay hidden, never shown as answer text.
 */
import { parseJson } from '../../shared/json-utils.ts';
import type { NativeToolCall } from './native-huggingface-runtime.ts';

/** Stateful (global): every exec call must set lastIndex first. */
const HIDDEN_OPENING_TAG = /<(think|tool_call)>/gu;
const HIDDEN_TAG = /<\/?(?:think|tool_call)>/gu;
const HIDDEN_TAG_WITH_NAME = /<(think|tool_call)>|<\/(?:think|tool_call)>/u;

const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/u;
const HIDDEN_TAGS = ['think', 'tool_call'] as const;
type HiddenTag = (typeof HIDDEN_TAGS)[number];

const THINK_OPEN = '<think>';
const THINK_CLOSE = '</think>';

function plainObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** One `<tool_call>` body: `{"name", "arguments"}` or `{"function": {...}}`; arguments may be a JSON string. */
export function nativeToolCallFromJson(body: string): NativeToolCall | null {
  const outer = plainObject(parseJson(body.trim()));
  const call = plainObject(outer?.function) ?? outer;
  if (typeof call?.name !== 'string' || !TOOL_NAME.test(call.name)) return null;

  const given = call.arguments ?? call.parameters ?? {};
  const callArguments = plainObject(typeof given === 'string' ? parseJson(given) : given);
  return callArguments ? { function: { name: call.name, arguments: callArguments } } : null;
}

export type ParsedNativeAssistantText = { text: string; thinking?: string; toolCalls: NativeToolCall[] };

type HiddenSection = { tag: HiddenTag; body: string; closed: boolean; start: number; end: number };

/** The next `<think>` or `<tool_call>` section at or after `from`; an unclosed one runs to the end. */
function nextHiddenSection(source: string, from: number): HiddenSection | null {
  HIDDEN_OPENING_TAG.lastIndex = from;
  const open = HIDDEN_OPENING_TAG.exec(source);
  if (!open) return null;

  const tag = open[1] as HiddenTag;
  const closeTag = `</${tag}>`;
  const bodyStart = open.index + open[0].length;
  const close = source.indexOf(closeTag, bodyStart);
  const closed = close !== -1;
  return {
    tag,
    body: source.slice(bodyStart, closed ? close : source.length),
    closed,
    start: open.index,
    end: closed ? close + closeTag.length : source.length,
  };
}

/** Some templates open <think> in the prompt, so the reply may start inside it. */
function splitLeadingReasoning(source: string): { reasoning: string; rest: string } {
  const close = source.indexOf(THINK_CLOSE);
  const open = source.indexOf(THINK_OPEN);
  return close === -1 || (open !== -1 && open < close)
    ? { reasoning: '', rest: source }
    : { reasoning: source.slice(0, close), rest: source.slice(close + THINK_CLOSE.length) };
}

/**
 * Splits decoded model output into visible text, reasoning and tool calls.
 * A malformed or truncated `<tool_call>` is dropped (never run, never shown).
 */
export function parseNativeAssistantText(raw: string): ParsedNativeAssistantText {
  const { reasoning, rest } = splitLeadingReasoning(String(raw ?? ''));
  const thoughts = [reasoning];
  const toolCalls: NativeToolCall[] = [];
  let text = '';
  let index = 0;

  for (let section = nextHiddenSection(rest, 0); section; section = nextHiddenSection(rest, index)) {
    text += rest.slice(index, section.start);
    index = section.end;

    if (section.tag === 'think') {
      thoughts.push(section.body);
    } else if (section.closed) {
      const call = nativeToolCallFromJson(section.body);
      if (call) toolCalls.push(call);
    }
  }

  text = (text + rest.slice(index)).replace(HIDDEN_TAG, '').trim();
  const thinking = thoughts.map((thought) => thought.trim()).filter((thought) => thought !== '');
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

      const tag = HIDDEN_TAG_WITH_NAME.exec(this.#buffer);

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
