export const QUEUE_CLASS = {
  root: 'lsai-queue',
  head: 'lsai-queue-head',
  row: 'lsai-queue-row',
  number: 'lsai-queue-number',
  text: 'lsai-queue-text',
} as const;

export const QUEUE_TEXT = {
  head: (count: number) => `${count} queued ${count === 1 ? 'task' : 'tasks'}`,
} as const;
