import { isPage } from '../graph/graph-entities.ts';
import type { GNode } from '../graph/graph-entities.ts';
import type { Rule } from './privacy-rules.ts';

/** Where a model invocation will run. Local models may see local-only data. */
export type Locality = 'cloud' | 'local';
export type Visibility = 'hidden' | 'local' | 'cloud';
/** What a model may do with a tag that privacy settings recognize. */
export type TagWrite = 'normal' | 'add-only' | 'blocked';

export type Subject = {
  node: GNode;
  /** Parents, nearest first, ending with the page. Empty when the node is itself a page. */
  chain: GNode[];
};

export type Verdict = { visibility: Visibility; reason: string };
/** The local/cloud/none lists stored outside this pure policy object. */
export type Levels = { local: readonly Rule[]; cloud: readonly Rule[]; none: readonly Rule[] };
export type PolicyOptions = { deny: readonly Rule[]; allow: readonly Rule[] };

export const PRIVATE_TAG = 'private';
export const ACCESS_PROPERTY = 'ai-access';

const RANK: Record<Visibility, number> = { cloud: 0, local: 1, hidden: 2 };

export function stricter(firstVisibility: Visibility, secondVisibility: Visibility): Visibility {
  return RANK[firstVisibility] >= RANK[secondVisibility] ? firstVisibility : secondVisibility;
}

/** True when a proposed location is at least as private as the current one. */
export function isNoLessRestrictive(nextVisibility: Visibility, currentVisibility: Visibility): boolean {
  return RANK[nextVisibility] >= RANK[currentVisibility];
}

export function visibleTo(visibility: Visibility, locality: Locality): boolean {
  return locality === 'cloud' ? visibility === 'cloud' : visibility !== 'hidden';
}

/**
 * Privacy filter shared by the Companion and future plugin engine. It decides
 * per normalized graph node; graph adapters and storage stay outside it.
 */
export class Policy {
  readonly deny: readonly Rule[];
  readonly allow: readonly Rule[];
  #levels: Levels = { local: [{ kind: 'tag', tag: PRIVATE_TAG, source: `#${PRIVATE_TAG}` }], cloud: [], none: [] };

  constructor(options: PolicyOptions) {
    this.deny = options.deny;
    this.allow = options.allow;
  }

  setLevels(levels: Levels): void {
    this.#levels = levels;
  }

  #allRules(): Rule[] {
    const { local, cloud, none } = this.#levels;
    return [...this.deny, ...this.allow, ...local, ...cloud, ...none];
  }

  /** Privacy tags only tighten; a model can never use one to expose a note. */
  tagWrite(name: string): TagWrite {
    const mayLoosen = [...this.allow, ...this.#levels.cloud].some((rule) => namesTag(rule, name));
    if (mayLoosen) return 'blocked';
    if (name.toLowerCase() === PRIVATE_TAG) return 'add-only';
    const mayTighten = [...this.deny, ...this.#levels.local, ...this.#levels.none].some((rule) => namesTag(rule, name));
    return mayTighten ? 'add-only' : 'normal';
  }

  isProtectedTag(name: string): boolean {
    return this.tagWrite(name) !== 'normal';
  }

  isProtectedProperty(name: string): boolean {
    const title = name.toLowerCase();
    return title === ACCESS_PROPERTY || this.#allRules().some((rule) => (rule.kind === 'property' && rule.name === title) || (rule.kind === 'regex' && rule.re.test(name)));
  }

  /** What a tag does by itself under the rules as they are now: null if it does nothing. */
  tagLevel(name: string): 'hidden' | 'local' | null {
    if ([...this.deny, ...this.#levels.none].some((rule) => namesTag(rule, name))) return 'hidden';
    return this.#levels.local.some((rule) => namesTag(rule, name)) ? 'local' : null;
  }

  evaluate(subject: Subject): Verdict {
    const subjectNodes = [subject.node, ...subject.chain];
    const page = isPage(subject.node) ? subject.node : subject.chain.at(-1);
    if (!page || !isPage(page)) return { visibility: 'hidden', reason: 'page unknown' };
    if (!isPage(subject.node) && page.id !== subject.node.pageId) return { visibility: 'hidden', reason: 'parent chain incomplete' };

    const { local, cloud, none } = this.#levels;
    for (const rule of [...this.deny, ...none]) {
      if (matches(rule, subjectNodes, page)) return { visibility: 'hidden', reason: `deny ${rule.source}` };
    }
    if (this.allow.length > 0 && !this.allow.some((rule) => matches(rule, subjectNodes, page))) {
      return { visibility: 'hidden', reason: 'not in allow list' };
    }

    let visibility: Visibility = 'cloud';
    let reason = 'visible';
    if (cloud.length > 0 && !cloud.some((rule) => matches(rule, subjectNodes, page))) {
      visibility = 'local';
      reason = 'not in the Cloud list';
    }
    const matchingLocalRule = local.find((rule) => matches(rule, subjectNodes, page));
    if (matchingLocalRule) {
      visibility = 'local';
      reason = matchingLocalRule.source;
    }
    for (const node of subjectNodes) {
      for (const value of node.props.get(ACCESS_PROPERTY) ?? []) {
        const mark = value.trim().toLowerCase();
        const markedVisibility: Visibility = mark === 'cloud-ok' ? 'cloud' : mark === 'local-only' ? 'local' : 'hidden';
        if (RANK[markedVisibility] > RANK[visibility]) {
          visibility = markedVisibility;
          reason = `${ACCESS_PROPERTY}:: ${value}`;
        }
      }
    }
    return { visibility, reason };
  }
}

function namesTag(rule: Rule, name: string): boolean {
  return (rule.kind === 'tag' && rule.tag === name.toLowerCase()) || (rule.kind === 'regex' && rule.re.test(name));
}

function matches(rule: Rule, subjectNodes: readonly GNode[], page: GNode): boolean {
  const pageTitle = page.title.toLowerCase();
  switch (rule.kind) {
    case 'page':
      return pageTitle === rule.title || page.name === rule.title;
    case 'namespace':
      return pageTitle.startsWith(rule.prefix);
    case 'tag':
      // The tag's own page too: a model that may not read #therapy notes shouldn't learn that a
      // #therapy tag exists either (list_tags, search_tags, page lists).
      return pageTitle === rule.tag || subjectNodes.some((node) => node.tags.some((tag) => tag.title.toLowerCase() === rule.tag));
    case 'journal': {
      const day = page.journalDay;
      if (day === null) return false;
      return (rule.from === null || day >= rule.from) && (rule.to === null || day <= rule.to);
    }
    case 'property':
      return subjectNodes.some((node) => {
        const values = node.props.get(rule.name);
        if (!values) return false;
        return rule.value === null || values.some((propertyValue) => propertyValue.trim().toLowerCase() === rule.value);
      });
    case 'regex':
      // Every page has Logseq's own #Page tag, so a regex must skip that built-in tag.
      return rule.re.test(page.title) || subjectNodes.some((node) => node.tags.some((tag) => !tag.ident?.startsWith('logseq.class/') && rule.re.test(tag.title)) || [...node.props.keys()].some((propertyName) => rule.re.test(propertyName)));
  }
}
