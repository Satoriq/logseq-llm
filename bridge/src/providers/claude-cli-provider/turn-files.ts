import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MCP_SERVER_NAME } from '../../mcp/mcp-endpoint/index.ts';

export type TurnFiles = { mcpConfigPath: string; systemPromptFile: string };

export function turnFilesFor(runDir: string, turnId: string): TurnFiles {
  return {
    mcpConfigPath: join(runDir, `mcp-${turnId}.json`),
    systemPromptFile: join(runDir, `system-${turnId}.md`),
  };
}

/** Owner-only files for one turn: the token and the prompt must not show up in `ps`. */
export async function writeTurnFiles(
  files: TurnFiles,
  { systemPrompt, bridgeUrl, token }: { systemPrompt: string; bridgeUrl: string; token: string },
): Promise<void> {
  const mcpConfig = {
    mcpServers: {
      [MCP_SERVER_NAME]: {
        type: 'http',
        url: `${bridgeUrl}/mcp`,
        headers: { Authorization: `Bearer ${token}` },
      },
    },
  };
  await writeFile(files.systemPromptFile, systemPrompt, { mode: 0o600 });
  await writeFile(files.mcpConfigPath, JSON.stringify(mcpConfig), { mode: 0o600 });
}

export async function removeTurnFiles({ mcpConfigPath, systemPromptFile }: TurnFiles): Promise<void> {
  await unlink(mcpConfigPath).catch(() => undefined);
  await unlink(systemPromptFile).catch(() => undefined);
}
