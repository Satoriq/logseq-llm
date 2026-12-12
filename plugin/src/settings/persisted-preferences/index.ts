import type { Appearance, ChatOptions, ContextPreferences } from '../../contracts/plugin-contracts';
import { cleanAppearance } from '../appearance-settings/index.ts';
import { parseJsonObject } from '../../shared/json-utils.ts';
import { effortForSetting } from '../plugin-settings-schema/index.ts';
import type { PrefStore, StoredPrefs } from './types';

export type { StoredPrefs } from './types';

/**
 * What the panel remembers, in the plugin's settings.
 *
 * logseq.updateSettings only posts a message, so logseq.settings is behind for a moment. What you
 * just chose has to count at once, or a toggle shows the old state.
 */

/** What a new chat starts on, until you pick another in Settings. */
export const DEFAULT_MODEL = { provider: 'claude', model: 'opus' };

/** Metadata is inexpensive and useful; page text remains an explicit choice. */
export const DEFAULT_CONTEXT: ContextPreferences = {
  leftMetadata: true,
  leftText: false,
  rightMetadata: true,
  rightText: false,
  rightCollapsed: false,
};

function contextPreferences(raw: object | null, legacyIncludePage: boolean | undefined): ContextPreferences {
  const values = (raw ?? {}) as Record<string, unknown>;
  const legacy = legacyIncludePage === false ? false : DEFAULT_CONTEXT.leftMetadata;
  return {
    leftMetadata: typeof values.leftMetadata === 'boolean' ? values.leftMetadata : legacy,
    leftText: typeof values.leftText === 'boolean' ? values.leftText : DEFAULT_CONTEXT.leftText,
    rightMetadata: typeof values.rightMetadata === 'boolean' ? values.rightMetadata : DEFAULT_CONTEXT.rightMetadata,
    rightText: typeof values.rightText === 'boolean' ? values.rightText : DEFAULT_CONTEXT.rightText,
    rightCollapsed: typeof values.rightCollapsed === 'boolean' ? values.rightCollapsed : DEFAULT_CONTEXT.rightCollapsed,
  };
}

export function prefStore(read: () => StoredPrefs, write: (patch: StoredPrefs) => void): PrefStore {
  const inMemoryPreferences: StoredPrefs = {};
  return {
    get: () => {
      const storedPreferences = { ...read(), ...inMemoryPreferences };
      return {
        provider: storedPreferences.prefDefaultProvider ?? DEFAULT_MODEL.provider,
        model: storedPreferences.prefDefaultModel ?? DEFAULT_MODEL.model,
        effort: effortForSetting(storedPreferences.defaultEffort),
        activityDetail: storedPreferences.activityDetail === 'detailed' ? 'detailed' : 'summary',
        appearance: cleanAppearance({ fontFamily: storedPreferences.appearanceFont, fontSize: storedPreferences.appearanceSize, lightBackground: storedPreferences.appearanceLightBackground, lightText: storedPreferences.appearanceLightText, darkBackground: storedPreferences.appearanceDarkBackground, darkText: storedPreferences.appearanceDarkText }),
        ...(storedPreferences.prefChatId ? { chatId: storedPreferences.prefChatId } : {}),
        includePage: storedPreferences.prefIncludePage !== false,
        context: contextPreferences(storedPreferences.prefContext ? parseJsonObject(storedPreferences.prefContext) : null, storedPreferences.prefIncludePage),
        options: ((storedPreferences.prefOptions ? parseJsonObject(storedPreferences.prefOptions) : null) as ChatOptions | null) ?? (storedPreferences.prefWeb === true ? { web: true } : {}),
        ...(storedPreferences.prefLayout ? { layout: storedPreferences.prefLayout } : {}),
        inboxClosed: storedPreferences.prefInboxClosed === true,
        keys: { ...(storedPreferences.keyNewChat ? { newChat: storedPreferences.keyNewChat } : {}), ...(storedPreferences.keyPrevTab ? { prevTab: storedPreferences.keyPrevTab } : {}), ...(storedPreferences.keyNextTab ? { nextTab: storedPreferences.keyNextTab } : {}), ...(storedPreferences.keyCloseTab ? { closeTab: storedPreferences.keyCloseTab } : {}) },
      };
    },
    set: (preferences) => {
      const patch: StoredPrefs = {};
      if (preferences.activityDetail !== undefined) patch.activityDetail = preferences.activityDetail;
      if (preferences.appearance !== undefined) {
        const appearance: Appearance = cleanAppearance(preferences.appearance);
        patch.appearanceFont = appearance.fontFamily;
        patch.appearanceSize = appearance.fontSize;
        patch.appearanceLightBackground = appearance.lightBackground;
        patch.appearanceLightText = appearance.lightText;
        patch.appearanceDarkBackground = appearance.darkBackground;
        patch.appearanceDarkText = appearance.darkText;
      }
      if (preferences.provider !== undefined) patch.prefDefaultProvider = preferences.provider;
      if (preferences.model !== undefined) patch.prefDefaultModel = preferences.model;
      // Empty clears the legacy one-chat preference, so a deleted id is not retained in the
      // plugin settings even on installations from before tab layouts.
      if (preferences.chatId !== undefined) patch.prefChatId = preferences.chatId ?? '';
      if (preferences.includePage !== undefined) patch.prefIncludePage = preferences.includePage;
      if (preferences.context !== undefined) patch.prefContext = JSON.stringify(contextPreferences(preferences.context, undefined));
      if (preferences.options !== undefined) patch.prefOptions = JSON.stringify(preferences.options);
      if (preferences.layout !== undefined) patch.prefLayout = preferences.layout;
      if (preferences.inboxClosed !== undefined) patch.prefInboxClosed = preferences.inboxClosed;
      Object.assign(inMemoryPreferences, patch);
      write(patch);
    },
  };
}
