import { chainOf, isPage } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import type { Locality } from '../../../../core/src/policy/privacy-policy.ts';
import { HIDDEN_MARK } from '../../../../core/src/policy/privacy-redaction.ts';
import { linkedPageTitles, tagsIn, webLinkWarnings } from '../../../../core/src/tools/graph-write-text.ts';
import { visibleTo } from '../privacy/index.ts';
import type { Policy } from '../privacy/index.ts';
import { ToolInputError } from '../tool-runner/index.ts';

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
  const text = value.replace(/\r\n?/g, '\n').replace(/\s+$/u, '');
  if (text.trim() === '') throw new ToolInputError('The block text is empty.');
  if (text.length > MAX_BLOCK_TEXT) throw new ToolInputError(`The block text is too long (max ${MAX_BLOCK_TEXT} characters).`);
  return text;
}

/** Throws for text that must not be written; returns the warnings the card shows. */
export async function reviewProposedText(text: string, options: ProposedTextOptions): Promise<string[]> {
  if (text.toLowerCase().includes(HIDDEN_MARK)) {
    throw new ToolInputError(`The text contains "${HIDDEN_MARK}". That marks something the user's privacy settings hide from you; writing it would overwrite the real content. Leave that part out or ask the user.`);
  }
  if (text.includes('((') || /\(id:[0-9a-f]{8}-[0-9a-f-]{27}\)/iu.test(text)) {
    throw new ToolInputError('Block references are not supported in native edits yet. Leave them out, or link a page as [[Page]].');
  }
  if (text.includes('{{')) throw new ToolInputError('Macros ({{…}}) are not supported in native edits.');
  if (/^\s*[^\s:#][^:\n]{0,80}::(?:\s|$)/mu.test(text)) {
    throw new ToolInputError('Property lines ("name:: value") stay plain text in a DB graph. Use update_tags_and_properties to set a property.');
  }
  const warnings = webLinkWarnings(text);
  const existing = new Set((options.existingTags ?? []).map((tag) => tag.toLowerCase()));
  const tagNames = new Map<string, string>();
  for (const raw of tagsIn(text)) {
    const name = raw.trim();
    if (name !== '' && !tagNames.has(name.toLowerCase())) tagNames.set(name.toLowerCase(), name);
  }
  for (const name of [...tagNames.values()].slice(0, MAX_LOOKUPS)) {
    const already = existing.has(name.toLowerCase());
    if (options.policy.tagWrite(name) === 'blocked' && !already) {
      throw new ToolInputError(`#${name} can make notes more visible under the user's privacy rules, so only the user may add it.`);
    }
    const page = await options.reader.pageByTitle(name);
    if (page && !page.ident?.includes('class/')) {
      throw new ToolInputError(`A page named "${name}" exists but is not a tag; #${name} would create a second "${name}". Link the page as [[${name}]] instead, or ask the user to make it a tag.`);
    }
    if (!page) warnings.push(`Creates a new tag #${name}.`);
    if (!already) {
      const level = options.policy.tagLevel(name);
      if (level === 'hidden') warnings.push(`Adds #${name}, one of your privacy tags: no model can read this block afterwards.`);
      else if (level === 'local') warnings.push(`Adds #${name}, one of your privacy tags: only local models can read this block afterwards.`);
    }
  }
  if (tagNames.size > MAX_LOOKUPS) throw new ToolInputError(`Too many tags in one block (max ${MAX_LOOKUPS}).`);
  for (const title of linkedPageTitles(text, MAX_LOOKUPS)) {
    const page = await options.reader.pageByTitle(title);
    if (!page) {
      warnings.push(`Creates a new page "${title}".`);
      continue;
    }
    if (!visibleTo(options.policy.evaluate({ node: page, chain: isPage(page) ? [] : chainOf(page) }).visibility, options.locality)) {
      warnings.push(`Links to "${title}", a page this AI can't see.`);
    }
  }
  return warnings;
}
