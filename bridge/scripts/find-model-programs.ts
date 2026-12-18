/** Read-only inventory. Never starts an AI program or reads its login. */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  dataPaths,
  defaultDataDir,
  defaultConfig,
  mergeConfig,
} from '../src/configuration/bridge-configuration/index.ts';
import { Settings } from '../src/configuration/bridge-settings/index.ts';
import { claudePrograms, chooseClaude } from '../src/providers/claude-cli-provider/claude-source.ts';
import { locateCodex, chooseCodex } from '../src/providers/codex-locator/index.ts';
import { isSafeProgram, isExtraSource } from '../src/providers/installed-programs.ts';
import { findProgram } from '../src/runtime/program-lookup.ts';
const paths = dataPaths(defaultDataDir());
const raw = await readFile(paths.config, 'utf8').catch((error) => {
  if (error.code === 'ENOENT') return '{}';
  throw error;
});
const config = mergeConfig(defaultConfig(), JSON.parse(raw));
const settings = new Settings({
  file: paths.settings,
  graph: config.graph,
  fallback: () => ({ writes: false, edits: false, deletes: false }),
});
const place = { home: homedir(), platform: process.platform, pathVariable: process.env.PATH, arch: process.arch };
const claude = await claudePrograms(findProgram('claude', config.claudeBin, place));
const codex = chooseCodex(
  await locateCodex({ ...place, configuredBin: config.codexBin }),
  await settings.codexSource(),
  [],
);
const picked = chooseClaude(claude, await settings.claudeSource());
const rows = [];
for (const provider of ['Claude', 'Codex']) {
  const programs = provider === 'Claude' ? claude : codex;
  const selected = provider === 'Claude' ? picked : codex.source;
  const codexLabel = codex.cli?.path.includes('ChatGPT.app/') ? 'ChatGPT app' : 'Standalone CLI';
  const entries =
    provider === 'Claude'
      ? [
          ['desktop', 'Claude Desktop', claude.desktop],
          ['cli', 'Standalone CLI', claude.cli],
        ]
      : [
          ['extension', codex.extension?.label ?? 'Editor extension', codex.extension?.path],
          ['cli', codexLabel, codex.cli?.path],
        ];
  for (const [id, source, path] of entries) {
    if (path && (await isSafeProgram(path))) rows.push({ provider, source, selected: selected === id, path });
  }
  for (const key of Object.keys(programs).filter(isExtraSource)) {
    const found = programs[key];
    if (found) rows.push({ provider, source: found.label, selected: selected === key, path: found.path });
  }
}
console.log(JSON.stringify(rows, null, 2));
