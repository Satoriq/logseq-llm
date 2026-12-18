import type { AskLimit } from '../../chats/limit-question.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { WorkLimits } from '../../../../core/src/contracts/work-limits.ts';
import type { CliResult } from './types.ts';

type ReadScope = {
  askLimit?: AskLimit;
  notice: (message: string, code: 'graph.timeout' | 'graph.retry') => void;
  signal?: AbortSignal;
  limits?: WorkLimits;
};
export const graphReadScope = new AsyncLocalStorage<ReadScope>();
const TIMED_OUT = /timed?\s*out|ETIMEDOUT/i;

export async function retryGraphRead(run: () => Promise<CliResult>, retries: number): Promise<CliResult> {
  const scope = graphReadScope.getStore();

  for (let attempt = 0; ; attempt++) {
    scope?.signal?.throwIfAborted();
    const result = await run();
    if (result.ok || !TIMED_OUT.test(result.stderr)) return result;

    if (attempt >= retries) {
      if (await askAgain(scope, attempt + 1)) continue;

      scope?.notice('Graph read timed out. Increase the Logseq CLI timeout in Limits and timeouts.', 'graph.timeout');
      return result;
    }

    scope?.notice(`Graph read timed out. Retrying ${attempt + 1} of ${retries}.`, 'graph.retry');
  }
}

async function askAgain(scope: ReadScope | undefined, attempts: number): Promise<boolean> {
  scope?.signal?.throwIfAborted();
  if (!scope?.askLimit) return false;

  return scope.askLimit({
    kind: 'read',
    detail: `The graph read timed out after ${attempts} attempt${attempts === 1 ? '' : 's'}. Retry the read once?`,
  });
}
