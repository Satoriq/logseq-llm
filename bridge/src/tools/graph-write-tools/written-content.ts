import { HIDDEN_MARK } from '../../policy/privacy-redaction.ts';
import { linkedPageTitles, tagsIn, webLinkWarnings } from '../graph-write-text.ts';
import { ToolInputError } from '../tool-contracts/index.ts';
import type { WriteToolDeps } from './types.ts';
import type { VisibleNotes } from './visible-notes.ts';

const PROPERTY_LINE_NAME = /^\s*(?:-\s+)?([^\s:][^:\n]*?)\s*::/gm;

/** What the user should know before this text goes into their notes. */
export async function contentWarnings(notes: VisibleNotes, text: string): Promise<string[]> {
  const warnings = webLinkWarnings(text);

  for (const title of linkedPageTitles(text)) {
    const page = await notes.reader.pageByTitle(title);
    // A missing page is reported as a new page by the dry run or newPageWarnings.
    if (page && !notes.canSee(page)) warnings.push(`Links to "${title}", a page this AI can't see.`);
  }

  return warnings;
}

/** Content rules for anything the AI writes. Returns warnings for the card. */
export async function checkContent(notes: VisibleNotes, text: string): Promise<string[]> {
  if (text.toLowerCase().includes(HIDDEN_MARK)) {
    throw new ToolInputError(
      `The text contains "${HIDDEN_MARK}". That marks something the user's privacy settings hide from you; writing it would overwrite the real content. Leave that part out or ask the user.`,
    );
  }

  for (const propertyMatch of text.matchAll(PROPERTY_LINE_NAME)) {
    if (notes.policy.isProtectedProperty(propertyMatch[1] as string)) {
      throw new ToolInputError(
        `The "${propertyMatch[1]}" property is the user's privacy setting; only the user may set it.`,
      );
    }
  }

  return contentWarnings(notes, text);
}

export async function newPageWarnings(reader: WriteToolDeps['reader'], text: string): Promise<string[]> {
  const warnings: string[] = [];

  for (const title of linkedPageTitles(text)) {
    if (!(await reader.pageByTitle(title))) warnings.push(`Will create new page: ${title}`);
  }

  return warnings;
}

/** Everything the card says about new text: links, images, hidden pages and pages it creates. */
export async function textWarnings(notes: VisibleNotes, text: string): Promise<string[]> {
  return [...(await checkContent(notes, text)), ...(await newPageWarnings(notes.reader, text))];
}

export function addMissingWarnings(warnings: string[], additions: readonly string[]): void {
  for (const warning of additions) if (!warnings.includes(warning)) warnings.push(warning);
}

/**
 * For text going into a block. A tag in text only counts once you edit that block in Logseq, but
 * then it does, and on a Cloud list it would loosen a note. `existingTags`: tags the block already
 * carries. A Local/None tag (including #private) only makes a note less visible, so it may be added.
 * Memories can name tags: they say how your notes are organized, and they always get a card.
 */
export function refuseLooseningTags(
  policy: WriteToolDeps['policy'],
  text: string,
  existingTags: readonly string[] = [],
): void {
  const existingTagNames = new Set(existingTags.map((tag) => tag.toLowerCase()));

  for (const tagName of tagsIn(text)) {
    if (policy.tagWrite(tagName) === 'blocked' && !existingTagNames.has(tagName.toLowerCase())) {
      throw new ToolInputError(
        `#${tagName} can make notes more visible under the user's privacy rules, so only the user may add or remove it.`,
      );
    }
  }
}
