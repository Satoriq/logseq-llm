import { createReadStream } from 'node:fs';
import { readdir, readFile, realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createZstdDecompress } from 'node:zlib';
import { isRecord } from '../../../../core/src/shared/guards.ts';
import { readRecord, readText } from '../../../../core/src/shared/field-readers.ts';
import { log } from '../../observability/bridge-logger/index.ts';
import { isSessionId } from '../provider-utils.ts';

const SESSION_FOLDERS = ['sessions', 'archived_sessions'];
const PLAIN_EXTENSION = '.jsonl';
/** Codex compresses sessions that weren't used for a while. */
const COMPRESSED_EXTENSION = '.jsonl.zst';
const SESSION_META_TYPE = 'session_meta';
const COMPACTED_TYPE = 'compacted';
const COMPACTED_MARKER = `"type":"${COMPACTED_TYPE}"`;
/** The first line holds Codex's own instructions too, about 23,000 bytes in 0.177. */
const MAX_FIRST_LINE_BYTES = 1_000_000;

/** One file in Codex's session folders, as its first line describes it. */
export type CodexSessionFile = {
  path: string;
  /** What `codex delete` takes. */
  id: string;
  /** The chat's session: itself, or for the automatic reviewer's copy the one it reviewed. */
  rootId: string;
};

async function listSessionPaths(): Promise<string[]> {
  const codexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex');
  const paths: string[] = [];

  for (const folder of SESSION_FOLDERS) {
    const entries = await readdir(join(codexHome, folder), { recursive: true, withFileTypes: true }).catch(
      (fileSystemError: NodeJS.ErrnoException) => {
        if (fileSystemError.code === 'ENOENT') return [];

        throw fileSystemError;
      },
    );
    const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
    paths.push(...files.filter((path) => path.endsWith(PLAIN_EXTENSION) || path.endsWith(COMPRESSED_EXTENSION)));
  }

  return paths;
}

async function readFirstLine(path: string): Promise<string> {
  const file = createReadStream(path);
  const isCompressed = path.endsWith(COMPRESSED_EXTENSION);
  // `compose` passes a read error on, so the loop below throws instead of waiting.
  const content: AsyncIterable<unknown> = isCompressed ? file.compose(createZstdDecompress()) : file;
  const chunks: Buffer[] = [];
  let byteCount = 0;

  for await (const chunk of content) {
    const bytes = chunk as Buffer;
    chunks.push(bytes);
    byteCount += bytes.length;
    if (bytes.includes('\n') || byteCount > MAX_FIRST_LINE_BYTES) break;
  }

  return Buffer.concat(chunks).toString('utf8').split('\n', 1)[0] ?? '';
}

/** Reads who a session belongs to. Null for a file that isn't a readable session. */
async function readSessionMeta(path: string): Promise<(CodexSessionFile & { cwd: string }) | null> {
  try {
    const line: unknown = JSON.parse(await readFirstLine(path));
    if (!isRecord(line) || line.type !== SESSION_META_TYPE) return null;

    const meta = readRecord(line.payload);
    const id = readText(meta.id);
    const cwd = readText(meta.cwd);
    if (!isSessionId(id) || cwd === undefined) return null;

    return { path, id, rootId: readText(meta.session_id) ?? readText(meta.parent_thread_id) ?? id, cwd };
  } catch {
    // Never the content: it can be one of the user's own Codex sessions.
    log.debug('codex: unreadable session file');
    return null;
  }
}

/**
 * The sessions of this bridge. Codex keeps them among the user's own, so the folder they ran in
 * tells them apart: only the bridge runs Codex in its private `codex-cwd`.
 */
export async function listBridgeSessions(cwd: string): Promise<CodexSessionFile[]> {
  const bridgeFolders = new Set([cwd, await realpath(cwd).catch(() => cwd)]);
  const sessions: CodexSessionFile[] = [];

  for (const path of await listSessionPaths()) {
    const session = await readSessionMeta(path);
    if (session && bridgeFolders.has(session.cwd)) sessions.push(session);
  }

  return sessions;
}

export async function removeSessionFile({ path }: CodexSessionFile): Promise<void> {
  await rm(path, { force: true });
}

function isCompactionSince(line: string, startedAt: number): boolean {
  if (!line.includes(COMPACTED_MARKER)) return false;

  const entry = readRecord(JSON.parse(line));
  return entry.type === COMPACTED_TYPE && Date.parse(readText(entry.timestamp) ?? '') >= startedAt;
}

/**
 * Whether Codex summarized this session since `startedAt`, so pages sent earlier may be gone.
 * `codex exec --json` doesn't report it, only the session file does. True when that can't be read.
 */
export async function wasCompactedSince(sessionId: string, startedAt: number): Promise<boolean> {
  try {
    const path = (await listSessionPaths()).find((candidate) => candidate.endsWith(`${sessionId}${PLAIN_EXTENSION}`));
    if (path === undefined) return true;

    return (await readFile(path, 'utf8')).split('\n').some((line) => isCompactionSince(line, startedAt));
  } catch {
    log.debug('codex: could not check a session for compaction');
    return true;
  }
}
