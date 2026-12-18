import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Older bridge builds wrote chat ids to bridge.log. Keep the same inode (launchd may have it
 * open) and remove only complete lines that identify the deleted chat.
 */
export async function forgetChatLogLines(logDirectory: string | undefined, chatId: string): Promise<void> {
  if (!logDirectory) return;

  const logFile = join(logDirectory, 'bridge.log');
  let logText: string;

  try {
    logText = await readFile(logFile, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;

    throw error;
  }

  if (!logText.includes(chatId)) return;

  const endedWithNewline = logText.endsWith('\n');
  const retainedLines = logText
    .split('\n')
    .filter((line) => !line.includes(chatId))
    .join('\n');
  await writeFile(
    logFile,
    endedWithNewline && retainedLines !== '' && !retainedLines.endsWith('\n') ? `${retainedLines}\n` : retainedLines,
    { mode: 0o600 },
  );
}
