import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { openWithSetupLink } from '../../src/app/bridge-service/linux-setup-link.ts';

/**
 * CI only: it really installs the Bridge for this Linux user. It registers the setup link as the panel does and
 * opens it with the program in the first argument, then waits for the result file.
 */

const POLL_MS = 500;
const MAX_POLLS = 120;
const [opener = 'xdg-open'] = process.argv.slice(2);
const resultFile = fileURLToPath(new URL('../../bridge/setup-result.txt', import.meta.url));
const script = fileURLToPath(new URL('../../scripts/logseq-ai-setup.sh', import.meta.url));

writeFileSync(resultFile, 'pending');
await openWithSetupLink(script, {
  api: {
    openPath: async () => undefined,
    writeFileBytes: (path, bytes) => writeFileSync(path, bytes),
    doAction: async ([, file]) => stat(file ?? ''),
  },
  home: homedir(),
  openLink: (url) =>
    void execFile(opener, opener === 'gio' ? ['open', url] : [url], (error) => error && console.error(error)),
  wait,
});

let result = '';
for (let poll = 0; poll < MAX_POLLS && result !== 'ok' && result !== 'failed'; poll += 1) {
  await wait(POLL_MS);
  result = readFileSync(resultFile, 'utf8').trim();
}

console.log(`${opener}: ${result}`);
process.exit(result === 'ok' ? 0 : 1);
