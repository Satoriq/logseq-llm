import type { ChatOptions, Prefs } from './types';

/**
 * What the panel remembers, in the plugin's settings.
 *
 * logseq.updateSettings only posts a message, so logseq.settings is behind for a moment. What you
 * just chose has to count at once, or a toggle shows the old state.
 */

/** What a new chat starts on, until you pick another in Settings. */
export const DEFAULT_MODEL = { provider: 'claude', model: 'opus' };

export type StoredPrefs = {
  prefDefaultProvider?: string;
  prefDefaultModel?: string;
  prefChatId?: string;
  prefIncludePage?: boolean;
  /** From before chats had their own options. */
  prefWeb?: boolean;
  /** ChatOptions as JSON. */
  prefOptions?: string;
  prefLayout?: string;
  prefInboxClosed?: boolean;
  /** As written on the plugin's settings page. */
  keyPrevTab?: string;
  keyNextTab?: string;
  keyCloseTab?: string;
};

function parseObject(text: string): object | null {
  try {
    const v = JSON.parse(text) as unknown;
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

export function prefStore(read: () => StoredPrefs, write: (patch: StoredPrefs) => void): { get: () => Prefs; set: (p: Partial<Prefs>) => void } {
  const chosen: StoredPrefs = {};
  return {
    get: () => {
      const s = { ...read(), ...chosen };
      return {
        provider: s.prefDefaultProvider ?? DEFAULT_MODEL.provider,
        model: s.prefDefaultModel ?? DEFAULT_MODEL.model,
        ...(s.prefChatId ? { chatId: s.prefChatId } : {}),
        includePage: s.prefIncludePage !== false,
        options: ((s.prefOptions ? parseObject(s.prefOptions) : null) as ChatOptions | null) ?? (s.prefWeb === true ? { web: true } : {}),
        ...(s.prefLayout ? { layout: s.prefLayout } : {}),
        inboxClosed: s.prefInboxClosed === true,
        keys: { ...(s.keyPrevTab ? { prevTab: s.keyPrevTab } : {}), ...(s.keyNextTab ? { nextTab: s.keyNextTab } : {}), ...(s.keyCloseTab ? { closeTab: s.keyCloseTab } : {}) },
      };
    },
    set: (p) => {
      const patch: StoredPrefs = {};
      if (p.provider !== undefined) patch.prefDefaultProvider = p.provider;
      if (p.model !== undefined) patch.prefDefaultModel = p.model;
      if (p.chatId !== undefined) patch.prefChatId = p.chatId;
      if (p.includePage !== undefined) patch.prefIncludePage = p.includePage;
      if (p.options !== undefined) patch.prefOptions = JSON.stringify(p.options);
      if (p.layout !== undefined) patch.prefLayout = p.layout;
      if (p.inboxClosed !== undefined) patch.prefInboxClosed = p.inboxClosed;
      Object.assign(chosen, patch);
      write(patch);
    },
  };
}
