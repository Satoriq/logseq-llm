import { LimitDeclined } from '../../chats/limit-question.ts';
import { WORK_DEFAULTS } from '../../../../core/src/contracts/work-limits.ts';
import type { ApiConversationSession, ApiResponseStep, ApiToolCall, ApiToolResult } from '../api-protocol-types.ts';
import { ModelCallReporter } from '../model-call-reporter.ts';
import { PARAGRAPH_BREAK } from '../provider-constants.ts';
import type { TurnRequest } from '../provider-types.ts';

export type ToolLoopOptions = {
  session: ApiConversationSession;
  runTool: (toolCall: ApiToolCall) => Promise<ApiToolResult>;
  request: TurnRequest;
  providerId: string;
  /** Called after each answer, so a failed or stopped turn still knows what it used. */
  onStep: (step: ApiResponseStep) => void;
};

/** Lets the model answer, runs the tools it asks for, and gives it the results until it is done. */
export async function runToolLoop({ session, runTool, request, providerId, onStep }: ToolLoopOptions): Promise<void> {
  const reply = new ReplyText(request.emit);

  const rounds = request.limits?.apiToolRounds ?? WORK_DEFAULTS.apiToolRounds;

  for (let round = 0; ; round++) {
    request.signal.throwIfAborted();
    await checkRound(request, round, rounds);

    request.signal.throwIfAborted();
    const reporter = new ModelCallReporter(request.emit, round);
    reporter.start({ provider: providerId, model: request.model });
    const step = await runStep(session, { reporter, reply, request });
    onStep(step);
    if (step.notice) request.emit({ type: 'notice', message: step.notice, code: 'provider.filter' });

    if (step.stop === 'length') {
      request.emit({
        type: 'notice',
        code: 'reply.truncated',
        message: 'The reply reached the length limit and was cut off.',
      });
    }

    if (step.toolCalls.length === 0) return;

    reply.startParagraph();
    const toolResults: ApiToolResult[] = [];
    for (const toolCall of step.toolCalls) toolResults.push(await runTool(toolCall));

    session.addResults(toolResults);
  }
}

async function checkRound(request: TurnRequest, round: number, rounds: number): Promise<void> {
  if (!rounds || !round || round % rounds !== 0) return;

  const detail = `Paid API limit reached after ${round} round${round === 1 ? '' : 's'}. Allow up to ${rounds} more paid API round${rounds === 1 ? '' : 's'} in this reply? Completed tools will not be replayed.`;
  if (!request.askLimit) throw new Error(detail);
  if (!(await request.askLimit({ kind: 'rounds', detail }))) throw new LimitDeclined();
}

async function runStep(
  session: ApiConversationSession,
  { reporter, reply, request }: { reporter: ModelCallReporter; reply: ReplyText; request: TurnRequest },
): Promise<ApiResponseStep> {
  try {
    const step = await session.step({
      text: (delta) => {
        if (delta === '') return;

        reporter.firstToken();
        reply.add(delta);
      },
      thinking: (delta) => {
        if (delta !== '') reporter.firstToken();

        request.emit({ type: 'thinking.delta', text: delta });
      },
    });
    const { inputTokens, outputTokens, usage = { inputTokens, outputTokens } } = step;
    reporter.end({ ok: true, usage });
    return step;
  } catch (error) {
    reporter.end({ ok: false, error: request.signal.aborted ? 'cancelled' : 'provider_error' });
    throw error;
  }
}

/** The reply as the panel gets it. Text before and after a tool call stays apart. */
class ReplyText {
  readonly #emit: TurnRequest['emit'];
  #hasText = false;
  #needsParagraph = false;

  constructor(emit: TurnRequest['emit']) {
    this.#emit = emit;
  }

  startParagraph(): void {
    this.#needsParagraph = this.#hasText;
  }

  add(text: string): void {
    if (this.#needsParagraph) this.#emit({ type: 'text.delta', text: PARAGRAPH_BREAK });

    this.#needsParagraph = false;
    this.#hasText = true;
    this.#emit({ type: 'text.delta', text });
  }
}
