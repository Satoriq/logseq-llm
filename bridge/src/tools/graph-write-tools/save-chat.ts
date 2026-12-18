import { ACCESS_PROPERTY, PRIVATE_TAG } from '../../policy/privacy-policy/index.ts';
import { truncate } from '../../../../core/src/shared/text-format.ts';
import { tagsEdn, webLinkWarnings } from '../graph-write-text.ts';
import { ToolInputError } from '../tool-contracts/index.ts';
import type { WriteCall } from './approval-flow.ts';
import { applyInSteps } from './batch-apply.ts';
import { createMissingTag, ensureAccessEntryEdn } from './graph-tags.ts';
import { MAX_TITLE_SUFFIX, WRITE_CARD_TITLE } from './graph-write-tools-constants.ts';
import type { ApplyOpts, Prepared, SaveChatInput, WriteToolDeps } from './types.ts';

export const SAVE_CHAT = 'save_chat';
/** On every saved chat's page. */
export const CHAT_TAG = 'AIChat';

/** A review card previews enough saved-chat text to establish its scope without duplicating the whole transcript. */
const MAX_SAVE_CHAT_PREVIEW_CHARACTERS = 2_000;

async function freePageTitle(reader: WriteToolDeps['reader'], title: string): Promise<string> {
  for (let suffixNumber = 1; suffixNumber <= MAX_TITLE_SUFFIX; suffixNumber++) {
    const candidate = suffixNumber === 1 ? title : `${title} (${suffixNumber})`;
    if (!(await reader.pageByTitle(candidate))) return candidate;
  }

  throw new ToolInputError(`There are too many pages named "${title}".`);
}

async function upsertChatPage({ writer, aiTag }: WriteCall, page: string, keepLocal: boolean): Promise<void> {
  const tags = [CHAT_TAG, ...(aiTag ? [aiTag.title] : []), ...(keepLocal ? [PRIVATE_TAG] : [])];
  for (const tagName of tags) await createMissingTag(writer, tagName);
  // #private can be taken off the Local list, and ai-access can't.
  const access = keepLocal ? { 'update-properties': `{${await ensureAccessEntryEdn(writer, 'local-only')}}` } : {};
  await writer.apply(['upsert', 'page'], { page, 'update-tags': tagsEdn(tags), ...access });
}

/** Exact text, one call per message: a blocks file would read a line like "key:: value" as a property. */
async function appendMessages(
  { writer }: WriteCall,
  { page, messages, saved }: Pick<SaveChatInput, 'messages' | 'saved'> & { page: string },
  applyOptions: ApplyOpts,
): Promise<void> {
  let savedCount = 0;

  try {
    await applyInSteps(messages, applyOptions, async (content) => {
      await writer.apply(['upsert', 'block'], { 'target-page': page, pos: 'last-child', content });
      savedCount += 1;
    });
  } finally {
    await saved(page, savedCount);
  }
}

export async function prepareSavedChat(call: WriteCall): Promise<Prepared> {
  const { title, existing, messages, keepLocal, saved } = call.toolArguments as unknown as SaveChatInput;
  const { reader } = call.notes;
  const existingPage = existing ? await reader.pageByTitle(existing) : null;
  const page = existingPage?.title ?? (await freePageTitle(reader, title));
  const transcript = messages.join('\n\n');
  const localWarning = `Part of this chat was with a local model, so the page gets #${PRIVATE_TAG} and ${ACCESS_PROPERTY}:: local-only, and cloud models can't read it.`;

  return {
    approval: {
      tool: SAVE_CHAT,
      title: WRITE_CARD_TITLE.saveChat(messages.length),
      target: `page "${page}"${existingPage ? ', at the end' : ' (new page)'}`,
      body: { kind: 'text', text: truncate(transcript, MAX_SAVE_CHAT_PREVIEW_CHARACTERS) },
      warnings: [...(keepLocal ? [localWarning] : []), ...webLinkWarnings(transcript)],
      alwaysAsk: true,
    },
    targetUuids: existingPage?.uuid ? [existingPage.uuid] : [],
    apply: async (applyOptions) => {
      await upsertChatPage(call, page, keepLocal);
      await appendMessages(call, { page, messages, saved }, applyOptions);
      return {
        summary: `saved ${messages.length} messages to "${page}"`,
        short: `saved to "${page}"`,
        targetUuids: [],
      };
    },
  };
}
