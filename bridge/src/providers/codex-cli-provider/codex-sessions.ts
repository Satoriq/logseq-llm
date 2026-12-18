import type { ChatMeta, ChatStore, CodexSession } from '../../chats/chat-store/index.ts';
import { deleteCodexSession } from './codex-process.ts';
import { listBridgeSessions, removeSessionFile } from './codex-session-files.ts';

type Usage = Record<string, number>;

/** Which Codex session each chat continues, kept in the chat's own metadata. */
export class CodexSessions {
  readonly #store: ChatStore;

  constructor(store: ChatStore) {
    this.#store = store;
  }

  /**
   * The session to resume, or null to start one. Another model starts a new session: Codex would
   * otherwise compress the old one first, at the cost of an extra request and of detail.
   */
  async current(chatId: string, model: string): Promise<CodexSession | null> {
    const session = (await this.#store.get(chatId))?.codexSession;
    return session?.model === model ? session : null;
  }

  /** On record as soon as Codex names it, so deleting the chat finds it even if the turn fails. */
  async remember(chatId: string, sessionId: string): Promise<void> {
    const knownSessions = (await this.#store.get(chatId))?.codexSessions ?? [];
    if (knownSessions.includes(sessionId)) return;

    await this.#store.update(chatId, { codexSessions: [...knownSessions, sessionId] });
  }

  async keep(chatId: string, session: CodexSession): Promise<void> {
    await this.#store.update(chatId, { codexSession: session });
  }

  /** The next message starts a new session with everything this provider may see. */
  async drop(chatId: string): Promise<void> {
    await this.#store.update(chatId, { codexSession: undefined });
  }
}

/** Codex counts tokens over the whole session; this is the part that came after `earlier`. */
export function usageSince(total: Usage | undefined, earlier: Usage = {}): Usage | undefined {
  if (!total) return undefined;

  return Object.fromEntries(
    Object.entries(total).map(([name, count]) => {
      const added = count - (earlier[name] ?? 0);
      return [name, added < 0 ? count : added];
    }),
  );
}

/**
 * Deletes the bridge's Codex sessions that no chat points at: a deleted chat's, and the copies
 * Codex's automatic reviewer made of them. The user's own Codex sessions are never touched.
 */
export async function removeUnusedCodexSessions(
  { binaryPath, cwd }: { binaryPath: string | null; cwd: string },
  retainedChatMetadata: readonly ChatMeta[],
): Promise<void> {
  const activeSessionIds = new Set(
    retainedChatMetadata.flatMap(({ codexSession, codexSessions }) => [codexSession?.id, ...(codexSessions ?? [])]),
  );

  for (const session of await listBridgeSessions(cwd)) {
    if (activeSessionIds.has(session.rootId)) continue;

    // Codex also drops what its own database holds about the session. The file goes either way,
    // since an older CLI has no `delete` and Codex may be uninstalled by now.
    if (binaryPath !== null) await deleteCodexSession(binaryPath, cwd, session.id);

    await removeSessionFile(session);
  }
}
