import type { PluginEngineNativeReadOnlyRuntimeOptions } from '../engine/native-read-only-runtime/index.ts';
import { logseqEditor } from './logseq-editor-port.ts';

type WriteEditors = Omit<NonNullable<PluginEngineNativeReadOnlyRuntimeOptions['appendWrite']>, 'approvals'>;

/** Logseq's own write calls, as the reviewed write tools use them after a card was accepted. */
export const logseqWriteEditors: WriteEditors = {
  editor: {
    async insertBatchBlock(parent, batch, options) {
      const inserted = await logseq.Editor.insertBatchBlock(
        parent,
        batch as unknown as Parameters<typeof logseq.Editor.insertBatchBlock>[1],
        options,
      );
      return inserted?.map((block) => ({ uuid: block.uuid })) ?? null;
    },
  },
  updateEditor: {
    async updateBlock(uuid, content) {
      await logseq.Editor.updateBlock(uuid, content);
    },
  },
  pageEditor: {
    async createPage(title) {
      await logseq.Editor.createPage(title, {}, { redirect: false });
    },
    async deletePage(title) {
      await logseq.Editor.deletePage(title);
    },
    renamePage: logseqEditor.renamePage,
  },
  blockEditor: {
    async removeBlock(uuid) {
      await logseq.Editor.removeBlock(uuid);
    },
    async moveBlock(sourceUuid, targetUuid, options) {
      await logseq.Editor.moveBlock(sourceUuid, targetUuid, options);
    },
  },
  metadataEditor: {
    async upsertBlockProperty(uuid, property, value) {
      await logseq.Editor.upsertBlockProperty(uuid, property, value, { reset: true });
    },
    async removeBlockProperty(uuid, property) {
      await logseq.Editor.removeBlockProperty(uuid, property);
    },
    async addBlockTag(uuid, tagUuid) {
      await logseq.Editor.addBlockTag(uuid, tagUuid);
    },
    async removeBlockTag(uuid, tagUuid) {
      await logseq.Editor.removeBlockTag(uuid, tagUuid);
    },
    // class: true makes a real user tag (user.class/…); createTag would make a plugin-owned one.
    async createTag(title) {
      const page = await logseq.Editor.createPage(title, {}, { redirect: false, class: true } as never);
      if (!page?.uuid) throw new Error(`Logseq did not create #${title}.`);

      return page.uuid;
    },
  },
};
