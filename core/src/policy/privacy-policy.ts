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

/** What an `ai-access` value allows. Any other value hides the note (fail closed). */
const MARK_VISIBILITY: ReadonlyMap<string, Visibility> = new Map([
  ['cloud-ok', 'cloud'],
  ['local-only', 'local'],
]);

const RANK: Record<Visibility, number> = { cloud: 0, local: 1, hidden: 2 };

export function stricterVisibility(firstVisibility: Visibility, secondVisibility: Visibility): Visibility {
  return RANK[firstVisibility] >= RANK[secondVisibility] ? firstVisibility : secondVisibility;
}

/** True when a proposed location is at least as private as the current one. */
export function isNoLessRestrictive(nextVisibility: Visibility, currentVisibility: Visibility): boolean {
  return RANK[nextVisibility] >= RANK[currentVisibility];
}

export function visibleTo(visibility: Visibility, locality: Locality): boolean {
  return locality === 'cloud' ? visibility === 'cloud' : visibility !== 'hidden';
}

/** The evaluated node with its parents, and the page it lives on. */
type RuleTarget = { nodes: readonly GNode[]; page: GNode };

/** `ai-access` marks on the node or any parent only tighten the verdict. */
function stricterMark(verdict: Verdict, nodes: readonly GNode[]): Verdict {
  let strictest = verdict;

  for (const value of nodes.flatMap((node) => node.props.get(ACCESS_PROPERTY) ?? [])) {
    const visibility = MARK_VISIBILITY.get(value.trim().toLowerCase()) ?? 'hidden';

    if (RANK[visibility] > RANK[strictest.visibility]) {
      strictest = { visibility, reason: `${ACCESS_PROPERTY}:: ${value}` };
    }
  }

  return strictest;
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
    return (
      title === ACCESS_PROPERTY ||
      this.#allRules().some(
        (rule) => (rule.kind === 'property' && rule.name === title) || (rule.kind === 'regex' && rule.re.test(name)),
      )
    );
  }

  /** What a tag does by itself under the rules as they are now: null if it does nothing. */
  tagLevel(name: string): 'hidden' | 'local' | null {
    if ([...this.deny, ...this.#levels.none].some((rule) => namesTag(rule, name))) return 'hidden';

    return this.#levels.local.some((rule) => namesTag(rule, name)) ? 'local' : null;
  }

  evaluate(subject: Subject): Verdict {
    const nodes = [subject.node, ...subject.chain];
    const page = isPage(subject.node) ? subject.node : subject.chain.at(-1);
    if (!page || !isPage(page)) return { visibility: 'hidden', reason: 'page unknown' };

    if (!isPage(subject.node) && page.id !== subject.node.pageId) {
      return { visibility: 'hidden', reason: 'parent chain incomplete' };
    }

    const target: RuleTarget = { nodes, page };
    return this.#hiddenVerdict(target) ?? stricterMark(this.#listVerdict(target), nodes);
  }

  #hiddenVerdict(target: RuleTarget): Verdict | null {
    const denied = [...this.deny, ...this.#levels.none].find((rule) => ruleMatches(rule, target));
    if (denied) return { visibility: 'hidden', reason: `deny ${denied.source}` };

    if (this.allow.length > 0 && !this.allow.some((rule) => ruleMatches(rule, target))) {
      return { visibility: 'hidden', reason: 'not in allow list' };
    }

    return null;
  }

  #listVerdict(target: RuleTarget): Verdict {
    const { local, cloud } = this.#levels;
    const matchingLocalRule = local.find((rule) => ruleMatches(rule, target));
    if (matchingLocalRule) return { visibility: 'local', reason: matchingLocalRule.source };

    if (cloud.length > 0 && !cloud.some((rule) => ruleMatches(rule, target))) {
      return { visibility: 'local', reason: 'not in the Cloud list' };
    }

    return { visibility: 'cloud', reason: 'visible' };
  }
}

function namesTag(rule: Rule, name: string): boolean {
  return (rule.kind === 'tag' && rule.tag === name.toLowerCase()) || (rule.kind === 'regex' && rule.re.test(name));
}

function ruleMatches(rule: Rule, { nodes, page }: RuleTarget): boolean {
  const pageTitle = page.title.toLowerCase();

  switch (rule.kind) {
    case 'page':
      return pageTitle === rule.title || page.name === rule.title;
    case 'namespace':
      return pageTitle.startsWith(rule.prefix);
    case 'tag':
      // The tag's own page too: a model that may not read #therapy notes shouldn't learn that a
      // #therapy tag exists either (list_tags, search_tags, page lists).
      return pageTitle === rule.tag || nodes.some((node) => hasTag(node, rule.tag));
    case 'journal':
      return isWithinDays(page.journalDay, rule);
    case 'property':
      return nodes.some((node) => hasPropertyValue(node, rule));
    case 'regex':
      return rule.re.test(page.title) || nodes.some((node) => matchesTagOrPropertyName(node, rule.re));
  }
}

function hasTag(node: GNode, tagName: string): boolean {
  return node.tags.some((tag) => tag.title.toLowerCase() === tagName);
}

function isWithinDays(day: number | null, range: { from: number | null; to: number | null }): boolean {
  if (day === null) return false;

  return (range.from === null || day >= range.from) && (range.to === null || day <= range.to);
}

function hasPropertyValue(node: GNode, rule: { name: string; value: string | null }): boolean {
  const values = node.props.get(rule.name);
  if (!values) return false;

  return rule.value === null || values.some((value) => value.trim().toLowerCase() === rule.value);
}

/** Every page has Logseq's own #Page tag, so a regex must skip that built-in tag. */
function matchesTagOrPropertyName(node: GNode, pattern: RegExp): boolean {
  return (
    node.tags.some((tag) => !tag.ident?.startsWith('logseq.class/') && pattern.test(tag.title)) ||
    [...node.props.keys()].some((propertyName) => pattern.test(propertyName))
  );
}
