import { apiCatalog } from './catalog.ts';
import { anthropicMessagesAdapter } from '../anthropic-wire/index.ts';
import { chatCompletionsAdapter, openRouterChatCompletionsAdapter } from '../chat-completions-wire/index.ts';
import { OpenRouterModelCatalog } from '../openrouter-catalog/index.ts';
import { responsesApiAdapter } from '../responses-wire.ts';
import type { Effort } from '../provider-types.ts';
import type { ApiPreset } from './types.ts';

const CLAUDE_EFFORTS: Effort[] = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'];
const GPT_EFFORTS: Effort[] = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'];
/** For a model whose effort can't be chosen, or isn't known. */
export const AUTO_EFFORT_ONLY: Effort[] = ['auto'];

export const API_PRESETS: ApiPreset[] = [
  {
    id: 'anthropic',
    label: 'Claude API',
    key: 'anthropic',
    modelCatalog: apiCatalog('anthropic'),
    keysPage: 'https://platform.claude.com/settings/keys',
    url: 'https://api.anthropic.com/v1/messages',
    protocolAdapter: anthropicMessagesAdapter,
    models: [
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: CLAUDE_EFFORTS },
      {
        id: 'claude-sonnet-5-5',
        label: 'Claude Sonnet 5.5',
        efforts: ['auto', 'off', 'low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'claude-haiku-5-5',
        label: 'Claude Haiku 5.5',
        efforts: ['auto', 'off', 'low', 'medium', 'high', 'xhigh', 'max'],
      },
      { id: 'claude-fable-5-1', label: 'Claude Fable 5.1', efforts: CLAUDE_EFFORTS },
    ],
  },
  {
    id: 'openai',
    label: 'OpenAI API',
    key: 'openai',
    modelCatalog: apiCatalog('openai'),
    keysPage: 'https://platform.openai.com/api-keys',
    url: 'https://api.openai.com/v1/responses',
    protocolAdapter: responsesApiAdapter,
    sendEffort: true,
    models: [
      { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', efforts: GPT_EFFORTS },
      { id: 'gpt-6-astra', label: 'GPT-6 Astra', efforts: GPT_EFFORTS },
      {
        id: 'gpt-6.1-terra',
        label: 'GPT-6.1 Terra',
        efforts: ['auto', 'off', 'low', 'medium', 'high', 'xhigh', 'max'],
      },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna', efforts: ['auto', 'off', 'low', 'medium', 'high', 'xhigh', 'max'] },
    ],
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    key: 'gemini',
    modelCatalog: apiCatalog('gemini'),
    keysPage: 'https://aistudio.google.com/apikey',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    protocolAdapter: chatCompletionsAdapter,
    sendEffort: true,
    models: [
      { id: 'gemini-4-argon', label: 'Gemini 4 Argon', efforts: ['auto', 'low', 'medium', 'high'] },
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', efforts: ['auto', 'low', 'medium', 'high'] },
      { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', efforts: ['auto', 'low', 'medium', 'high'] },
    ],
  },
  {
    id: 'xai',
    label: 'xAI Grok',
    key: 'xai',
    modelCatalog: apiCatalog('xai'),
    keysPage: 'https://console.x.ai',
    url: 'https://api.x.ai/v1/responses',
    protocolAdapter: responsesApiAdapter,
    models: [
      { id: 'grok-4.7', label: 'Grok 4.7', efforts: AUTO_EFFORT_ONLY },
      { id: 'grok-4.6', label: 'Grok 4.6', efforts: AUTO_EFFORT_ONLY },
    ],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    key: 'deepseek',
    modelCatalog: apiCatalog('deepseek'),
    keysPage: 'https://platform.deepseek.com/api_keys',
    url: 'https://api.deepseek.com/chat/completions',
    protocolAdapter: chatCompletionsAdapter,
    // With tools, its thinking mode needs all earlier reasoning sent back, and chats keep only text.
    extraBody: { thinking: { type: 'disabled' } },
    models: [
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', efforts: AUTO_EFFORT_ONLY },
      { id: 'deepseek-flash', label: 'DeepSeek Flash', efforts: AUTO_EFFORT_ONLY },
    ],
  },
  {
    id: 'mistral',
    label: 'Mistral',
    key: 'mistral',
    modelCatalog: apiCatalog('mistral'),
    keysPage: 'https://console.mistral.ai/api-keys',
    url: 'https://api.mistral.ai/v1/chat/completions',
    protocolAdapter: chatCompletionsAdapter,
    namedResults: true,
    models: [
      { id: 'mistral-large-latest', label: 'Mistral Large', efforts: AUTO_EFFORT_ONLY },
      { id: 'mistral-medium-latest', label: 'Mistral Medium', efforts: AUTO_EFFORT_ONLY },
      { id: 'mistral-small-latest', label: 'Mistral Small', efforts: AUTO_EFFORT_ONLY },
    ],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    key: 'openrouter',
    keysPage: 'https://openrouter.ai/settings/keys',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    protocolAdapter: openRouterChatCompletionsAdapter,
    // Do not silently route a tool/reasoning request to an endpoint that ignores either field.
    extraBody: { provider: { require_parameters: true } },
    sendEffort: true,
    modelCatalog: new OpenRouterModelCatalog(),
    models: [{ id: 'openrouter/auto', label: 'Auto', efforts: AUTO_EFFORT_ONLY }],
  },
];
