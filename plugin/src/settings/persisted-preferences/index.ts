import { chatApprovalDefaults } from '../approval-preferences.ts';
import { omitUndefined } from '../../../../core/src/shared/objects.ts';
import type { Appearance, ChatOptions, ContextPreferences, Prefs } from '../../contracts/plugin-contracts';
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

function storedAppearance(stored: StoredPrefs): Appearance {
  return cleanAppearance({
    fontFamily: stored.appearanceFont,
    fontSize: stored.appearanceSize,
    lightBackground: stored.appearanceLightBackground,
    lightText: stored.appearanceLightText,
    darkBackground: stored.appearanceDarkBackground,
    darkText: stored.appearanceDarkText,
  });
}

function storedChatOptions({ prefOptions, prefWeb }: StoredPrefs): ChatOptions {
  const options = prefOptions ? (parseJsonObject(prefOptions) as ChatOptions | null) : null;
  return options ?? (prefWeb === true ? { web: true } : {});
}

function storedShortcuts(stored: StoredPrefs): Prefs['keys'] {
  return {
    ...(stored.keyNewChat ? { newChat: stored.keyNewChat } : {}),
    ...(stored.keyMicrophone ? { microphone: stored.keyMicrophone } : {}),
    ...(stored.keyPrevTab ? { prevTab: stored.keyPrevTab } : {}),
    ...(stored.keyNextTab ? { nextTab: stored.keyNextTab } : {}),
    ...(stored.keyCloseTab ? { closeTab: stored.keyCloseTab } : {}),
  };
}

function readPreferences(stored: StoredPrefs): Prefs {
  const context = stored.prefContext ? parseJsonObject(stored.prefContext) : null;
  return {
    provider: stored.prefDefaultProvider ?? DEFAULT_MODEL.provider,
    model: stored.prefDefaultModel ?? DEFAULT_MODEL.model,
    effort: effortForSetting(stored.defaultEffort),
    showTurnInspector: stored.showTurnInspector === true,
    activityDetail: stored.activityDetail === 'detailed' ? 'detailed' : 'summary',
    appearance: storedAppearance(stored),
    ...(stored.prefChatId ? { chatId: stored.prefChatId } : {}),
    includePage: stored.prefIncludePage !== false,
    context: contextPreferences(context, stored.prefIncludePage),
    options: storedChatOptions(stored),
    chatApprovalDefaults: chatApprovalDefaults(stored),
    ...(stored.prefLayout ? { layout: stored.prefLayout } : {}),
    inboxClosed: stored.prefInboxClosed === true,
    keys: storedShortcuts(stored),
  };
}

function appearancePatch(preference: Appearance): StoredPrefs {
  const appearance = cleanAppearance(preference);
  return {
    appearanceFont: appearance.fontFamily,
    appearanceSize: appearance.fontSize,
    appearanceLightBackground: appearance.lightBackground,
    appearanceLightText: appearance.lightText,
    appearanceDarkBackground: appearance.darkBackground,
    appearanceDarkText: appearance.darkText,
  };
}

/** Only the preferences that were given, under the names Logseq stores them by. */
function storedPatch(preferences: Partial<Prefs>): StoredPrefs {
  const { activityDetail, appearance, provider, model, includePage, context, options, layout, inboxClosed } =
    preferences;
  return {
    ...(appearance === undefined ? {} : appearancePatch(appearance)),
    // Empty clears the legacy one-chat preference, so a deleted id is not retained in the
    // plugin settings even on installations from before tab layouts.
    ...(preferences.chatId === undefined ? {} : { prefChatId: preferences.chatId ?? '' }),
    ...omitUndefined({
      activityDetail,
      showTurnInspector: preferences.showTurnInspector,
      prefDefaultProvider: provider,
      prefDefaultModel: model,
      prefIncludePage: includePage,
      prefContext: context && JSON.stringify(contextPreferences(context, undefined)),
      prefOptions: options && JSON.stringify(options),
      prefLayout: layout,
      prefInboxClosed: inboxClosed,
    }),
  };
}

export function prefStore(read: () => StoredPrefs, write: (patch: StoredPrefs) => void): PrefStore {
  const inMemoryPreferences: StoredPrefs = {};
  return {
    get: () => readPreferences({ ...read(), ...inMemoryPreferences }),
    set: (preferences) => {
      const patch = storedPatch(preferences);
      Object.assign(inMemoryPreferences, patch);
      write(patch);
    },
  };
}
