import { readApprovalView } from '../../../../core/src/contracts/approval-view-reader.ts';
import type { Job } from '../../contracts/plugin-contracts';

/** The items `read` accepts; the rest are dropped rather than passed on unchecked. */
export function checkedList<Item>(raw: readonly unknown[], read: (value: unknown) => Item | null): Item[] {
  return raw.map(read).filter((item): item is Item => item !== null);
}

/** An Inbox card may come from an older Bridge's file: it is shown only once it passes the card check. */
export function checkedJobs(jobs: readonly Job[]): Job[] {
  return jobs.map(({ card, ...job }) => {
    const checked = card === undefined ? null : readApprovalView(card);
    return checked ? { ...job, card: checked } : job;
  });
}
