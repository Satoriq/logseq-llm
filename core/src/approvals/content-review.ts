import { compileBannedTerms, joinTextUnits, matchedTerms, removedUnit, sourceNumber, splitTextUnits, unitKey } from '../policy/banned-words.ts';
import type { BannedTerm } from '../policy/banned-words.ts';
import type { ApprovalRequestPort, ApprovalResolvedPort } from '../contracts/approval.ts';
import type { AuditEntry } from '../contracts/audit.ts';
import type { DigestPort } from '../contracts/runtime.ts';

/** Thrown where text was about to go into a prompt and the user pressed Abort instead. */
export class ReviewAbortedError extends Error {
  constructor() {
    super('You stopped this question at a banned-words card. Nothing more was sent to the model.');
  }
}

/** Where model-bound text came from, for a card and for what Abort may stop. */
export type ReviewPlace = {
  chatId: string;
  turnId: string;
  /** Shown on the card, e.g. "the result of search_blocks" or "retrieved notes". */
  what: string;
  /** A connected app: Abort cannot stop its question, so its result is withheld instead. */
  client?: string;
  /** For `[n]` RAG sources: the block UUIDs each source number stands for. */
  sourceUuids?: readonly (readonly string[])[];
};

/** One reviewable piece, from text splitting or RAG selector candidates. */
export type ReviewPiece = {
  key: string;
  text: string;
  uuids: readonly string[];
};

export type ReviewedText = {
  text: string;
  /** The user stopped the question; nothing from this text may be sent. */
  aborted: boolean;
  denied: number;
  accepted: number;
};

export type ReviewedPieces = {
  /** Indexes of pieces that must not be sent. */
  denied: Set<number>;
  aborted: boolean;
};

export type RememberedChoice = { decision: 'accept' | 'deny'; terms: ReadonlySet<string> };

export type ContentReviewOptions = {
  /** The global banned-words list, read fresh for every review. */
  words: () => Promise<readonly string[]>;
  /** Shows a card and waits; absent means the matching text is denied. */
  request?: ApprovalRequestPort;
  resolved?: ApprovalResolvedPort;
  /** Stops a running question in a panel chat. */
  cancel?: (chatId: string) => void;
  notice?: (chatId: string, turnId: string, message: string) => void;
  audit?: (entry: AuditEntry) => Promise<void>;
  /** Browser Web Crypto by default; injected only for a runtime adapter or test. */
  digest?: DigestPort;
};

const MAX_CARD_ITEMS = 100;
const MAX_ITEM_CHARS = 600;
const MAX_REMEMBERED_PER_CHAT = 5_000;
const MAX_REMEMBERED_CHATS = 200;
const textEncoder = new TextEncoder();

const browserDigest: DigestPort = {
  async sha256(value: string): Promise<string> {
    if (!globalThis.crypto?.subtle) throw new Error('Web Crypto SHA-256 is unavailable for content review');
    const bytes = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', textEncoder.encode(value)));
    return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  },
};

async function hashKey(text: string, digest: DigestPort): Promise<string> {
  const value = await digest.sha256(text);
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error('content-review digest returned an invalid SHA-256 value');
  return `t:${value.toLowerCase().slice(0, 32)}`;
}

function clip(text: string): string {
  return text.length <= MAX_ITEM_CHARS ? text : `${text.slice(0, MAX_ITEM_CHARS)}…`;
}

function covers(choice: RememberedChoice | undefined, matches: readonly string[]): boolean {
  return choice !== undefined && matches.every((term) => choice.terms.has(term));
}

/**
 * Reviews every note-bearing text unit before it can reach a model. The state
 * is in-memory only (hashes and UUIDs, never note text) and all runtime effects
 * are injected, so this stays browser-safe and inactive until constructed.
 */
export class ContentReview {
  #options: ContentReviewOptions;
  #digest: DigestPort;
  /** chatId → piece key or `u:<uuid>` → the user's answer. */
  #remembered = new Map<string, Map<string, RememberedChoice>>();

  constructor(options: ContentReviewOptions) {
    this.#options = options;
    this.#digest = options.digest ?? browserDigest;
  }

  async #terms(): Promise<BannedTerm[]> {
    return compileBannedTerms(await this.#options.words());
  }

  #memory(chatId: string): Map<string, RememberedChoice> {
    let memory = this.#remembered.get(chatId);
    if (!memory) {
      if (this.#remembered.size >= MAX_REMEMBERED_CHATS) this.#remembered.delete(this.#remembered.keys().next().value as string);
      memory = new Map();
      this.#remembered.set(chatId, memory);
    }
    return memory;
  }

  #remember(chatId: string, piece: ReviewPiece, decision: 'accept' | 'deny', matches: readonly string[]): void {
    const memory = this.#memory(chatId);
    const keys = [piece.key, ...piece.uuids.map((uuid) => `u:${uuid.toLowerCase()}`)];
    for (const key of keys) {
      const earlier = memory.get(key);
      // A deny for one fragment of a block stays a deny for the whole block.
      if (earlier?.decision === 'deny' && decision === 'accept') continue;
      memory.delete(key);
      memory.set(key, { decision, terms: new Set([...(earlier?.decision === decision ? earlier.terms : []), ...matches]) });
    }
    while (memory.size > MAX_REMEMBERED_PER_CHAT) memory.delete(memory.keys().next().value as string);
  }

  /** What the user already said about this piece in this chat, if it covers every match. */
  #earlierChoice(chatId: string, piece: ReviewPiece, matches: readonly string[]): 'accept' | 'deny' | null {
    const memory = this.#remembered.get(chatId);
    if (!memory) return null;
    const uuidChoices = piece.uuids.map((uuid) => memory.get(`u:${uuid.toLowerCase()}`));
    if (memory.get(piece.key)?.decision === 'deny' || uuidChoices.some((choice) => choice?.decision === 'deny')) return 'deny';
    if (covers(memory.get(piece.key), matches)) return 'accept';
    if (uuidChoices.length > 0 && uuidChoices.every((choice) => covers(choice, matches))) return 'accept';
    return null;
  }

  async #decide(pieces: readonly ReviewPiece[], place: ReviewPlace): Promise<ReviewedPieces & { accepted: number }> {
    const terms = await this.#terms();
    const denied = new Set<number>();
    if (terms.length === 0) return { denied, aborted: false, accepted: 0 };
    const toAsk: { index: number; matches: string[] }[] = [];
    let accepted = 0;
    pieces.forEach((piece, index) => {
      const matches = matchedTerms(piece.text, terms);
      if (matches.length === 0) return;
      const earlier = this.#earlierChoice(place.chatId, piece, matches);
      if (earlier === 'deny') denied.add(index);
      else if (earlier === 'accept') accepted += 1;
      else toAsk.push({ index, matches });
    });
    if (toAsk.length === 0) return { denied, aborted: false, accepted };

    const shown = toAsk.slice(0, MAX_CARD_ITEMS);
    // Past the card limit nothing is sent: a block nobody has seen is never accepted.
    for (const { index } of toAsk.slice(MAX_CARD_ITEMS)) denied.add(index);
    const request = this.#options.request;
    if (!request) {
      for (const { index } of shown) denied.add(index);
      return { denied, aborted: false, accepted };
    }
    const items = shown.map(({ index, matches }) => ({ id: String(index), text: clip(pieces[index]?.text ?? ''), matches }));
    const warnings = [
      'Deny keeps a block from the model; Accept sends it. Abort stops this question and sends nothing more.',
      ...(toAsk.length > shown.length ? [`${toAsk.length - shown.length} more matching block(s) are not shown and will not be sent.`] : []),
    ];
    const { view, decision } = await request(place.chatId, place.turnId, {
      tool: 'banned_words',
      title: `Review ${shown.length === 1 ? '1 block' : `${shown.length} blocks`} with banned words`,
      target: place.what,
      body: { kind: 'banned', items },
      warnings,
      alwaysAsk: true,
    });

    if (decision.decision === 'reject' && decision.reason === 'aborted') {
      for (const { index } of toAsk) denied.add(index);
      this.#options.resolved?.(view, 'aborted', 'question stopped; nothing more was sent');
      await this.#options.audit?.({ kind: 'consent', chatId: place.client ? `client:${place.client}` : place.chatId, turnId: place.turnId, tool: 'banned_words', outcome: 'aborted' });
      if (!place.client) this.#options.cancel?.(place.chatId);
      this.#options.notice?.(place.chatId, place.turnId, place.client ? 'You stopped this request at a banned-words card, so the app got nothing from it.' : 'You stopped this question at a banned-words card. Nothing more was sent to the model.');
      return { denied, aborted: true, accepted };
    }

    const acceptedIds = new Set(decision.decision === 'apply' ? (decision.accepted ?? []) : []);
    // Only a real answer is remembered; a timeout, missing panel or Stop asks again next time.
    const answered = decision.reason === 'user';
    let newlyAccepted = 0;
    for (const { index, matches } of shown) {
      const piece = pieces[index] as ReviewPiece;
      const isAccepted = acceptedIds.has(String(index));
      if (isAccepted) newlyAccepted += 1;
      else denied.add(index);
      if (answered) this.#remember(place.chatId, piece, isAccepted ? 'accept' : 'deny', matches);
    }
    const deniedCount = shown.length - newlyAccepted;
    const detail = `${newlyAccepted} accepted, ${deniedCount} denied`;
    this.#options.resolved?.(view, newlyAccepted > 0 ? 'applied' : 'rejected', decision.reason === 'user' ? detail : `${decision.reason ?? 'no answer'}: nothing sent`);
    await this.#options.audit?.({ kind: 'consent', chatId: place.client ? `client:${place.client}` : place.chatId, turnId: place.turnId, tool: 'banned_words', outcome: detail });
    return { denied, aborted: false, accepted: accepted + newlyAccepted };
  }

  /** Reviews rendered text unit by unit; denied blocks are replaced by a short marker. */
  async reviewText(text: string, place: ReviewPlace): Promise<ReviewedText> {
    if (text === '') return { text, aborted: false, denied: 0, accepted: 0 };
    const terms = await this.#terms();
    if (terms.length === 0 || matchedTerms(text, terms).length === 0) return { text, aborted: false, denied: 0, accepted: 0 };
    const units = splitTextUnits(text);
    const pieces = await Promise.all(
      units.map(async (unit) => {
        const number = sourceNumber(unit);
        const uuids = number !== null ? (place.sourceUuids?.[number - 1] ?? []) : [];
        return { key: await hashKey(unitKey(unit), this.#digest), text: unit.lines.join('\n'), uuids };
      }),
    );
    const { denied, aborted, accepted } = await this.#decide(pieces, place);
    if (aborted) return { text: '', aborted: true, denied: denied.size, accepted };
    const kept = units.map((unit, index) => (denied.has(index) ? removedUnit(unit) : unit));
    return { text: joinTextUnits(kept), aborted: false, denied: denied.size, accepted };
  }

}
