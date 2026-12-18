import { createRuntime } from '../../application/bridge-runtime/index.ts';
import type { Runtime } from '../../application/bridge-runtime/index.ts';
import type { BridgeEvent } from '../../chats/chat-event-log/index.ts';
import { shutdown } from '../../http/bridge-http-server/index.ts';
import { loadOrCreateTokens } from '../../security/token-authentication/index.ts';
import type { CheckOutput, ProviderCheckOptions } from './types.ts';
import { MS_PER_SECOND } from '../../../../core/src/shared/units.ts';

const ANY_WHITESPACE = /\s/;

export type { ProviderCheckOptions } from './types.ts';

function diagnosticPrompt(pageTitle: string, webSearchEnabled: boolean): string {
  if (webSearchEnabled) {
    return 'Search the web for the latest Logseq desktop release. Reply with its version number and the link you found it at, nothing else.';
  }

  return `Use the get_page tool to read the page "${pageTitle}". Then reply with only the number of top-level blocks you can see, as digits.`;
}

function reportEvent(output: CheckOutput, event: BridgeEvent): void {
  if (event.type === 'tool.start') output(`tool:   ${String(event.data.label)}`);

  if (event.type === 'tool.end') {
    output(
      `        → ${event.data.ok ? 'ok' : 'error'}: ${String(event.data.summary)}${event.data.hiddenCount ? ` (${String(event.data.hiddenCount)} hidden)` : ''}`,
    );
  }

  if (event.type === 'notice') output(`notice: ${String(event.data.message)}`);
  if (event.type === 'error') output(`error:  ${String(event.data.message)}`);
}

function quoteArgument(argument: string): string {
  return argument === '' || ANY_WHITESPACE.test(argument) ? JSON.stringify(argument) : argument;
}

export function formatDiagnosticCommand(binaryPath: string, commandArguments: readonly string[]): string {
  return `${binaryPath} ${commandArguments.map(quoteArgument).join(' ')}`;
}

/** Runs one constrained, end-to-end provider diagnostic through the regular bridge path. */
export async function runProviderCheck(options: ProviderCheckOptions): Promise<boolean> {
  const output = options.out ?? ((line: string) => process.stdout.write(`${line}\n`));
  const tokens = await loadOrCreateTokens(options.paths.tokens);
  const runtime = await createRuntime({ config: options.config, paths: options.paths, tokens });
  const port = await runtime.listen(0);
  output(`bridge (temporary) on 127.0.0.1:${port}`);
  output(`command: ${options.commandLine(runtime, port)}`);

  const startedAt = Date.now();
  const events = await runDiagnosticTurn(runtime, options, output);
  const summary = summarizeTurn(events);
  const seconds = ((Date.now() - startedAt) / MS_PER_SECOND).toFixed(1);
  const usage = summary.usage ? ` usage ${JSON.stringify(summary.usage)}` : '';
  output(`answer: ${summary.reply || '(none)'}`);
  output(`result: ${String(summary.stopReason)} in ${seconds} s${usage}`);
  await shutdown(runtime.server);

  const hasSucceeded = summary.stopReason === 'end' && summary.hasUsedTool && summary.reply !== '';
  const missingTool = summary.hasUsedTool ? '' : ' (no successful tool call)';
  output(`\ncheck-${options.providerLabel}: ${hasSucceeded ? 'OK' : `FAILED${missingTool}`}`);
  return hasSucceeded;
}

async function runDiagnosticTurn(
  runtime: Runtime,
  options: ProviderCheckOptions,
  output: (line: string) => void,
): Promise<BridgeEvent[]> {
  const chat = await runtime.store.create(`check-${options.providerId}`);
  const events: BridgeEvent[] = [];
  runtime.turns.eventLog(chat.id).subscribe((event) => {
    events.push(event);
    reportEvent(output, event);
  });
  const { done } = await runtime.turns.start(chat.id, {
    text: diagnosticPrompt(options.page, options.web === true),
    providerId: options.providerId,
    model: options.model,
    effort: options.effort,
    contextUuids: [],
    ...(options.web === true ? { web: true } : {}),
  });
  await done;
  return events;
}

function summarizeTurn(events: readonly BridgeEvent[]): {
  reply: string;
  stopReason: unknown;
  usage: unknown;
  hasUsedTool: boolean;
} {
  const turnEnd = events.find((event) => event.type === 'turn.end');
  const reply = events
    .filter((event) => event.type === 'text.delta')
    .map((event) => String(event.data.text))
    .join('')
    .trim();
  return {
    reply,
    stopReason: turnEnd?.data.stopReason,
    usage: turnEnd?.data.usage,
    hasUsedTool: events.some((event) => event.type === 'tool.end' && event.data.ok === true),
  };
}
