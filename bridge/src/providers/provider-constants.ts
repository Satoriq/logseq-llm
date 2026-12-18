/** Maximum output of one CLI model listing or one API catalog page (100 MB). */
export const MAX_CATALOG_BYTES = 100_000_000;

/** Text before and after a tool call stays apart in the reply. */
export const PARAGRAPH_BREAK = '\n\n';

/** How long a stopped CLI gets after SIGTERM before SIGKILL. */
export const KILL_GRACE_MS = 3_000;
/** The end of a failed CLI's stderr says why; this many of its last lines are shown. */
export const STDERR_TAIL_LINES = 3;

/** What the prompt says about web search where only the user can turn it on. */
export const WEB_SEARCH_OFF = 'off; the user can turn it on with the globe button';
