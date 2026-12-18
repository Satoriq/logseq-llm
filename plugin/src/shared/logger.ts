/**
 * The plugin's one logger: every line starts with "[Logseq AI]", plus a scope such as "[native]" for one
 * subsystem, so DevTools can filter on either. Details go as a separate argument, never into the message.
 */

const LOG_PREFIX = '[Logseq AI]';

export type Logger = {
  info: (message: string, details?: unknown) => void;
  warn: (message: string, details?: unknown) => void;
  error: (message: string, details?: unknown) => void;
};

export function createLogger(scope?: string): Logger {
  const prefix = scope ? `${LOG_PREFIX}[${scope}]` : LOG_PREFIX;

  const write =
    (method: 'info' | 'warn' | 'error') =>
    (message: string, details?: unknown): void => {
      if (details === undefined) console[method](prefix, message);
      else console[method](prefix, message, details);
    };

  return { info: write('info'), warn: write('warn'), error: write('error') };
}

/** For code that belongs to no subsystem. */
export const log = createLogger();
