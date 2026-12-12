import type { ActivityDetail, ModelChoice } from '../../contracts/plugin-contracts';

export type ModelPick = ModelChoice;

export type GlobalSettings = {
  activityDetail?: ActivityDetail;
  appearanceFont?: string;
  appearanceSize?: string;
  appearanceLightBackground?: string;
  appearanceLightText?: string;
  appearanceDarkBackground?: string;
  appearanceDarkText?: string;
  defaultModel?: string;
  /** A DEFAULT_EFFORT_CHOICES label. */
  defaultEffort?: string;
  /** Who answers @ai. `workerModel` is its name before 0.30.124, read once to carry it over. */
  aiModel?: string;
  workerModel?: string;
  /** Claude and Codex may search the web for @ai answers. `workerWeb` is its earlier name. */
  aiWebSearch?: boolean;
  workerWeb?: boolean;
  /** A MEMORY_WORD_SETTINGS label. */
  memoryWords?: string;
};

export type SettingsChanges = {
  defaultModel?: ModelPick;
};
