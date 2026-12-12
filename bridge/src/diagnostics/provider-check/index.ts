import { createRuntime } from '../../application/bridge-runtime/index.ts';
import type { BridgeEvent } from '../../chats/chat-event-log/index.ts';
import { shutdown } from '../../http/bridge-http-server/index.ts';
import { loadOrCreateTokens } from '../../security/token-authentication/index.ts';
import type { CheckOutput, ProviderCheckOptions } from './types.ts';

export type { ProviderCheckOptions } from './types.ts';

function diagnosticPrompt(pageTitle: string, webSearchEnabled: boolean): string {
  if (webSearchEnabled) return 'Search the web for the latest Logseq desktop release. Reply with its version number and the link you found it at, nothing else.';
  return `Use the get_page tool to read the page "${pageTitle}". Then reply with only the number of top-level blocks you can see, as digits.`;
}

function reportEvent(output: CheckOutput, event: BridgeEvent): void {
  if (event.type === 'tool.start') output(`tool:   ${String(event.data.label)}`);
  if (event.type === 'tool.end') output(`        → ${event.data.ok ? 'ok' : 'error'}: ${String(event.data.summary)}${event.data.hiddenCount ? ` (${String(event.data.hiddenCount)} hidden)` : ''}`);
  if (event.type === 'notice') output(`notice: ${String(event.data.message)}`);
  if (event.type === 'error') output(`error:  ${String(event.data.message)}`);
}

export function formatDiagnosticCommand(binaryPath: string, commandArguments: readonly string[]): string {
  return `${binaryPath} ${commandArguments.map((argument) => (argument === '' ? '""' : /\s/.test(argument) ? JSON.stringify(argument) : argument)).join(' ')}`;
}

/** Runs one constrained, end-to-end provider diagnostic through the regular bridge path. */
export async function runProviderCheck(options: ProviderCheckOptions): Promise<boolean> {
  const output = options.out ?? ((line: string) => process.stdout.write(line + '\n'));
  const tokens = await loadOrCreateTokens(options.paths.tokens);
  const runtime = await createRuntime({ config: options.config, paths: options.paths, tokens });
  const port = await runtime.listen(0);
  output(`bridge (temporary) on 127.0.0.1:${port}`);
  output(`command: ${options.commandLine(runtime, port)}`);

  const chat = await runtime.store.create(`check-${options.providerId}`);
  const events: BridgeEvent[] = [];
  runtime.turns.eventLog(chat.id).subscribe((event) => {
    events.push(event);
    reportEvent(output, event);
  });
  const startedAt = Date.now();
  const { done } = await runtime.turns.start(chat.id, {
    text: diagnosticPrompt(options.page, options.web === true),
    providerId: options.providerId,
    model: options.model,
    effort: options.effort,
    contextUuids: [],
    ...(options.web === true ? { web: true } : {}),
  });
  await done;

  const replyText = events.filter((event) => event.type === 'text.delta').map((event) => String(event.data.text)).join('');
  const turnEndEvent = events.find((event) => event.type === 'turn.end');
  const usedToolSuccessfully = events.some((event) => event.type === 'tool.end' && event.data.ok === true);
  output(`answer: ${replyText.trim() || '(none)'}`);
  output(`result: ${String(turnEndEvent?.data.stopReason)} in ${((Date.now() - startedAt) / 1000).toFixed(1)} s${turnEndEvent?.data.usage ? ` usage ${JSON.stringify(turnEndEvent.data.usage)}` : ''}`);
  await shutdown(runtime.server);

  const succeeded = turnEndEvent?.data.stopReason === 'end' && usedToolSuccessfully && replyText.trim() !== '';
  output(succeeded ? `\ncheck-${options.providerLabel}: OK` : `\ncheck-${options.providerLabel}: FAILED${!usedToolSuccessfully ? ' (no successful tool call)' : ''}`);
  return succeeded;
}
