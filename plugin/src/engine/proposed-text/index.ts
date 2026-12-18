import { chainOf, isPage } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import type { Locality } from '../../../../core/src/policy/privacy-policy.ts';
import { HIDDEN_MARK } from '../../../../core/src/policy/privacy-redaction.ts';
import { linkedPageTitles, tagsIn, webLinkWarnings } from '../../../../core/src/tools/graph-write-text.ts';
import { visibleTo } from '../privacy/index.ts';
import type { Policy } from '../privacy/index.ts';
import { ToolInputError } from '../tool-runner/index.ts';
import { CARRIAGE_RETURN_LINE_BREAK } from '../../../../core/src/shared/text-patterns.ts';

const TRAILING_WHITESPACE = /\s+$/u;
const BLOCK_ID_MARKER = /\(id:[0-9a-f]{8}-[0-9a-f-]{27}\)/iu;
const PROPERTY_LINE = /^\s*[^\s:#][^:\n]{0,80}::(?:\s|$)/mu;

/**
 * Rules for text a browser-local model proposes to put in a block. Logseq DB
 * acts on what the text says: a [[Page]] link creates a missing page, a #tag
 * creates a missing tag and tags the block. Verified on Logseq DB 2.0.2: when
 * a plain page "x" exists, #x creates a second entity named "x" (a tag) and a
 * [[x]] in the same text then points at that tag, so that case is refused.
 * Everything else that changes the graph beyond the block is named on the
 * card. Privacy is enforced here, never left to the prompt.
 */

/** Pages and tags looked up per proposal (like the Bridge). */
const MAX_LOOKUPS = 20;
const MAX_BLOCK_TEXT = 10_000;

export type ProposedTextOptions = {
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  locality: Locality;
  /** Tags the target block already carries (titles); keeping one is never a new change. */
  existingTags?: readonly string[];
};

/** One block's text: line endings normalized, not empty, bounded. */
export function normalizeBlockText(value: string): string {
  const text = value.replace(CARRIAGE_RETURN_LINE_BREAK, '\n').replace(TRAILING_WHITESPACE, '');
  if (text.trim() === '') throw new ToolInputError('The block text is empty.');

  if (text.length > MAX_BLOCK_TEXT) {
    throw new ToolInputError(`The block text is too long (max ${MAX_BLOCK_TEXT} characters).`);
  }

  return text;
}

/** Refuses markup a native edit cannot write safely. */
function assertPlainMarkup(text: string): void {
  if (text.toLowerCase().includes(HIDDEN_MARK)) {
    throw new ToolInputError(
      `The text contains "${HIDDEN_MARK}". That marks something the user's privacy settings hide from you; writing it would overwrite the real content. Leave that part out or ask the user.`,
    );
  }

  if (text.includes('((') || BLOCK_ID_MARKER.test(text)) {
    throw new ToolInputError(
      'Block references are not supported in native edits yet. Leave them out, or link a page as [[Page]].',
    );
  }

  if (text.includes('{{')) throw new ToolInputError('Macros ({{…}}) are not supported in native edits.');

  if (PROPERTY_LINE.test(text)) {
    throw new ToolInputError(
      'Property lines ("name:: value") stay plain text in a DB graph. Use update_tags_and_properties to set a property.',
    );
  }
}

/** Each tag once, as first written, whatever its letter case. */
function uniqueTagNames(text: string): string[] {
  const names = new Map<string, string>();

  for (const raw of tagsIn(text)) {
    const name = raw.trim();
    if (name !== '' && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }

  return [...names.values()];
}

function privacyTagWarnings(name: string, policy: Policy): string[] {
  const level = policy.tagLevel(name);
  if (level === 'hidden') return [`Adds #${name}, one of your privacy tags: no model can read this block afterwards.`];

  return level === 'local'
    ? [`Adds #${name}, one of your privacy tags: only local models can read this block afterwards.`]
    : [];
}

async function reviewTag(name: string, options: ProposedTextOptions): Promise<string[]> {
  const isNew = !(options.existingTags ?? []).some((tag) => tag.toLowerCase() === name.toLowerCase());

  if (isNew && options.policy.tagWrite(name) === 'blocked') {
    throw new ToolInputError(
      `#${name} can make notes more visible under the user's privacy rules, so only the user may add it.`,
    );
  }

  const page = await options.reader.pageByTitle(name);

  if (page && !page.ident?.includes('class/')) {
    throw new ToolInputError(
      `A page named "${name}" exists but is not a tag; #${name} would create a second "${name}". Link the page as [[${name}]] instead, or ask the user to make it a tag.`,
    );
  }

  return [...(page ? [] : [`Creates a new tag #${name}.`]), ...(isNew ? privacyTagWarnings(name, options.policy) : [])];
}

async function reviewLink(title: string, options: ProposedTextOptions): Promise<string[]> {
  const page = await options.reader.pageByTitle(title);
  if (!page) return [`Creates a new page "${title}".`];

  const { visibility } = options.policy.evaluate({ node: page, chain: isPage(page) ? [] : chainOf(page) });
  return visibleTo(visibility, options.locality) ? [] : [`Links to "${title}", a page this AI can't see.`];
}

/** Throws for text that must not be written; returns the warnings the card shows. */
export async function reviewProposedText(text: string, options: ProposedTextOptions): Promise<string[]> {
  assertPlainMarkup(text);
  const warnings = webLinkWarnings(text);
  const tagNames = uniqueTagNames(text);
  if (tagNames.length > MAX_LOOKUPS) throw new ToolInputError(`Too many tags in one block (max ${MAX_LOOKUPS}).`);

  for (const name of tagNames) warnings.push(...(await reviewTag(name, options)));
  for (const title of linkedPageTitles(text, MAX_LOOKUPS)) warnings.push(...(await reviewLink(title, options)));

  return warnings;
}
