import '@logseq/libs';
import { main } from './app/plugin-entry';
import { log } from './shared/logger.ts';

logseq.ready(main).catch((error: unknown) => log.error('failed to start', error));
