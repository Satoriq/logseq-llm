import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '../../configuration/bridge-configuration/index.ts';
import type { Scope, Tokens } from './types.ts';

const BEARER_AUTHORIZATION = /^Bearer ([A-Za-z0-9_-]{20,200})$/;

export type { Scope, Tokens } from './types.ts';

const TOKEN_BYTES = 32;
const MIN_TOKEN_CHARS = 32;

/**
 * Token scopes.
 * - plugin: the Logseq panel (everything except the MCP endpoint)
 * Per-process MCP tokens for `claude` are created in memory in step 1c.
 */
const SCOPES: readonly Scope[] = ['plugin'];

export function newToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** Constant-time comparison (hashing first makes the lengths equal). */
export function tokenEquals(firstToken: string, secondToken: string): boolean {
  return timingSafeEqual(digest(firstToken), digest(secondToken));
}

/** Returns the bearer token from an Authorization header, or null. */
export function bearerFrom(header: string | undefined): string | null {
  if (!header) return null;

  const bearerMatch = BEARER_AUTHORIZATION.exec(header.trim());
  return bearerMatch ? (bearerMatch[1] ?? null) : null;
}

/** Finds which scope a presented token belongs to. Checks every scope to keep timing uniform. */
export function scopeForToken(token: string | null, tokens: Tokens): Scope | null {
  if (!token) return null;

  let found: Scope | null = null;

  for (const scope of SCOPES) {
    if (tokenEquals(token, tokens[scope]) && found === null) found = scope;
  }

  return found;
}

function isTokens(value: unknown): value is Tokens {
  if (value === null || typeof value !== 'object') return false;

  const tokenRecord = value as Record<string, unknown>;
  return SCOPES.every(
    (scope) => typeof tokenRecord[scope] === 'string' && (tokenRecord[scope] as string).length >= MIN_TOKEN_CHARS,
  );
}

/**
 * Loads the bridge tokens from secrets/tokens.json (mode 0600), creating them on first run.
 * The plugin's copy lives in Logseq's plugin settings, which are plain files too, so the
 * Keychain would add little here; API keys (step 4) do go in the Keychain.
 */
export async function loadOrCreateTokens(file: string): Promise<Tokens> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (isTokens(parsed)) return { plugin: parsed.plugin };

    throw new Error(`token file is malformed: ${file} (delete it or run rotate-token)`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  return rotateTokens(file);
}

export async function rotateTokens(file: string): Promise<Tokens> {
  const tokens: Tokens = { plugin: newToken() };
  await writeFileAtomic(file, `${JSON.stringify(tokens, null, 2)}\n`);
  return tokens;
}
