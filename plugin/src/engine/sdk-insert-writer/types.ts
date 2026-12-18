/**
 * The three batch-insert calls that land exactly where they say, verified on
 * Logseq DB 2.0.2 (2026-12-07) with a multi-block batch on a page that already
 * had siblings and children: before X, after X (after its subtree), and first
 * child of X (or the top of page X). `{ sibling: false, before: true }` put the
 * batch under X's previous sibling, and a page target with it inserted nothing,
 * so it is not accepted.
 */
export type SdkInsertOptions = { sibling: true; before: true } | { sibling: true } | { sibling: false };

/** Where one approved batch goes: an anchor block or page and one verified call. */
export type SdkInsertPlacement = { anchor: string; options: SdkInsertOptions };

/** The one SDK call this boundary needs; it has no Logseq global. */
export type SdkInsertBatchEditor = {
  insertBatchBlock(
    anchor: string,
    batch: readonly SdkBatchBlock[],
    options: SdkInsertOptions,
  ): Promise<readonly SdkInsertedBlock[] | null>;
};

/** The portable, DB-safe subset of Logseq's batch block input. */
export type SdkBatchBlock = {
  content: string;
  children?: readonly SdkBatchBlock[];
};

/** Every created batch-block identity returned by the DB host. */
export type SdkInsertedBlock = { uuid?: unknown };

export type PluginEngineSdkAppendPlan = {
  /** The block or page the user picked; the placement anchor is derived from it. */
  targetUuid: string;
  markdown: string;
  blocks: number;
  batch: readonly SdkBatchBlock[];
};

export type PluginEngineSdkInsertWriterOptions = {
  editor: SdkInsertBatchEditor;
  /** Recheck the active graph and imported policy immediately before mutation. */
  ensureGraph: () => Promise<void>;
};
