import { readRecord, readText } from '../../../../core/src/shared/field-readers.ts';
import { displayLabel } from '../catalog-label.ts';
import { catalogPage } from '../catalog-request.ts';
import type { ModelCatalog } from '../openrouter-catalog/index.ts';
import type { ModelInfo } from '../provider-types.ts';

const ENDPOINTS = {
  anthropic: 'https://api.anthropic.com/v1/models',
  openai: 'https://api.openai.com/v1/models',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/models',
  xai: 'https://api.x.ai/v1/models',
  deepseek: 'https://api.deepseek.com/models',
  mistral: 'https://api.mistral.ai/v1/models',
};
type Source = keyof typeof ENDPOINTS;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const TIMEOUT = 5000;
const GEMINI_PREFIX = /^models\//;
const OPENAI_CHAT = /^(gpt-|o\d|chatgpt-|ft:gpt-)/;
const NON_CHAT =
  /(?:^|[-_.])(embed\w*|tts|audio|transcribe|transcription|realtime|image\w*|imagine|video|moderation|rerank\w*|search|ocr|instruct|live|computer-use|deep-research|diarize|robotics)(?:[-_.]|$)/i;

// Some catalogs publish only IDs. Prefer explicit capabilities where available.
function chatModel(source: Source, entry: unknown): ModelInfo | undefined {
  const model = readRecord(entry);
  const id = source === 'gemini' ? readText(model.name)?.replace(GEMINI_PREFIX, '') : readText(model.id);
  if (!id || !MODEL_ID.test(id) || NON_CHAT.test(id)) return;
  if (!supportsChat(source, id, model)) return;

  const label = displayLabel(model.display_name ?? model.displayName, id);
  return { id, label, efforts: ['auto'] };
}

function supportsChat(source: Source, id: string, model: Record<string, unknown>): boolean {
  if (source === 'openai' && !OPENAI_CHAT.test(id)) return false;
  if (source === 'xai' && !id.startsWith('grok-')) return false;

  if (source === 'gemini') {
    const methods = model.supportedGenerationMethods;
    return Array.isArray(methods) && methods.includes('generateContent');
  }

  const capabilities = readRecord(model.capabilities);
  return capabilities.completion_chat !== false && capabilities.function_calling !== false;
}

function authHeaders(source: Source, key: string): Record<string, string> {
  if (source === 'anthropic') return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  if (source === 'gemini') return { 'x-goog-api-key': key };

  return { authorization: `Bearer ${key}` };
}

export function apiCatalog(source: Source, endpoint = ENDPOINTS[source]): ModelCatalog {
  return {
    async listModels(key, signal, timeoutMs = TIMEOUT) {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
      const url = new URL(endpoint);
      const models: ModelInfo[] = [];
      const seen = new Set<string>();

      while (!seen.has(url.href)) {
        deadline.throwIfAborted();
        seen.add(url.href);
        const page = readRecord(await catalogPage(url.href, authHeaders(source, key), deadline));
        const entries = source === 'gemini' ? page.models : page.data;
        if (!Array.isArray(entries)) throw new Error('Invalid model catalog.');

        for (const entry of entries) {
          const model = chatModel(source, entry);
          if (model) models.push(model);
        }

        if (!advancePage(source, page, url)) return models;
      }

      throw new Error('Incomplete model catalog.');
    },
  };
}

function advancePage(source: Source, page: Record<string, unknown>, url: URL): boolean {
  if (source === 'gemini' && typeof page.nextPageToken === 'string' && page.nextPageToken) {
    url.searchParams.set('pageToken', page.nextPageToken);
  } else if (source === 'anthropic' && page.has_more === true) {
    if (typeof page.last_id !== 'string') throw new Error('Missing model cursor.');

    url.searchParams.set('after_id', page.last_id);
  } else {
    return false;
  }

  return true;
}
