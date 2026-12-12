import { chainOf, isPage } from '../../../../core/src/graph/graph-entities.ts';
import { canSet, parseDateTime, parseDay } from '../../../../core/src/graph/graph-properties.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { AuditPort } from '../../../../core/src/contracts/audit.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import { visibleTo } from '../privacy/index.ts';
import type { Policy } from '../privacy/index.ts';
import { ToolInputError } from '../tool-runner/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-runner/index.ts';

/** As in the Bridge's update_blocks / update_page: a large tag run still fits one card. */
export const MAX_METADATA_BLOCKS = 200;
export const MAX_METADATA_PAGES = 100;
const MAX_NAMES = 20;
const TAG_NAME = /^[^#[\]()\n\r]{1,100}$/u;

export type SdkMetadataEditor = {
  upsertBlockProperty(uuid: string, property: string, value: string | number | boolean): Promise<void>;
  removeBlockProperty(uuid: string, property: string): Promise<void>;
  addBlockTag(uuid: string, tagUuid: string): Promise<void>;
  removeBlockTag(uuid: string, tagUuid: string): Promise<void>;
  /** Makes a real (user) tag and returns its uuid. */
  createTag(title: string): Promise<string>;
};

export type PluginEngineReviewedMetadataWriteOptions = {
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  ensureGraph: () => Promise<void>;
  editor: SdkMetadataEditor;
  audit: AuditPort;
  resolveBlockRef(reference: string, context: ToolContext): string;
};

type Tag = { title: string; uuid: string | null; id: number | null };
type PropertySet = { info: PropertyInfo; value: string | number | boolean; shown: string };
type Target = { node: GNode; label: string };

function stopped(context: ToolContext, signal?: AbortSignal): boolean {
  return context.signal?.aborted === true || signal?.aborted === true;
}

function names(raw: unknown, field: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_NAMES || raw.some((entry) => typeof entry !== 'string')) throw new ToolInputError(`"${field}" must be a list of at most ${MAX_NAMES} names`);
  return [...new Set((raw as string[]).map((entry) => entry.trim().replace(/^#/u, '').replace(/^\[\[(.*)\]\]$/u, '$1').trim()).filter((entry) => entry !== ''))];
}

function shortText(text: string): string {
  const line = text.replace(/\s+/gu, ' ').trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line || '(empty block)';
}

/**
 * One reviewed card that adds or removes tags and sets or removes properties on many blocks
 * and pages at once (the browser twin of the Bridge's update_blocks and update_page). It
 * replaces four single-block tools, so a small model with a 1,536-token prompt pays for one
 * schema. Privacy: privacy tags only as the policy allows (#private add-only), privacy
 * properties and publishing settings never, and only blocks and pages this model may see.
 * A new tag name becomes a real tag after approval (Logseq's createPage with class: true).
 */
export function pluginEngineReviewedMetadataWriteTool(options: PluginEngineReviewedMetadataWriteOptions): ToolDef {
  const editor = options?.editor;
  if (!options?.reader || !options.policy || typeof options.ensureGraph !== 'function' || !editor || ['upsertBlockProperty', 'removeBlockProperty', 'addBlockTag', 'removeBlockTag', 'createTag'].some((method) => typeof (editor as Record<string, unknown>)[method] !== 'function') || !options.audit || typeof options.resolveBlockRef !== 'function') {
    throw new Error('plugin-engine reviewed metadata writes require reader, policy, graph guard, SDK editor, audit, and block references');
  }
  const visible = (node: GNode, context: ToolContext): boolean => visibleTo(options.policy.evaluate({ node, chain: isPage(node) ? [] : chainOf(node) }).visibility, context.locality);

  const blockTarget = async (reference: unknown, context: ToolContext): Promise<Target> => {
    if (typeof reference !== 'string' || reference.length > 64) throw new ToolInputError('"blocks" holds block_ref values from get_page');
    const uuid = options.resolveBlockRef(reference, context);
    const node = (await options.reader.byUuids([uuid])).find((candidate) => candidate.uuid?.toLowerCase() === uuid.toLowerCase());
    if (!node || isPage(node) || node.createdFromProperty !== null || !visible(node, context)) throw new ToolInputError(`The block ${reference} is unavailable. Read its page again first.`);
    return { node, label: shortText(node.title) };
  };
  const pageTarget = async (raw: unknown, context: ToolContext): Promise<Target> => {
    const title = typeof raw === 'string' ? raw.trim().replace(/^\[\[(.*)\]\]$/u, '$1').trim() : '';
    const node = title === '' || title.length > 300 ? null : await options.reader.pageByTitle(title);
    if (!node || !isPage(node) || !visible(node, context)) throw new ToolInputError(`There is no page "${title}" you can see.`);
    return { node, label: `[[${node.title}]]` };
  };
  const findTag = async (name: string): Promise<GNode | null> => {
    const lower = name.toLowerCase();
    const candidates = await options.reader.byIds((await options.reader.searchTags(lower)).slice(0, 100));
    return candidates.find((candidate) => candidate.title.toLowerCase() === lower && candidate.ident?.includes('class/') === true) ?? null;
  };
  const tagsFor = async (requested: string[], action: 'add' | 'remove'): Promise<{ tags: Tag[]; created: string[] }> => {
    const tags: Tag[] = [];
    const created: string[] = [];
    for (const name of requested) {
      if (!TAG_NAME.test(name)) throw new ToolInputError(`"${name.slice(0, 40)}" is not a tag name.`);
      const permission = options.policy.tagWrite(name);
      if (permission === 'blocked' || (action === 'remove' && permission === 'add-only')) throw new ToolInputError(`#${name} is one of the user's privacy tags. It can${permission === 'add-only' ? ' only be added' : ' only be changed by the user'}.`);
      const tag = await findTag(name);
      if (tag?.ident?.startsWith('logseq.class/')) throw new ToolInputError(`#${tag.title} is a Logseq built-in tag. For a task, set the status property instead.`);
      if (tag) {
        tags.push({ title: tag.title, uuid: tag.uuid, id: tag.id });
        continue;
      }
      if (action === 'remove') throw new ToolInputError(`There is no tag #${name}.`);
      // Logseq would make a second entity with the same title, and links would then point at it.
      const page = await options.reader.pageByTitle(name);
      if (page) throw new ToolInputError(`A page named "${page.title}" exists but isn't a tag. Ask the user to turn it into a tag first.`);
      tags.push({ title: name, uuid: null, id: null });
      created.push(name);
    }
    return { tags, created };
  };
  const findProperty = async (raw: string): Promise<PropertyInfo> => {
    const requested = raw.trim().replace(/::$/u, '').trim().toLowerCase();
    const info = [...(await options.reader.properties()).values()].find((candidate) => candidate.ident.toLowerCase() === requested || candidate.title.toLowerCase() === requested);
    if (!info) throw new ToolInputError(`There is no property "${raw}". Only existing properties can be changed.`);
    if (options.policy.isProtectedProperty(info.title)) throw new ToolInputError(`"${info.title}" is a privacy property and only the user may change it.`);
    if (!canSet(info)) throw new ToolInputError(`"${info.title}" is not a property the AI may change.`);
    return info;
  };
  /**
   * Converts the model's value to what Logseq DB stores for this property type
   * (verified live on 2.0.2). A wrong choice title would silently clear the old
   * value, a date needs that day's journal page, and a page value goes by db id:
   * a title makes Logseq create a second page with that title (probed 2026-12-08).
   */
  const typedValue = async (info: PropertyInfo, raw: unknown, context: ToolContext): Promise<{ value: string | number | boolean; shown: string }> => {
    if (info.choices.length > 0) {
      const choices = info.choices.map((choice) => choice.title).join(', ');
      const wanted = typeof raw === 'string' ? raw.toLowerCase().replace(/[\s_-]+/gu, '') : null;
      const choice = wanted === null ? undefined : info.choices.find((candidate) => candidate.title.toLowerCase().replace(/[\s_-]+/gu, '') === wanted);
      if (!choice) throw new ToolInputError(`"${info.title}" takes one of: ${choices}.`);
      return { value: choice.title, shown: choice.title };
    }
    switch (info.type) {
      case 'checkbox': {
        if (typeof raw === 'boolean') return { value: raw, shown: String(raw) };
        if (typeof raw === 'string' && /^(?:true|false)$/iu.test(raw.trim())) return { value: raw.trim().toLowerCase() === 'true', shown: raw.trim().toLowerCase() };
        throw new ToolInputError(`"${info.title}" is a checkbox: use true or false.`);
      }
      case 'number': {
        const number = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw.trim()) : Number.NaN;
        if (!Number.isFinite(number)) throw new ToolInputError(`"${info.title}" is a number.`);
        return { value: number, shown: String(number) };
      }
      case 'url': {
        let url: URL | null = null;
        try {
          url = typeof raw === 'string' ? new URL(raw.trim()) : null;
        } catch {
          url = null;
        }
        if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) throw new ToolInputError(`"${info.title}" needs a full http(s) URL.`);
        return { value: url.href, shown: url.href };
      }
      case 'date': {
        const day = typeof raw === 'string' ? parseDay(raw) : null;
        if (day === null) throw new ToolInputError(`"${info.title}" is a date: use YYYY-MM-DD.`);
        const journal = await options.reader.journalByDay(day);
        if (!journal || !visibleTo(options.policy.evaluate({ node: journal, chain: [] }).visibility, context.locality)) throw new ToolInputError(`There is no journal page for ${String(raw).trim()} yet, so "${info.title}" cannot point to it.`);
        return { value: journal.id, shown: journal.title };
      }
      case 'datetime': {
        const milliseconds = typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : typeof raw === 'string' ? parseDateTime(raw) : null;
        if (milliseconds === null) throw new ToolInputError(`"${info.title}" is a date and time: use YYYY-MM-DD or YYYY-MM-DD HH:MM.`);
        return { value: milliseconds, shown: new Date(milliseconds).toISOString() };
      }
      case 'node': {
        const title = typeof raw === 'string' ? raw.trim().replace(/^\[\[(.*)\]\]$/u, '$1').trim() : '';
        const page = title === '' ? null : await options.reader.pageByTitle(title);
        if (!page || !isPage(page) || !visibleTo(options.policy.evaluate({ node: page, chain: [] }).visibility, context.locality)) throw new ToolInputError(`"${info.title}" points to a page, and "${title}" is not an existing page you can see.`);
        return { value: page.id, shown: `[[${page.title}]]` };
      }
      default: {
        if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 2_000) throw new ToolInputError(`"${info.title}" must be non-empty text of at most 2,000 characters.`);
        // Text values are blocks: links, tags or references in them would create pages or tags.
        if (/\[\[|\(\(|(?:^|\s)#\S/u.test(raw)) throw new ToolInputError('Text property values cannot contain links, tags or block references.');
        return { value: raw.trim(), shown: raw.trim() };
      }
    }
  };
  const record = async (context: ToolContext, view: Parameters<NonNullable<ToolContext['resolved']>>[0], outcome: 'applied' | 'rejected' | 'failed' | 'aborted', detail: string, targets: Target[]): Promise<void> => {
    context.resolved?.(view, outcome, detail);
    await options.audit.record({ kind: 'write', chatId: context.chatId ?? 'plugin', ...(context.turnId === undefined ? {} : { turnId: context.turnId }), tool: 'update_tags_and_properties', outcome, targetUuids: targets.flatMap((target) => (target.node.uuid ? [target.node.uuid] : [])), locality: context.locality });
  };

  return {
    name: 'update_tags_and_properties',
    kind: 'write',
    chatOnly: true,
    description:
      'Propose one change for many blocks and/or pages at once: add or remove tags, set or remove properties. One card for the user to approve. ' +
      'blocks: block_ref values from get_page. pages: exact page titles. A tag that does not exist yet is created. ' +
      'Property values: numbers, true/false, YYYY-MM-DD (that journal page must exist), an existing page title for page properties, a full URL; status takes Backlog, Todo, Doing, In Review, Done or Canceled.',
    inputSchema: {
      type: 'object',
      properties: {
        blocks: { type: 'array', items: { type: 'string' }, maxItems: MAX_METADATA_BLOCKS },
        pages: { type: 'array', items: { type: 'string' }, maxItems: MAX_METADATA_PAGES },
        add_tags: { type: 'array', items: { type: 'string' } },
        remove_tags: { type: 'array', items: { type: 'string' } },
        set_properties: { type: 'object' },
        remove_properties: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: false,
    },
    label: (args) => {
      const count = (Array.isArray(args.blocks) ? args.blocks.length : 0) + (Array.isArray(args.pages) ? args.pages.length : 0);
      return count > 1 ? `proposing tag and property changes on ${count} items` : 'proposing a tag or property change';
    },
    run: async (args, context): Promise<ToolOutput> => {
      const allowed = new Set(['blocks', 'pages', 'add_tags', 'remove_tags', 'set_properties', 'remove_properties']);
      const unknown = Object.keys(args).find((key) => !allowed.has(key));
      if (unknown) throw new ToolInputError(`update_tags_and_properties has no "${unknown}" field`);
      const blockRefs = args.blocks ?? [];
      const pageTitles = args.pages ?? [];
      if (!Array.isArray(blockRefs) || blockRefs.length > MAX_METADATA_BLOCKS) throw new ToolInputError(`"blocks" is a list of at most ${MAX_METADATA_BLOCKS} block_ref values`);
      if (!Array.isArray(pageTitles) || pageTitles.length > MAX_METADATA_PAGES) throw new ToolInputError(`"pages" is a list of at most ${MAX_METADATA_PAGES} page titles`);
      if (blockRefs.length + pageTitles.length === 0) throw new ToolInputError('Give "blocks", "pages" or both.');
      const addNames = names(args.add_tags, 'add_tags');
      const removeNames = names(args.remove_tags, 'remove_tags');
      const removePropertyNames = names(args.remove_properties, 'remove_properties');
      const rawSets = args.set_properties ?? {};
      if (rawSets === null || typeof rawSets !== 'object' || Array.isArray(rawSets) || Object.keys(rawSets).length > MAX_NAMES) throw new ToolInputError(`"set_properties" maps at most ${MAX_NAMES} property names to values`);
      if (addNames.length + removeNames.length + removePropertyNames.length + Object.keys(rawSets).length === 0) throw new ToolInputError('Nothing to change: give add_tags, remove_tags, set_properties or remove_properties.');
      if (addNames.some((name) => removeNames.some((other) => other.toLowerCase() === name.toLowerCase()))) throw new ToolInputError('A tag cannot be both added and removed.');

      await options.ensureGraph();
      const targets: Target[] = [];
      const seen = new Set<number>();
      for (const target of [...(await Promise.all(blockRefs.map((reference) => blockTarget(reference, context)))), ...(await Promise.all(pageTitles.map((title) => pageTarget(title, context))))]) {
        if (seen.has(target.node.id)) throw new ToolInputError(`${target.label} is listed twice.`);
        seen.add(target.node.id);
        targets.push(target);
      }
      const added = await tagsFor(addNames, 'add');
      const removed = (await tagsFor(removeNames, 'remove')).tags;
      const sets: PropertySet[] = [];
      for (const [name, raw] of Object.entries(rawSets as Record<string, unknown>)) {
        const info = await findProperty(name);
        sets.push({ info, ...(await typedValue(info, raw, context)) });
      }
      const removals = await Promise.all(removePropertyNames.map((name) => findProperty(name)));
      if ([...sets.map((set) => set.info.ident), ...removals.map((info) => info.ident)].some((ident, index, all) => all.indexOf(ident) !== index)) throw new ToolInputError('A property is listed twice.');

      const describe = (node: GNode, after: boolean): string => {
        const tagTitles = node.tags.filter((tag) => !tag.ident?.startsWith('logseq.class/')).map((tag) => tag.title);
        const tags = after ? [...tagTitles.filter((title) => !removed.some((tag) => tag.title.toLowerCase() === title.toLowerCase())), ...added.tags.map((tag) => tag.title).filter((title) => !tagTitles.some((existing) => existing.toLowerCase() === title.toLowerCase()))] : tagTitles;
        const touched = [...sets.map((set) => set.info), ...removals];
        const properties = touched.map((info) => {
          const current = node.properties.find((entry) => entry.info.ident === info.ident)?.values.map((value) => value.text).join(', ');
          const next = after ? (sets.find((set) => set.info.ident === info.ident)?.shown ?? null) : (current ?? null);
          return next === null ? null : `${info.title}:: ${next}`;
        }).filter((entry): entry is string => entry !== null);
        return [tags.map((title) => (/\s/u.test(title) ? `#[[${title}]]` : `#${title}`)).join(' '), ...properties].filter((part) => part !== '').join(' · ') || '(none)';
      };
      if (!context.approve) throw new ToolInputError('Writes need the Logseq AI panel, where you approve them.');
      const { view, decision } = await context.approve({
        tool: 'update_tags_and_properties',
        title: targets.length === 1 ? 'Change tags or properties?' : `Change tags or properties on ${targets.length} items?`,
        target: targets.length === 1 ? targets[0]!.label : `${targets.length} privacy-visible blocks and pages`,
        body: targets.length === 1 ? { kind: 'diff', before: describe(targets[0]!.node, false), after: describe(targets[0]!.node, true) } : { kind: 'diffs', items: targets.map((target) => ({ before: `${target.label}: ${describe(target.node, false)}`, after: `${target.label}: ${describe(target.node, true)}` })) },
        warnings: added.created.length > 0 ? [`Creates the new tag${added.created.length === 1 ? '' : 's'} ${added.created.map((name) => `#${name}`).join(', ')}.`] : [],
        alwaysAsk: true,
      });
      if (decision.decision !== 'apply' || stopped(context, decision.signal)) {
        const outcome = decision.reason === 'aborted' || stopped(context, decision.signal) ? 'aborted' : 'rejected';
        await record(context, view, outcome, 'nothing applied', targets);
        return { text: `The user ${outcome === 'aborted' ? 'aborted' : 'rejected'} this change; nothing was changed.`, sentUuids: [], hiddenCount: 0 };
      }
      let done = 0;
      try {
        await options.ensureGraph();
        for (const tag of added.tags) {
          if (tag.uuid !== null) continue;
          // Re-check: the user may have made this name a page or tag while the card was open.
          const existing = await findTag(tag.title);
          if (existing) tag.uuid = existing.uuid;
          else if (await options.reader.pageByTitle(tag.title)) throw new ToolInputError(`A page named "${tag.title}" appeared while the card was open.`);
          else tag.uuid = await editor.createTag(tag.title);
          if (!tag.uuid) throw new ToolInputError(`Logseq did not create #${tag.title}.`);
        }
        for (const target of targets) {
          if (stopped(context, decision.signal)) throw new Error('aborted');
          const fresh = (await options.reader.byIds([target.node.id]))[0];
          if (!fresh?.uuid || !visible(fresh, context)) throw new ToolInputError(`${target.label} changed or was hidden while the card was open.`);
          for (const tag of added.tags) if (!fresh.tags.some((existing) => existing.title.toLowerCase() === tag.title.toLowerCase())) await editor.addBlockTag(fresh.uuid, tag.uuid as string);
          for (const tag of removed) if (fresh.tags.some((existing) => existing.id === tag.id)) await editor.removeBlockTag(fresh.uuid, tag.uuid as string);
          for (const set of sets) await editor.upsertBlockProperty(fresh.uuid, set.info.ident, set.value);
          for (const info of removals) if (fresh.properties.some((entry) => entry.info.ident === info.ident)) await editor.removeBlockProperty(fresh.uuid, info.ident);
          done += 1;
          context.progress?.(view, done, targets.length);
        }
      } catch (error) {
        const wasAborted = stopped(context, decision.signal);
        const detail = wasAborted ? 'stopped' : error instanceof Error ? error.message : 'Logseq refused the change';
        await record(context, view, wasAborted ? 'aborted' : 'failed', `${done} of ${targets.length} changed; ${detail}`.slice(0, 500), targets);
        return { text: `${done} of ${targets.length} items changed, then ${wasAborted ? 'the user stopped it' : `Logseq refused: ${detail}`}.`, sentUuids: [], hiddenCount: 0 };
      }
      await record(context, view, 'applied', `${targets.length} item${targets.length === 1 ? '' : 's'}`, targets);
      return { text: `Applied to ${targets.length} item${targets.length === 1 ? '' : 's'}.`, sentUuids: [], hiddenCount: 0 };
    },
  };
}
