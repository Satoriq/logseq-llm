import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';
import { MAX_ERROR_TEXT_CHARS, MAX_FAILURE_DETAIL_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { parseClientRetrieved } from '../chat-request-parsers.ts';
import { optionalString, readJsonBody } from '../request-body.ts';
import { badRequest, HttpError, notFound } from '../http-error.ts';
import { requireUuid } from './route-context.ts';
import type { RouteContext, Routes } from './route-context.ts';

const MAX_APPROVAL_NOTE_CHARS = 2_000;
const MAX_ACCEPTED_ITEMS = 200;
const MAX_ITEM_ID_CHARS = 64;
const UNDO_GONE = 'Undo is no longer available for this one. You can change it on the AI Memory page.';

/** The panel's answers to what a running turn is waiting for. */
export const ANSWER_ROUTES: Routes = {
  'POST approvals/:id': answerApproval,
  'POST approvals/:id/undo': undoApproval,
  'POST note-search/:id': answerNoteSearch,
  'POST editor-actions/:id': answerEditorAction,
};

async function answerApproval(context: RouteContext): Promise<void> {
  const approvalId = requireUuid(context, 'approval not found');
  const body = await readJsonBody(context.request);
  const { decision } = body;

  if (decision !== 'apply' && decision !== 'reject' && decision !== 'apply-all' && decision !== 'abort') {
    throw badRequest('"decision" must be "apply", "reject", "apply-all" or "abort"');
  }

  const note = optionalString(body, 'note', MAX_APPROVAL_NOTE_CHARS);
  const accepted = acceptedItems(body.accepted);

  if (!context.dependencies.approvals?.decide(approvalId, decision, { note, accepted })) {
    throw notFound('approval not found (already answered or finished)');
  }

  context.reply({ ok: true });
}

/** Takes back a change that was made without asking. */
async function undoApproval(context: RouteContext): Promise<void> {
  const approvalId = requireUuid(context, UNDO_GONE);
  const { undoChange } = context.dependencies;
  const isUndone = await undoChange?.(approvalId).catch((error: unknown) => {
    throw new HttpError(HTTP_STATUS.conflict, (error as Error).message);
  });
  if (!isUndone) throw notFound(UNDO_GONE);

  context.reply({ ok: true });
}

/** A banned-words card: the ids of the blocks you accepted (the rest are denied). */
function acceptedItems(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;

  const isValid =
    Array.isArray(value) &&
    value.length <= MAX_ACCEPTED_ITEMS &&
    value.every((itemId) => typeof itemId === 'string' && itemId.length <= MAX_ITEM_ID_CHARS);
  if (!isValid) throw badRequest('"accepted" must be a list of item ids');

  return value as string[];
}

/** The answer to a search_knowledge request: block refs from the panel's note index, or why not. */
async function answerNoteSearch(context: RouteContext): Promise<void> {
  const searchId = requireUuid(context, 'note search not found');
  const { noteSearch } = context.dependencies;
  if (!noteSearch) throw notFound('note search not found');

  const body = await readJsonBody(context.request);
  const result =
    body.ok === true
      ? { refs: parseClientRetrieved({ retrieved: body.refs ?? [] }) ?? [] }
      : {
          error: optionalString(body, 'message', MAX_ERROR_TEXT_CHARS) ?? 'The panel could not search its note index.',
        };
  if (!noteSearch.complete(searchId, result)) throw notFound('note search not found or already finished');

  context.reply({ ok: true });
}

async function answerEditorAction(context: RouteContext): Promise<void> {
  const actionId = requireUuid(context, 'editor action not found');
  const body = await readJsonBody(context.request);
  if (typeof body.ok !== 'boolean') throw badRequest('"ok" must be true or false');

  const message = optionalString(body, 'message', MAX_FAILURE_DETAIL_CHARS);

  if (!context.dependencies.editorActions?.complete(actionId, body.ok, message)) {
    throw notFound('editor action not found or already finished');
  }

  context.reply({ ok: true });
}
