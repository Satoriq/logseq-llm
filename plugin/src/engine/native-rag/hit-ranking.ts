/** Exact-word lookup terms, and the fusion of exact and vector hits. */

const QUOTED_PHRASE = /"([^"\n]{3,80})"/gu;

const SEARCH_WORD = /[\p{L}\p{N}][\p{L}\p{N}_-]{3,}/gu;

const EXACT_TERMS = 2;

const FUSED_CANDIDATES = 12;

/** The best vector hits that enter fusion; exact matches may add related blocks below them. */
const VECTOR_CANDIDATES = 24;

/** Reciprocal-rank fusion constant (the usual 60). */
const RRF_K = 60;

const EXACT_STOPWORDS = new Set([
  'about',
  'after',
  'again',
  'also',
  'because',
  'before',
  'between',
  'block',
  'blocks',
  'could',
  'does',
  'from',
  'have',
  'into',
  'just',
  'logseq',
  'more',
  'note',
  'notes',
  'page',
  'pages',
  'please',
  'should',
  'some',
  'tell',
  'than',
  'that',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'what',
  'when',
  'where',
  'which',
  'while',
  'with',
  'would',
  'your',
  'about',
  'find',
  'show',
  'search',
  'list',
  'summarize',
]);

/** Distinctive words (and quoted phrases) worth an exact DB lookup, longest first. */
export function exactTerms(query: string): string[] {
  const quoted = [...query.matchAll(QUOTED_PHRASE)].map((match) => (match[1] ?? '').trim().toLowerCase());
  const words = (query.toLowerCase().match(SEARCH_WORD) ?? []).filter((word) => !EXACT_STOPWORDS.has(word));
  return [...new Set([...quoted, ...words.sort((first, second) => second.length - first.length)])].slice(
    0,
    EXACT_TERMS,
  );
}

/** One candidate block: its fused score and the fragment to show. */
export type FusedHit = { uuid: string; score: number; ordinal: number };

type ScoredHit = { uuid: string; ordinal: number; score: number };

/** Reciprocal-rank fusion: a block found by both searches ranks above one found by either alone. */
function fuseHits(vectorHits: readonly ScoredHit[], exactHits: readonly ScoredHit[]): FusedHit[] {
  const fused = new Map<string, FusedHit>();
  vectorHits.forEach(({ uuid, ordinal }, rank) => fused.set(uuid, { uuid, score: 1 / (RRF_K + rank + 1), ordinal }));
  exactHits.forEach(({ uuid, ordinal }, rank) => {
    const score = (fused.get(uuid)?.score ?? 0) + 1 / (RRF_K + rank + 1);
    fused.set(uuid, { uuid, score, ordinal });
  });
  return [...fused.values()].sort((first, second) => second.score - first.score).slice(0, FUSED_CANDIDATES);
}

/**
 * The blocks related to a question: vector hits (highest score first) at or
 * above `minScore`, fused with the exact-word matches whose own vector score
 * also reaches it. A shared word alone ("Kyiv" in an unrelated note) is not
 * enough; it only lifts a block that is related by meaning.
 */
export function relatedHits(
  vectorHits: readonly ScoredHit[],
  exactUuids: readonly string[],
  minScore: number,
): FusedHit[] {
  const related = new Map(vectorHits.filter((hit) => hit.score >= minScore).map((hit) => [hit.uuid, hit]));
  const exactHits = exactUuids.flatMap((uuid) => {
    const hit = related.get(uuid);
    return hit ? [hit] : [];
  });
  return fuseHits([...related.values()].slice(0, VECTOR_CANDIDATES), exactHits);
}
