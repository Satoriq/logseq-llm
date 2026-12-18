import type { ToolApprovalPort } from '../../../core/src/tools/tool-runner.ts';
import { LIMIT_ACTION } from '../../../core/src/contracts/approval.ts';

type Question = { kind: keyof typeof LIMIT_ACTION; detail: string };
export type AskLimit = (question: Question) => Promise<boolean>;
type Owner = { chatId: string; turnId: string; client?: string };

export function limitQuestion(approvals: ToolApprovalPort | undefined, owner: Owner): AskLimit | undefined {
  if (!approvals || owner.client) return;

  const { chatId, turnId } = owner;

  return async ({ kind, detail }) => {
    const { view, decision } = await approvals.request(chatId, turnId, {
      tool: LIMIT_ACTION[kind],
      alwaysAsk: true,
      title: kind === 'rounds' ? 'Continue this reply?' : 'Retry this request?',
      target: kind === 'read' ? 'Logseq graph read' : 'Paid API request',
      body: { kind: 'text', text: detail },
      warnings: kind === 'read' ? [] : ['Continuing may incur additional API charges.'],
    });
    const accepted = decision.decision === 'apply';
    approvals.resolved(
      view,
      accepted ? 'applied' : 'rejected',
      accepted ? 'Continuing' : (decision.reason ?? 'declined'),
    );
    if (decision.reason === 'no-panel') throw new Error(`${detail} Open the panel to review this limit.`);

    if (decision.reason === 'timeout') {
      throw new Error('The limit question timed out. No additional request was sent.');
    }

    return accepted;
  };
}

export class LimitDeclined extends Error {}
