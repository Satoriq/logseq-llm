import type { NativeChatMessage, NativeToolDefinition } from '../gpu/native-huggingface-runtime.ts';
import type { PluginOllamaToolRoundRequest } from '../ollama/types.ts';

/** Converts the shared chat request into the browser-local model's messages, and picks the tools it is offered. */

const NEW_CONTENT_REQUEST = /\bnew\b|(?<!\p{L})нов/iu;

const EXISTING_BLOCK_TOOL = /^(?:append_blocks|update_block|remove_blocks|move_blocks|update_tags_and_properties)$/u;

export function asNativeMessages(
  messages: readonly PluginOllamaToolRoundRequest['messages'][number][],
): NativeChatMessage[] {
  return messages.map((message) => {
    if (message.role === 'tool') return { role: 'tool', content: message.content, toolName: message.toolName };

    return {
      role: message.role,
      content: message.content,
      ...('toolCalls' in message && message.toolCalls !== undefined
        ? {
            toolCalls: message.toolCalls.map((call) => ({
              function: { name: call.function.name, arguments: { ...call.function.arguments } },
            })),
          }
        : {}),
    };
  });
}

function asNativeTools(tools: readonly PluginOllamaToolRoundRequest['tools'][number][]): NativeToolDefinition[] {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.function.name,
      description: tool.function.description,
      parameters: { ...tool.function.parameters },
    },
  }));
}

/**
 * What a message asks for, by word stems in English and Ukrainian. Stems, not
 * whole words, so "tags", "tagged", "теги", "тегів" or "властивості" count.
 * JavaScript's \b is ASCII-only, so a Cyrillic stem only needs no letter before it.
 */
const INTENT_WORDS = {
  graph:
    /\b(?:notes?|graph|pages?|blocks?|journals?|logseq|find|search|read|show|list|outline|look\s+up)\b|(?<!\p{L})(?:нотат|запис|сторін|блок|журнал|щоденник|знайд|знайт|пошук|шука|покаж|прочит|переглян|список|граф)/iu,
  append: /\b(?:append|add(?:s|ed|ing)?|insert)\b|(?<!\p{L})(?:дода|допиш|встав)/iu,
  update:
    /\b(?:update|edit|rewrite|change|fix|replace)\w*\b|(?<!\p{L})(?:зміни|змін|редаг|онов|виправ|перепиш|замін)/iu,
  create: /\bcreat\w*\b|\bnew\s+page\b|(?<!\p{L})(?:створ|нов(?:а|у)\s+сторін)/iu,
  rename: /\brenam\w*\b|(?<!\p{L})переймену/iu,
  remove: /\b(?:delete|remove|erase)\w*\b|(?<!\p{L})(?:видал|вилуч|прибер|стер)/iu,
  move: /\bmov(?:e|es|ed|ing)\b|(?<!\p{L})(?:перемісти|перенес|пересун)/iu,
  metadata:
    /\b(?:tag\w*|propert(?:y|ies)|status|priority|deadline|scheduled|label\w*)\b|(?:^|\s)#[^\s#]|(?<!\p{L})(?:тег|мітк|теґ|властивост|статус|пріоритет|дедлайн|термін)/iu,
} as const;

type ToolDefinitions = readonly PluginOllamaToolRoundRequest['tools'][number][];

/** The tools each intent needs. Pages are found by title, so tagging also searches. */
const INTENT_TOOLS: Record<keyof typeof INTENT_WORDS, readonly string[]> = {
  graph: ['search_pages', 'get_page'],
  append: ['append_blocks'],
  update: ['update_block'],
  create: ['create_page'],
  rename: ['rename_page'],
  remove: ['remove_blocks', 'remove_pages'],
  move: ['move_blocks'],
  metadata: ['update_tags_and_properties', 'search_pages'],
};

function neededToolNames(text: string): Set<string> {
  const intents = (Object.keys(INTENT_WORDS) as (keyof typeof INTENT_WORDS)[]).filter((intent) =>
    INTENT_WORDS[intent].test(text),
  );
  const names = new Set(intents.flatMap((intent) => INTENT_TOOLS[intent]));
  // "Add a tag" is a metadata change, not new text, unless the message asks
  // for something new (append_blocks costs ~320 of the 1,536 tokens).
  if (intents.includes('metadata') && !NEW_CONTENT_REQUEST.test(text)) names.delete('append_blocks');

  // Block-targeted writes need a reviewed read first to obtain a block handle.
  if ([...names].some((name) => EXISTING_BLOCK_TOOL.test(name))) names.add('get_page');

  return names;
}

/**
 * Qwen's chat template serializes every offered schema into the prompt, and
 * the whole prompt has 1,536 tokens (NATIVE_CHAT_MAX_PROMPT_TOKENS). Offer
 * only the small, relevant subset; tool execution still independently
 * validates every requested call.
 */
export function selectedNativeTools(
  text: string,
  tools: ToolDefinitions | undefined,
): NativeToolDefinition[] | undefined {
  if (!tools || tools.length === 0) return undefined;

  const names = neededToolNames(text);
  return names.size === 0 ? undefined : asNativeTools(tools.filter((tool) => names.has(tool.function.name)));
}
