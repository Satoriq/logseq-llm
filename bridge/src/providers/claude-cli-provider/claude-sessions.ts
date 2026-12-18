import { readdir, realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ChatMeta, StoredMessage } from '../../chats/chat-store/index.ts';
import { firstUnseenIndex, formatPriorConversation, isSessionId } from '../provider-utils.ts';

const NON_ALPHANUMERIC_CHARACTER = /[^a-zA-Z0-9]/g;
const SESSION_FILE_EXTENSION = /\.jsonl$/;

/**
 * What claude's session hasn't seen, from a transcript already filtered for cloud: all of it for
 * a new session, or whatever came after claude's last reply when resuming.
 */
export function formatHandoff(conversationMessages: StoredMessage[], resumeSession: boolean): string {
  const startingIndex = resumeSession ? firstUnseenIndex(conversationMessages, 'claude') : 0;
  return formatPriorConversation(conversationMessages, startingIndex);
}

/**
 * Claude Code keeps its own copy of every session, one file each, by the folder it ran in. Only
 * the bridge runs in that folder. Anything no chat points at goes: a deleted chat's sessions, and
 * older ones it left behind, which no chat can resume.
 */
export async function removeUnusedSessions(cwd: string, retainedChatMetadata: readonly ChatMeta[]): Promise<void> {
  const activeSessionIds = new Set(
    retainedChatMetadata.flatMap((chatMetadata) => [
      chatMetadata.claudeSessionId,
      ...(chatMetadata.claudeSessions ?? []),
    ]),
  );
  const claudeConfigDirectory = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
  const sessionDirectory = join(
    claudeConfigDirectory,
    'projects',
    (await realpath(cwd)).replace(NON_ALPHANUMERIC_CHARACTER, '-'),
  );
  const sessionFileNames = await readdir(sessionDirectory).catch((fileSystemError: NodeJS.ErrnoException) => {
    if (fileSystemError.code === 'ENOENT') return [];

    throw fileSystemError;
  });

  for (const sessionFileName of sessionFileNames) {
    const sessionId = sessionFileName.replace(SESSION_FILE_EXTENSION, '');

    if (isSessionId(sessionId) && !activeSessionIds.has(sessionId)) {
      await rm(join(sessionDirectory, sessionFileName), { recursive: true, force: true });
    }
  }
}
