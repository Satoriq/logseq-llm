import '@logseq/libs';
import { main } from './app/plugin-entry';

logseq.ready(main).catch((err: unknown) => console.error('[logseq-ai] failed to start', err));
