export type Secrets = {
  /** Is there a key? Doesn't read it. */
  has: (name: string) => Promise<boolean>;
  get: (name: string) => Promise<string | null>;
  /** Saves or replaces a key. False when it couldn't. Absent where keys are read-only (tests). */
  set?: (name: string, value: string) => Promise<boolean>;
  /** Deletes a key. False when there was none or it couldn't. */
  remove?: (name: string) => Promise<boolean>;
  /** The key is in a plain file. Absent where that never happens. */
  isUnencrypted?: (name: string) => Promise<boolean>;
};

export type SecurityResult = { ok: boolean; out: string };
