import { deniedCapability } from '../../../../core/src/contracts/capability-policy.ts';
import { EventPolicy } from '../event-policy.ts';
import { SubagentSteps } from '../subagents.ts';
import { AGENT_ACTIONS, CHAT_ACTIONS, namedToolKind, codexItemKind } from './codex-protocol.ts';
import { WebSearchEvents } from '../web-search-events.ts';
import { readRecord, readText } from '../../../../core/src/shared/field-readers.ts';
import { MCP_SERVER_NAME } from '../../mcp/mcp-endpoint/index.ts';
import type { ModelCallReporter } from '../model-call-reporter.ts';
import type { TurnRequest } from '../provider-types.ts';
import { isSessionId, readNumericUsage } from '../provider-utils.ts';
import { IMAGE_STEP_LABEL, WEB_SEARCH_STEP_LABEL } from './codex-cli-provider-constants.ts';
import type { CodexEvent, CodexItem } from './types.ts';

const FAILED_TURN = 'Codex could not finish this turn.';

// A revised snapshot can replace its prefix. In that case emit the full revision.
export function snapshotDelta(previous: string, current: string): string {
  return current.startsWith(previous) ? current.slice(previous.length) : current;
}

export type CodexEventOptions = {
  version?: string | null;
  request: TurnRequest;
  reporter: ModelCallReporter;
  subagents: boolean;
  allowedToolNames: readonly string[];
  /** The session this turn runs in, named before any work starts. */
  sessionStarted: (sessionId: string) => void;
  /** Records the first reason the turn failed. */
  fail: (reason: string) => void;
  /** Ends the turn at once: Codex did something this bridge never allows. */
  stop: (reason: string) => void;
};

/** Render activity and stop explicit policy violations. MCP authorization happens at the endpoint. */
export class CodexEventReader {
  readonly #policy: EventPolicy;
  invalidJson(): void {
    this.#policy.begin('jsonl');
    this.#policy.report('malformed', 'envelope', 'Invalid JSON line');
  }

  readonly #options: CodexEventOptions;
  readonly #emittedTextByItem = new Map<string, string>();
  // Codex may group native searches and Logseq MCP calls under a name-only exec event.
  readonly #wrappers = new Set<string>();
  readonly #images = new Set<string>();
  readonly #agents: SubagentSteps;
  readonly #searches: WebSearchEvents;
  readonly #helpers = new Map<string, { name: string; callId: string; done: boolean }>();
  contextChanged = false;
  isComplete = false;
  sessionId: string | undefined;
  /** Counted over the whole session, not only this turn. */
  usage: Record<string, number> | undefined;

  constructor(options: CodexEventOptions) {
    this.#policy = new EventPolicy('codex', options.stop, options.version);
    this.#options = options;
    this.#agents = new SubagentSteps(options.request.emit);
    this.#searches = new WebSearchEvents(options.request.emit);
  }

  readonly #itemEvent = ({ item, type }: CodexEvent): void => {
    if (item) this.#receiveItem(item, type);
    else this.#policy.report('malformed', 'envelope', 'Empty item');
  };

  readonly #failedEvent = (event: CodexEvent): void => this.#options.fail(`codex: ${errorText(event)}`);

  readonly #handlers = new Map<unknown, (event: CodexEvent) => void>([
    ['turn.started', () => {}],
    ['item.started', this.#itemEvent],
    ['item.updated', this.#itemEvent],
    ['item.completed', this.#itemEvent],
    ['thread.started', (event) => this.#receiveSession(readText(event.thread_id))],
    [
      'turn.completed',
      (event) => {
        if (this.#wrappers.size) this.#policy.report('malformed', 'wrapper', 'Missing exec completion');

        if (this.#images.size || this.#agents.pending || [...this.#helpers.values()].some((step) => !step.done)) {
          this.#policy.report('malformed', 'tool', 'Missing activity completion');
        }

        this.isComplete = true;
        this.usage = readNumericUsage(event.usage);
      },
    ],
    ['turn.failed', this.#failedEvent],
    ['error', this.#failedEvent],
  ]);

  receive(event: CodexEvent): void {
    if (!this.#policy.begin(event?.type)) return;

    // Unrecognized envelope events are informational. Unknown executable items still stop the turn.
    const denied = deniedCapability(event.type);
    if (denied) return this.#policy.report('prohibited', denied, 'Prohibited Codex operation');

    const handler = this.#handlers.get(event.type);
    if (handler) handler(event);
    else if (
      event.item !== undefined ||
      event.tool !== undefined ||
      event.type === 'tool_call' ||
      String(event.type).startsWith('item.')
    ) {
      this.#policy.report('unknown_executable', 'tool', 'Codex emitted an unknown item event');
    } else this.#policy.report('unknown_informational', 'envelope', 'Unrecognized event');
  }

  #receiveSession(sessionId: string | undefined): void {
    if (!isSessionId(sessionId)) return;

    this.sessionId = sessionId;
    this.#options.sessionStarted(sessionId);
  }

  #receiveItem(item: CodexItem, eventType: unknown): void {
    const denied = deniedCapability(item.type) ?? deniedCapability(item.tool);

    if (denied) {
      return this.#policy.report(
        'prohibited',
        denied,
        `Codex started an unexpected built-in item (${denied}); stopped it`,
      );
    }

    if (typeof item.type !== 'string' || !item.type.trim()) {
      return this.#policy.report('malformed', 'content', 'Missing item type');
    }

    if (item.type === 'tool_call') return this.#namedItem(item, eventType);

    if (item.type === 'agent_message' && typeof item.text !== 'string' && !item.summary) {
      return this.#policy.report('malformed', 'content', 'Missing message text');
    }

    this.#dispatch(item, eventType);
  }

  #namedItem(item: CodexItem, eventType: unknown) {
    if (['command', 'arguments', 'input'].some((key) => key in item)) {
      return this.#policy.report('unknown_executable', 'tool', 'Unsupported executable payload');
    }

    if (typeof item.tool !== 'string' || !item.tool.trim()) {
      return this.#policy.report('malformed', 'tool', 'Missing tool name');
    }

    const named = namedToolKind(item.tool);

    if (named === 'web' && !this.#options.request.web) {
      return this.#policy.report('prohibited', 'web', 'Codex tried to use web search while it was turned off');
    }

    if (named !== 'unknown' && !readText(item.id)?.trim()) {
      return this.#policy.report('malformed', 'tool', 'Missing call ID');
    }

    this.#dispatch(item, eventType);
  }

  #dispatch(item: CodexItem, eventType: unknown) {
    const kind = codexItemKind(item);

    if (kind === 'info') return;

    this.#route(kind, item, eventType);
  }

  #route(kind: string, item: CodexItem, eventType: unknown) {
    switch (kind) {
      case 'text':
        this.#receiveText(item, 'text.delta');
        break;
      case 'reasoning':
        this.#receiveText(item, 'thinking.delta');
        break;
      case 'web':
        this.#receiveWebSearch(item, eventType);
        break;
      case 'chat':
      case 'discovery':
        this.#receiveHelper(item, eventType);
        break;
      case 'agent':
        this.#receiveAgent(item, eventType);
        break;
      case 'image':
        this.#receiveImage(item, eventType);
        break;
      case 'wrapper':
        this.#receiveWrapper(item, eventType);
        break;
      case 'mcp':
        this.#checkToolCall(item);
        break;
      default:
        // A tool not in this short allowlist could read files, browse or change the computer.
        this.#policy.report(
          'unknown_executable',
          'tool',
          `Codex started an unexpected built-in item (${kind}); stopped it`,
        );
    }
  }

  #receiveHelper(item: CodexItem, eventType: unknown): void {
    const { request } = this.#options;
    const id = readText(item.id);
    const name = readText(item.tool);

    if (!id || !name || (request.mode === 'worker' && name !== 'tool_search')) {
      return this.#policy.report('prohibited', 'tool', 'Codex requested an unavailable chat tool');
    }

    const label = name === 'tool_search' ? 'Find available tools' : CHAT_ACTIONS.get(name);
    if (!label) return this.#policy.report('unknown_executable', 'tool', 'Unknown Codex helper');

    this.#helperStep({ id, name, label }, eventType);
  }
  #helperStep({ id, name, label }: { id: string; name: string; label: string }, eventType: unknown) {
    const { request } = this.#options;
    let step = this.#helpers.get(id);

    if (step && step.name !== name) {
      return this.#policy.report('unknown_executable', 'tool', 'Codex changed the tool during a call');
    }

    if (!step) {
      step = { name, callId: `helper-${this.#helpers.size + 1}`, done: false };
      this.#helpers.set(id, step);
      request.emit({ type: 'tool.start', name, callId: step.callId, label });
    }

    if (eventType === 'item.completed' && !step.done) {
      step.done = true;
      if (name === 'new_context' || name === 'new_context_window') this.contextChanged = true;

      // Exec reports the attempt only, not the question, response or tool result.
      request.emit({ type: 'tool.end', callId: step.callId, ok: true, summary: 'Call finished' });
    }
  }

  #receiveAgent(item: CodexItem, eventType: unknown): void {
    const id = readText(item.id);
    const label = agentLabel(item);

    if (!label || !this.#options.subagents) {
      return this.#policy.report('prohibited', 'agent', 'Codex requested an unavailable subagent action');
    }

    if (!id?.trim()) return this.#policy.report('malformed', 'agent', 'Missing agent ID');

    this.#agents.start(id, label);

    if (eventType === 'item.completed') {
      const ok = !item.error && item.kind !== 'interrupted' && (item.status ?? 'completed') === 'completed';
      this.#agents.finish(id, ok);
    }
  }

  #receiveImage(item: CodexItem, eventType: unknown): void {
    const { request } = this.#options;
    const id = readText(item.id);

    if (request.mode === 'worker') {
      return this.#policy.report('prohibited', 'image', 'Codex image generation unavailable for this turn');
    }

    if (!id?.trim()) return this.#policy.report('malformed', 'image', 'Missing image ID');

    this.#imageStep(id, item, eventType);
  }
  #imageStep(id: string, item: CodexItem, eventType: unknown) {
    const { request } = this.#options;
    const callId = `image-${id}`;

    if (eventType === 'item.started' && !this.#images.has(id)) {
      this.#images.add(id);
      request.emit({ type: 'tool.start', callId, name: 'image_generation', label: IMAGE_STEP_LABEL });
    }

    if (eventType === 'item.completed' && this.#images.delete(id)) {
      const ok = item.status !== 'failed' && item.status !== 'cancelled' && !item.error;
      request.emit({
        type: 'tool.end',
        callId,
        ok,
        summary: ok ? 'Image generation finished' : 'Image generation failed',
      });
    }
  }

  // A name-only exec can contain discovery, computation or several tools.
  // Track its lifecycle without granting permissions or inventing a tool step.
  #receiveWrapper(item: CodexItem, eventType: unknown): void {
    const id = readText(item.id);
    if (!id) return;
    if (eventType === 'item.started') this.#wrappers.add(id);

    if (eventType === 'item.completed' && !this.#wrappers.delete(id)) {
      this.#policy.report('malformed', 'wrapper', 'Unmatched exec completion');
    }
  }

  /** Items repeat their whole text, so only what is new goes to the panel. */
  #receiveText(item: CodexItem, type: 'text.delta' | 'thinking.delta'): void {
    const itemId = readText(item.id) ?? type;
    const fullText = itemText(item);
    if (fullText === '') return;

    const previousText = this.#emittedTextByItem.get(itemId) ?? '';
    const text = snapshotDelta(previousText, fullText);
    this.#emittedTextByItem.set(itemId, fullText);
    if (text === '') return;

    this.#options.reporter.firstToken();
    this.#options.request.emit({ type, text });
  }

  /**
   * `codex exec --json` reports native searches as items. Keep their activity visible,
   * audit it through the normal router, and reject one if the globe was turned off.
   */
  #receiveWebSearch(item: CodexItem, eventType: unknown): void {
    const { request } = this.#options;

    if (!request.web) {
      this.#policy.report('prohibited', 'web', 'Codex tried to use web search while it was turned off');
      return;
    }

    const callId = readText(item.id) ?? 'web-search';

    if (eventType === 'item.started') {
      this.#searches.start(callId, WEB_SEARCH_STEP_LABEL);
    }

    if (eventType === 'item.completed') {
      this.#searches.finish(callId, true, 'search complete');
    }
  }

  #checkToolCall(item: CodexItem): void {
    const serverName = readText(item.server ?? item.server_name);
    const toolName = readText(item.tool ?? item.name);

    if (
      (serverName && serverName !== MCP_SERVER_NAME) ||
      (toolName && !this.#options.allowedToolNames.includes(toolName))
    ) {
      return this.#policy.report(
        'prohibited',
        'mcp',
        'Codex tried to use a tool the bridge did not allow (MCP); stopped it',
      );
    }

    if (!serverName || !toolName) return this.#policy.report('malformed', 'mcp', 'Missing MCP server or tool');
  }
}

function agentLabel(item: CodexItem): string | undefined {
  if (item.type === 'sub_agent_activity') return 'Check subagent activity';

  return AGENT_ACTIONS.get(readText(item.tool) ?? '');
}

function itemText({ text, summary }: CodexItem): string {
  if (typeof text === 'string') return text;
  if (typeof summary === 'string') return summary;

  return Array.isArray(summary) ? summary.filter((line) => typeof line === 'string').join('\n') : '';
}

function errorText({ error, message }: CodexEvent): string {
  const reasons = [error, readRecord(error).message, message];
  return reasons.map(readText).find((reason) => reason !== undefined && reason !== '') ?? FAILED_TURN;
}
