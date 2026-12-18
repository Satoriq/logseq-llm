import { readWarningCode, type WarningCode } from '../../../../core/src/contracts/warning-codes.ts';
import { PANEL_VERSION } from '../../metadata/panel-version.ts';
import { readWorkLimits } from '../../../../core/src/contracts/work-limits.ts';

export type WarningContext = {
  code?: WarningCode;
  source:
    | 'send'
    | 'chat'
    | 'limit-question'
    | 'queue'
    | 'attachment'
    | 'catalog'
    | 'connection'
    | 'settings'
    | 'bridge-read'
    | 'api-watchdog'
    | 'plan'
    | 'gpu'
    | 'index'
    | 'local-chat';
  provider?: string;
  catalogProviders?: string[];
  model?: string;
  effort?: string;
  status?: number;
  contextWindowTokens?: number;
  inputCharacters?: number;
  attachments?: number;
  error?: unknown;
  elapsedMs?: number;
  timeoutMs?: number;
  used?: number;
  turnId?: string;
};
const PROVIDER = /^(?:claude|codex|ollama|anthropic|openai|gemini|deepseek|xai|openrouter|mistral|native|plugin|echo)$/;
const PUBLIC_MODEL =
  /^(?:gpt-\d|o\d|claude-|gemini-|grok-|deepseek-|mistral-)[a-z0-9._-]*$|^(?:opus|sonnet|haiku|fable|default)$/i;
const VERSION = /^\d+(?:\.\d+){1,3}$/;
const EFFORT = /^(?:auto|off|minimal|low|medium|high|xhigh|max|ultra)$/;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const HTTP = /\bHTTP (\d{3})\b/i;
const MEASURE =
  /\b\d{1,10}(?:\.\d+)? (?:ms|s|seconds|minutes|rounds?|attempts?|lines|characters|tokens|items|bytes|MiB|MB|GB)\b|\bRetrying \d+ of \d+|\b\d+%/gi;
const FRAME = /\bindex\.js:\d+:\d+(?=\)?$)/gm;
const PLATFORM = /Windows|Macintosh|Android|Linux|iPhone|iPad/i;
const CHROME = /Chrome\/\d+(?:\.\d+){0,3}/;
const REASONS = [
  /WebGPU|GPU|allocation failed|not supported|unavailable|out of memory/i,
  /attached notes|graph read|selected notes|cloud consultation|model discovery/i,
  /invalid JSON|invalid settings|must be a whole number|network error|failed to fetch/i,
  /could not be saved|failed to load|attachment limit|request too large|context_length_exceeded/i,
  /unknown (?:backup )?model/i,
  /model (?:list|listing|catalog)/i,
  /rate limit/i,
  /queue limit/i,
  /memory limit/i,
  /context (?:limit|budget|window|length)/i,
  /output limit|result limit|max(?:imum)?[ _-](?:context|lines|tokens)|too many lines|cut off/i,
  /paid API limit/i,
  /timeout|timed out/i,
  /retrying|automatic retries are exhausted/i,
  /too large|larger than/i,
  /truncated|omitted/i,
  /resource warning/i,
  /bridge RAM/i,
  /chat storage/i,
  /disk space/i,
  /unauthorized|forbidden/i,
  /could not (?:reach|refresh|save|send|list)/i,
  /connection lost|reconnecting/i,
  /ENOSPC|ENOMEM|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EACCES|EPIPE/i,
  /limit/i,
];
// Only complete, known application messages may pass verbatim. Provider errors can echo prompts.
const KNOWN = [
  /^Request timed out after \d+ ms\. (?:Check the Bridge or increase the timeout in Settings\.|The Bridge may still be working\. Check the chat before resending\.)$/,
  /^Paid API limit reached after \d+ rounds\. Review completed tools before continuing\. Change Paid API rounds in Settings to allow more\.$/,
  /^Attached notes omitted because (?:the graph could not be read\. Check Logseq and the graph timeout|the context budget is zero\. Check Limits and timeouts)\.$/,
  /^Could not send: (?:Queue limit reached \(\d+\)\. Increase it under Limits and timeouts\.|Request too large\. The limit is [\d,]+ bytes including encoded attachments\.)$/,
  /^Claude could not list its models\. Retry shortly or choose a CLI alias\.$/,
  /^Could not refresh the Ollama model list\. Check Ollama or increase the discovery timeout\.$/,
  /^New input may exceed the estimated [\d,]+ token window\. Automatic notes and memory were omitted\. If the CLI cannot compact, split the input\.$/,
  /^The context window limit was reached\. Reduce attachments\.$/,
  /^The Codex model listing (?:timed out|exceeded the Bridge output limit)\. Retry shortly or choose Automatic with Auto effort\.$/,
  /^Cloud consultation timeout reached\. Still waiting for the same answer\. Use Stop to cancel\.$/,
  /^Graph read timed out\. Increase the Logseq CLI timeout in Limits and timeouts\.$/,
  /^The reply reached the length limit and was cut off\.$/,
  /^The reply could not be saved\. Copy it now and check disk space and file permissions\.$/,
  /^Limits could not be saved to the Bridge\.$/,
  /^Paid API timeout warning$/,
  /^Claude plan limit$/,
  /^Bridge read timed out after \d+ ms\. Retrying \d+ of \d+\.$/,
  /^Graph read timed out\. Retrying \d+ of \d+\.$/,
  /^Paid API timeout reached\. The same request is still running and may incur charges\. Use Stop to cancel or change Limits and timeouts\.$/,
  /^Memory limit reached\. Only part of the page is in this prompt\. Use read_memory for more or adjust Memory in Settings\.$/,
  /^Context limit reached\. Selected notes were truncated at \d+ characters\. Ask for the remaining blocks or adjust the attached notes percentage\.$/,
  /^Resource warning\. (?:Bridge RAM|Chat storage) reached \d+ GB\. Work continues\. Review usage in Settings or remove unneeded chats\.$/,
  /^Queue limit reached \(\d+\)\. Increase it under Limits and timeouts\.$/,
];

function describe(message: string) {
  const reasons = REASONS.flatMap((pattern) => message.match(pattern)?.[0] ?? []);
  return {
    message: KNOWN.some((pattern) => pattern.test(message))
      ? message
      : reasons.join(', ') || 'Unrecognized warning (private text omitted)',
    measurements: message.match(MEASURE) ?? [],
    http: HTTP.exec(message)?.[1],
  };
}

function limits(settings: unknown) {
  try {
    return readWorkLimits(settings);
  } catch {
    return 'invalid settings';
  }
}

function selection({ provider, model, effort, turnId }: WarningContext) {
  return {
    provider: provider && PROVIDER.test(provider) ? provider : undefined,
    model: model && PUBLIC_MODEL.test(model) ? model : undefined,
    effort: effort && EFFORT.test(effort) ? effort : undefined,
    turnId: turnId && UUID.test(turnId) ? turnId : undefined,
  };
}

function runtime(error: unknown) {
  const agent = globalThis.navigator?.userAgent ?? '';
  const stack = error instanceof Error ? error.stack : new Error().stack;
  return { platform: PLATFORM.exec(agent)?.[0], browser: CHROME.exec(agent)?.[0], frames: stack?.match(FRAME) ?? [] };
}

export type Environment = { settings: unknown; host?: string; bridge?: string; plugin?: string };

export function warningLine(message: string, context: WarningContext, env: Environment): string {
  const { source, status, elapsedMs, timeoutMs, used } = context;
  return JSON.stringify({
    time: new Date().toISOString(),
    source,
    code: readWarningCode(context.code),
    panel: PANEL_VERSION,
    logseq: env.host && VERSION.test(env.host) ? env.host : undefined,
    ...runtime(context.error),
    contextWindowTokens: context.contextWindowTokens,
    inputCharacters: context.inputCharacters,
    attachments: context.attachments,
    plugin: env.plugin && VERSION.test(env.plugin) ? env.plugin : undefined,
    bridge: env.bridge && VERSION.test(env.bridge) ? env.bridge : undefined,
    ...selection(context),
    catalogProviders: context.catalogProviders?.filter((id) => PROVIDER.test(id)),
    ...describe(message),
    status,
    elapsedMs,
    timeoutMs,
    used,
    limits: limits(env.settings),
  });
}
