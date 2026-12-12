import type { ActivityDetail } from '../../contracts/plugin-contracts';

export type StoredPrefs = {
  /** Global visibility level for safe agent activity. */
  activityDetail?: ActivityDetail;
  appearanceFont?: string;
  appearanceSize?: number;
  appearanceLightBackground?: string;
  appearanceLightText?: string;
  appearanceDarkBackground?: string;
  appearanceDarkText?: string;
  /** The settings page's Default effort, a DEFAULT_EFFORT_CHOICES label. */
  defaultEffort?: string;
  prefDefaultProvider?: string;
  prefDefaultModel?: string;
  prefChatId?: string;
  prefIncludePage?: boolean;
  /** ContextPreferences as JSON. */
  prefContext?: string;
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
  keyNewChat?: string;
};

export type PrefStore = { get: () => import('../../contracts/plugin-contracts').Prefs; set: (preferences: Partial<import('../../contracts/plugin-contracts').Prefs>) => void };
