import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ImageAttachment } from '../../chats/chat-store/index.ts';
import { removeImageFiles, writeImageFiles } from './image-files.ts';

export type CodexTurnFiles = { systemPromptFile: string; imagePaths: string[] };

/** Owner-only files for one turn: the prompt must not show up in `ps`, and Codex takes images as paths. */
export async function writeTurnFiles(
  { runDir, turnId }: { runDir: string; turnId: string },
  { systemPrompt, images }: { systemPrompt: string; images: readonly ImageAttachment[] },
): Promise<CodexTurnFiles> {
  const systemPromptFile = join(runDir, `system-${turnId}.md`);
  const imagePaths = await writeImageFiles(runDir, turnId, images);

  try {
    await writeFile(systemPromptFile, systemPrompt, { mode: 0o600 });
    return { systemPromptFile, imagePaths };
  } catch (error) {
    await removeTurnFiles({ systemPromptFile, imagePaths });
    throw error;
  }
}

export async function removeTurnFiles({ systemPromptFile, imagePaths }: CodexTurnFiles): Promise<void> {
  await unlink(systemPromptFile).catch(() => undefined);
  await removeImageFiles(imagePaths);
}
