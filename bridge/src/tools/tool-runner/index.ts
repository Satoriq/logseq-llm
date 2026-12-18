import { NotePassages } from '../../providers/note-passages.ts';
import { limitQuestion } from '../../chats/limit-question.ts';
import { graphReadScope } from '../logseq-cli/retry.ts';
import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import { ToolRunner as SharedToolRunner } from '../../../../core/src/tools/tool-runner.ts';
import { GraphError } from '../../graph/graph-reader/index.ts';
import { log } from '../../observability/bridge-logger/index.ts';
import { clientLabel } from '../../mcp/client-connections/index.ts';
import type { ToolRunnerOptions } from './types.ts';

export type { LocalTool, ToolCaller, ToolResult } from './types.ts';
export { modeAllows } from '../../../../core/src/tools/tool-runner.ts';

/**
 * Bridge adapter for the browser-safe runner. It preserves Bridge-specific error
 * classification, logging and connected-app labels without pulling Node code into core.
 */
export class ToolRunner extends SharedToolRunner {
  readonly #approvalsForLimits: ToolRunnerOptions['approvals'];
  readonly #budget: Budget | undefined;
  readonly #sink: ToolRunnerOptions['events'];

  override async run(...args: Parameters<SharedToolRunner['run']>): ReturnType<SharedToolRunner['run']> {
    const caller = args[2];

    const chars = this.#budget?.(caller.chatId, caller.turnId);
    const scoped = chars === undefined ? caller : { ...caller, toolChars: chars };

    const notice = (message: string, code: 'graph.timeout' | 'graph.retry'): void => {
      if (!caller.client) this.#sink(caller.chatId).append(BRIDGE_EVENT.notice, { message, code }, caller.turnId);
    };

    const result = await graphReadScope.run(
      {
        ...graphReadScope.getStore(),
        askLimit: limitQuestion(this.#approvalsForLimits, caller),
        signal: caller.signal ?? graphReadScope.getStore()?.signal,
        notice,
      },
      () => super.run(args[0], args[1], scoped),
    );

    // Never reuse a parent prompt for an external client or a delegated session.
    if (
      !caller.client &&
      !result.isError &&
      'passages' in caller &&
      caller.passages instanceof NotePassages &&
      ['get_page', 'get_backlinks', 'search_blocks', 'search_knowledge'].includes(args[0].name)
    ) {
      return { ...result, text: caller.passages.compact(result.text, '', false) };
    }

    return result;
  }

  constructor(options: ToolRunnerOptions & { budget?: Budget }) {
    super({
      ...options,
      clientLabel: options.clientLabel ?? clientLabel,
      isExpectedError: options.isExpectedError ?? ((error): error is Error => error instanceof GraphError),
      reportUnexpected:
        options.reportUnexpected ?? ((_error, toolName) => log.error('tool failed', { tool: toolName })),
    });
    this.#sink = options.events;
    this.#approvalsForLimits = options.approvals;
    this.#budget = options.budget;
  }
}

type Budget = (chatId: string, turnId: string) => number | undefined;
