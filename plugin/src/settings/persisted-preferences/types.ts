import type { ActivityDetail, Prefs } from '../../contracts/plugin-contracts';

import type { ChatApprovalSettings } from '../approval-preferences.ts';

export type StoredPrefs = ChatApprovalSettings & {
  /** Global visibility level for safe agent activity. */
  showTurnInspector?: boolean;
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
  keyMicrophone?: string;
  keyPrevTab?: string;
  keyNextTab?: string;
  keyCloseTab?: string;
  keyNewChat?: string;
};

export type PrefStore = {
  get: () => Prefs;
  set: (preferences: Partial<Prefs>) => void;
};
