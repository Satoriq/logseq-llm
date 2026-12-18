import type { ApprovalRequest } from '../approvals/approval-queue/index.ts';
import { isRecord } from '../../../core/src/shared/guards.ts';
import { buildGraph } from '../application/bridge-runtime/index.ts';
import { AuditLog } from '../observability/audit-log/index.ts';
import type { ToolContext, ToolDef } from '../tools/tool-contracts/index.ts';
import { print, readFlagValue } from './command-arguments.ts';
import type { CommandContext } from './command-arguments.ts';

const USAGE = "usage: tool <name> ['<json args>'] [--as cloud|local]";
const PREVIEW_DECISION = { decision: 'reject', reason: 'user', note: 'preview only' } as const;

/** `tool <name>`: runs one tool from the Terminal and shows what a model would see. */
export async function runToolCommand({ args, config, paths }: CommandContext): Promise<void> {
  const [name, jsonText] = args;
  if (name === undefined || name.startsWith('--')) throw new Error(USAGE);

  const locality = readFlagValue(args, '--as') ?? 'cloud';
  if (locality !== 'cloud' && locality !== 'local') throw new Error('--as must be cloud or local');

  const toolArguments = parseToolArguments(jsonText !== undefined && !jsonText.startsWith('--') ? jsonText : '{}');
  const graph = buildGraph(config, { paths });
  const tool: ToolDef | undefined = [...graph.tools, ...(graph.localTools ?? [])].find(
    (candidate) => candidate.name === name,
  );
  if (!tool) throw new Error(`unknown tool "${name}" (see: tools)`);

  const output = await tool.run(toolArguments, { locality, approve: previewCard });
  print(output.text);
  process.stderr.write(
    `--- ${locality} view: ${output.sentUuids.length} item(s) sent, ${output.hiddenCount} hidden by the privacy filter\n`,
  );
  await new AuditLog(paths.audit).record({
    kind: 'tool',
    chatId: 'cli',
    tool: tool.name,
    locality,
    sentUuids: output.sentUuids,
    hiddenCount: output.hiddenCount,
  });
}

function parseToolArguments(text: string): Record<string, unknown> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('tool arguments must be JSON, e.g. \'{"title":"AI Test"}\'');
  }

  if (!isRecord(parsed)) throw new Error('tool arguments must be a JSON object');

  return parsed;
}

/** Write tools: print the approval card, then decline. Applying a change needs the panel. */
const previewCard: NonNullable<ToolContext['approve']> = (request) => {
  print('--- approval card (preview only; writes are applied from the panel)');
  print(request.title);
  print(`where: ${request.target}`);
  print(cardBodyText(request.body));
  for (const warning of request.warnings) print(`warning: ${warning}`);
  print('---');
  return Promise.resolve({
    view: { ...request, id: 'preview', chatId: 'cli', turnId: 'cli', createdAt: Date.now() },
    decision: PREVIEW_DECISION,
  });
};

function cardBodyText(body: ApprovalRequest['body']): string {
  switch (body.kind) {
    case 'diff':
      return beforeAfterText(body);
    case 'diffs':
      return body.items.map(beforeAfterText).join('\n');
    case 'banned':
      return body.items.map((item) => `matched ${item.matches.join(', ')}: ${item.text}`).join('\n');
    case 'blocks':
    case 'remove':
    case 'text':
      return body.text;
  }
}

function beforeAfterText(change: { before: string; after: string }): string {
  return `before: ${change.before}\nafter:  ${change.after}`;
}
