import { deniedCapability } from '../../../../core/src/contracts/capability-policy.ts';
import { EventPolicy } from '../event-policy.ts';
import { SubagentSteps } from '../subagents.ts';
import { WebSearchEvents } from '../web-search-events.ts';
import { readList, readRecord, readText } from '../../../../core/src/shared/field-readers.ts';
import type { Data } from '../../../../core/src/shared/field-readers.ts';
import { MAX_ERROR_TEXT_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { WHITESPACE_RUN } from '../../../../core/src/shared/text-patterns.ts';
import { MCP_SERVER_NAME } from '../../mcp/mcp-endpoint/index.ts';
import type { ModelCallReporter } from '../model-call-reporter.ts';
import { PARAGRAPH_BREAK } from '../provider-constants.ts';
import type { TurnRequest } from '../provider-types.ts';
import { HELPER_LABELS, DELEGATE, delegateTools, WEB_TOOL } from './claude-arguments.ts';
import { contextTokensOf, planUsage, retryNotice } from './claude-usage.ts';
import type { ClaudeEvent } from './types.ts';

// Claude Code renamed Task to Agent in 2.1.63, but stream-json can still use Task.
// Normalize only the exact alias, before both permission and delegate-type checks.
function canonicalTool(name: string): string {
  return name === 'Task' ? 'Agent' : name;
}

function invalidBlock(block: Data) {
  return typeof block.type !== 'string' || (block.type === 'text' && typeof block.text !== 'string');
}

function invalidInventory(tools: unknown) {
  return !Array.isArray(tools) || tools.some((t) => typeof t !== 'string' || !t.trim());
}

const MAX_SEARCH_LABEL_CHARS = 80;

export type ClaudeEventOptions = {
  emit: TurnRequest['emit'];
  reporter: ModelCallReporter;
  /** The only tools claude may have. Any other one ends the turn. */
  expectedTools: ReadonlySet<string>;
  stop: (reason: string) => void;
  /** claude compressed the session on its own (near its limit): earlier pages may be summarized away. */
  contextLost: () => void;
};

/** Turns the events of `claude -p` into the reply, and stops a claude that has any tool but ours. */
export class ClaudeEventReader {
  readonly #policy: EventPolicy;
  invalidJson(): void {
    this.#policy.begin('jsonl');
    this.#policy.report('malformed', 'envelope', 'Invalid JSON line');
  }

  readonly #options: ClaudeEventOptions;
  readonly #text: ReplyBlocks;
  readonly #helpers = new Map<string, { callId: string; finished: boolean }>();
  readonly #agents: SubagentSteps;
  readonly #searches: WebSearchEvents;
  #receivedDeltas = false;
  #lastRetryKind: string | undefined;
  /** claude's last word on the turn. */
  result: ClaudeEvent | null = null;
  /** What the latest API call read: fresh input plus cache. That is the context the model holds now. */
  latestCall: { tokens: number; model?: string } | null = null;

  constructor(options: ClaudeEventOptions) {
    this.#policy = new EventPolicy('claude', options.stop);
    this.#options = options;
    this.#agents = new SubagentSteps(options.emit);
    this.#searches = new WebSearchEvents(options.emit);
    this.#text = new ReplyBlocks(options.emit);
  }

  /** Whether any part of the reply arrived while it was written. */
  get receivedDeltas(): boolean {
    return this.#receivedDeltas;
  }

  readonly #handlers = new Map<string, (event: ClaudeEvent) => void>([
    ['system', (event) => this.#receiveSystem(event)],
    ['stream_event', (event) => this.#receiveStream(readRecord(event.event))],
    ['assistant', (event) => this.#receiveAssistant(event)],
    [
      'user',
      (event) => {
        for (const block of contentBlocks(event)) this.#receiveToolResult(block);
      },
    ],
    [
      'rate_limit_event',
      (event) => {
        if (event.rate_limit_info) {
          this.#options.emit({ type: 'plan.usage', ...planUsage(readRecord(event.rate_limit_info)) });
        }
      },
    ],
    [
      'result',
      (event) => {
        this.result = event;
      },
    ],
  ]);

  receive(event: ClaudeEvent): void {
    if (!this.#policy.begin(event?.type)) return;

    const denied = deniedCapability(event.type);
    if (denied) return this.#policy.report('prohibited', denied, 'Prohibited Claude operation');

    // Nested messages belong to the delegate, including its usage and partial text.
    if (event.parent_tool_use_id !== undefined && event.parent_tool_use_id !== null) {
      this.#checkDelegateTools(event);
      return;
    }

    this.#dispatch(event);
  }

  #dispatch(event: ClaudeEvent) {
    if (event.type === 'result' && typeof event.subtype !== 'string') {
      return this.#policy.report('malformed', 'content', 'Missing result subtype');
    }

    if (event.type === 'stream_event' && typeof readRecord(event.event).type !== 'string') {
      return this.#policy.report('malformed', 'content', 'Missing stream type');
    }

    if (event.type === 'assistant' && !Array.isArray(readRecord(event.message).content)) {
      return this.#policy.report('malformed', 'content', 'Missing assistant content');
    }

    this.#route(event);
  }

  #route(event: ClaudeEvent) {
    const handler = this.#handlers.get(event.type ?? '');
    if (handler) handler(event);
    else if (
      event.type === 'tool_use' ||
      event.type === 'server_tool_use' ||
      event.type === 'tool_call' ||
      event.tool !== undefined
    ) {
      this.#policy.report('unknown_executable', 'tool', 'Unrecognized Claude tool event');
    } else this.#policy.report('unknown_informational', 'envelope', 'Unrecognized event');
  }

  #checkDelegateTools(event: ClaudeEvent): void {
    if (event.type !== 'assistant') return;

    const allowed = delegateTools(this.#options.expectedTools);

    for (const block of contentBlocks(event)) {
      if (block.type === 'server_tool_use' || block.type === 'tool_call') {
        return this.#policy.report('unknown_executable', 'tool', 'Unsupported Claude subagent tool block');
      }

      if (block.type === 'tool_use' && !readText(block.name)?.trim()) {
        this.#policy.report('malformed', 'agent', 'Missing delegated tool name');
        continue;
      }

      if (block.type === 'tool_use' && !allowed.includes(readText(block.name) ?? '')) {
        return this.#policy.report(
          'prohibited',
          'agent',
          'Claude subagent requested a tool outside this turn’s permissions',
        );
      }
    }
  }

  #receiveSystem(event: ClaudeEvent): void {
    if (event.subtype === 'init') this.#receiveInit(event);
    if (event.subtype === 'compact_boundary') this.#options.contextLost();
    if (event.subtype === 'api_retry') this.#receiveRetry(event);

    // Claude's own word for something you should know, such as fast mode running out of credits.
    if (event.subtype === 'notification' && typeof event.text === 'string') {
      this.#options.emit({
        type: 'notice',
        code: 'chat.notification',
        message: event.text.slice(0, MAX_ERROR_TEXT_CHARS),
      });
    }
  }

  #notice(message: string): void {
    this.#options.emit({ type: 'notice', message });
  }

  #receiveInit(event: ClaudeEvent): void {
    this.#policy.version(event.claude_code_version);
    const { expectedTools } = this.#options;

    if (invalidInventory(event.tools)) {
      this.#policy.report('malformed', 'init', 'Invalid tool inventory');
    }

    const unexpectedTools = readList(event.tools)
      .filter((name): name is string => typeof name === 'string' && !!name.trim())
      .map(canonicalTool)
      .filter((tool) => deniedCapability(tool) !== undefined || !expectedTools.has(tool));

    if (unexpectedTools.length > 0) {
      // Defense in depth: never let claude run with anything but our filtered tools.
      this.#policy.report(
        'prohibited',
        deniedCapability(unexpectedTools[0]) ?? 'init',
        'Claude started with tools the bridge did not allow',
      );
      return;
    }

    const bridgeServer = readList(event.mcp_servers)
      .map(readRecord)
      .find((server) => server.name === MCP_SERVER_NAME);

    if (bridgeServer?.status !== 'connected') {
      const status = readText(bridgeServer?.status) ?? 'missing';
      this.#notice(
        `claude could not reach the bridge's tools (status: ${status}); it will answer without graph access`,
      );
    }

    const apiKeySource = readText(event.apiKeySource) ?? 'none';

    if (apiKeySource !== 'none') {
      this.#notice(
        `claude reports apiKeySource "${apiKeySource}": it may be billing an API key instead of your Pro plan`,
      );
    }
  }

  /** A stall is minutes apart and its wait grows, so say each one; quick retries only once per kind. */
  #receiveRetry(event: ClaudeEvent): void {
    const { kind, message } = retryNotice(event);
    if (kind === 'no_response' || kind !== this.#lastRetryKind) this.#notice(message);

    this.#lastRetryKind = kind;
  }

  #receiveStream(event: Data): void {
    if (event.type === 'content_block_start' || event.type === 'message_start') this.#text.startBlock();
    if (event.type !== 'content_block_delta') return;

    const { type, text, thinking } = readRecord(event.delta);

    if (type === 'text_delta' && typeof text === 'string') {
      this.#receivedDeltas = true;
      this.#options.reporter.firstToken();
      this.#text.add(text);
    } else if (type === 'thinking_delta' && typeof thinking === 'string') {
      this.#options.reporter.firstToken();
      this.#options.emit({ type: 'thinking.delta', text: thinking });
    }
  }

  #receiveAssistant(event: ClaudeEvent): void {
    this.latestCall = contextTokensOf(event.message) ?? this.latestCall;

    for (const block of contentBlocks(event)) {
      if (invalidBlock(block)) {
        this.#policy.report('malformed', 'content', 'Invalid assistant block');
        continue;
      }

      if (block.type === 'server_tool_use' || block.type === 'tool_call') {
        return this.#policy.report('unknown_executable', 'tool', 'Unsupported Claude tool block');
      }

      if (block.type === 'tool_use') {
        this.#toolBlock(block);
      }

      // Fallback when partial messages are not streamed.
      if (!this.#receivedDeltas && block.type === 'text' && typeof block.text === 'string') {
        this.#options.reporter.firstToken();
        this.#text.startBlock();
        this.#text.add(block.text);
      }
    }
  }

  #toolBlock(block: Data) {
    const name = canonicalTool(readText(block.name) ?? '');

    if (!name.trim()) {
      this.#policy.report('malformed', 'tool', 'Missing tool name');
      return;
    }

    if (deniedCapability(name) || !this.#options.expectedTools.has(name)) {
      return this.#policy.report(
        'prohibited',
        deniedCapability(name) ?? 'tool',
        'Claude requested a tool outside this turn’s permissions',
      );
    }

    const label = HELPER_LABELS.get(name);
    if (name === 'Agent') this.#receiveAgent(block);
    if (name === WEB_TOOL) this.#receiveWebSearch(block);
    if (label) this.#helper(block, name, label);
  }
  #helper(block: Data, name: string, label: string) {
    const id = readText(block.id);

    if (!id?.trim()) {
      this.#policy.report('malformed', 'tool', 'Claude helper is missing its call ID');
      return;
    }

    if (!this.#helpers.has(id)) {
      const callId = `claude-helper-${this.#helpers.size + 1}`;
      this.#helpers.set(id, { callId, finished: false });
      this.#options.emit({ type: 'tool.start', name, callId, label });
    }
  }

  #receiveAgent(block: Data): void {
    const id = readText(block.id);

    if (!this.#options.expectedTools.has('Agent') || readRecord(block.input).subagent_type !== DELEGATE) {
      return this.#policy.report('prohibited', 'agent', 'Claude requested an unavailable subagent');
    }

    if (!id) return this.#policy.report('malformed', 'agent', 'Missing call ID');

    this.#agents.start(id, 'Ask Logseq subagent');
  }

  /** Web searches show as steps, like the Logseq tools (those report through /mcp). */
  #receiveWebSearch({ id, input }: Data): void {
    if (typeof id !== 'string') return this.#policy.report('malformed', 'web', 'Missing search ID');

    const query = readText(readRecord(input).query);
    this.#searches.start(id, searchLabel(query), () => this.#options.reporter.firstToken());
  }

  #receiveToolResult({ type, tool_use_id: callId, is_error: isError }: Data): void {
    if (type !== 'tool_result') return;

    if (typeof callId !== 'string' || !callId.trim()) {
      return this.#policy.report('malformed', 'tool', 'Missing result call ID');
    }

    const ok = isError !== true;
    const helper = this.#helpers.get(callId);

    if (helper && !helper.finished) {
      helper.finished = true;
      this.#options.emit({ type: 'tool.end', callId: helper.callId, ok, summary: ok ? 'done' : 'helper failed' });
    }

    this.#agents.finish(callId, ok);
    this.#searches.finish(callId, ok, ok ? 'done' : 'search failed');
  }
}

function contentBlocks({ message }: ClaudeEvent): Data[] {
  return readList(readRecord(message).content).map(readRecord);
}

function searchLabel(rawQuery = ''): string {
  const query = rawQuery.replace(WHITESPACE_RUN, ' ').trim();
  if (query === '') return 'searching the web';

  const isLong = query.length > MAX_SEARCH_LABEL_CHARS;
  return `searching the web: "${isLong ? `${query.slice(0, MAX_SEARCH_LABEL_CHARS)}…` : query}"`;
}

/** Text before and after a tool call arrives as separate blocks; this keeps them apart in the reply. */
class ReplyBlocks {
  readonly #emit: TurnRequest['emit'];
  #tail = '';
  #startsBlock = false;

  constructor(emit: TurnRequest['emit']) {
    this.#emit = emit;
  }

  startBlock(): void {
    this.#startsBlock = true;
  }

  add(text: string): void {
    if (text === '') return;

    if (this.#startsBlock && this.#tail !== '' && !this.#tail.endsWith(PARAGRAPH_BREAK)) {
      const separator = this.#tail.endsWith('\n') ? '\n' : PARAGRAPH_BREAK;
      this.#emit({ type: 'text.delta', text: separator });
      this.#tail += separator;
    }

    this.#startsBlock = false;
    this.#tail = (this.#tail + text).slice(-PARAGRAPH_BREAK.length);
    this.#emit({ type: 'text.delta', text });
  }
}
