import { readFiniteNumber, readBoolean, listOf, requiredText, readText, type Data } from '../shared/field-readers.ts';
import { isRecord } from '../shared/guards.ts';
import { omitUndefined } from '../shared/objects.ts';
import type { ApprovalBannedReviewItem, ApprovalPreviewBody, ApprovalView } from './approval.ts';

function changePair(value: unknown): { before: string; after: string } | undefined {
  if (!isRecord(value)) return undefined;

  return requiredText(value, ['before', 'after']) ?? undefined;
}

function bannedItem(value: unknown): ApprovalBannedReviewItem | undefined {
  if (!isRecord(value)) return undefined;

  const fields = requiredText(value, ['id', 'text']);
  const matches = listOf(value.matches, readText);
  return fields && matches ? { ...fields, matches } : undefined;
}

type BodyKind = ApprovalPreviewBody['kind'];
type TextBodyKind = 'blocks' | 'remove' | 'text';
type BodyReader<Kind extends BodyKind> = (value: Data) => Extract<ApprovalPreviewBody, { kind: Kind }> | null;

function textBody<Kind extends TextBodyKind>(kind: Kind): (value: Data) => { kind: Kind; text: string } | null {
  return (value) => {
    const bodyText = readText(value.text);
    return bodyText === undefined ? null : { kind, text: bodyText };
  };
}

const BODY_READERS: { [Kind in BodyKind]: BodyReader<Kind> } = {
  blocks: textBody('blocks'),
  remove: textBody('remove'),
  text: textBody('text'),
  diff: (value) => {
    const pair = changePair(value);
    return pair ? { kind: 'diff', ...pair } : null;
  },
  diffs: (value) => {
    const items = listOf(value.items, changePair);
    return items ? { kind: 'diffs', items } : null;
  },
  banned: (value) => {
    const items = listOf(value.items, bannedItem);
    return items ? { kind: 'banned', items } : null;
  },
};

function previewBody(value: unknown): ApprovalPreviewBody | null {
  if (!isRecord(value) || typeof value.kind !== 'string' || !Object.hasOwn(BODY_READERS, value.kind)) return null;

  return BODY_READERS[value.kind as BodyKind](value);
}

/** An approval card: a malformed one is never shown, so the Bridge's own timeout rejects it. */
export function readApprovalView(data: unknown): ApprovalView | null {
  if (!isRecord(data)) return null;

  const fields = requiredText(data, ['id', 'chatId', 'turnId', 'tool', 'title', 'target']);
  const body = previewBody(data.body);
  const warnings = listOf(data.warnings ?? [], readText);
  const createdAt = readFiniteNumber(data.createdAt);
  if (!fields || !body || !warnings || createdAt === undefined) return null;

  return {
    ...fields,
    body,
    warnings,
    createdAt,
    ...omitUndefined({
      auto: readBoolean(data.auto),
      graceMs: readFiniteNumber(data.graceMs),
      alwaysAsk: readBoolean(data.alwaysAsk),
      undoable: readBoolean(data.undoable),
    }),
  };
}
