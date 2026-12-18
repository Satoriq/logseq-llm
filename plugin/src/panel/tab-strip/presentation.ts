import type { Tab } from '../../workspace/tab-layout/index.ts';
import { TAB_STRIP_TEXT } from './tab-strip-constants.ts';

export type TabPresentation = {
  title: string;
  accessibleTitle: string;
  isActive: boolean;
  isFocused: boolean;
  isBusy: boolean;
  needsAttention: boolean;
};

export type TabPresentationInput = {
  tab: Tab;
  activeTabId: string;
  focusedTabId: string | null;
  title: string;
  isBusy: boolean;
  needsAttention: boolean;
};

/** Separates tab state from DOM construction so selection semantics stay unit-testable. */
export function describeTab(input: TabPresentationInput): TabPresentation {
  return {
    title: input.title,
    accessibleTitle: input.needsAttention ? TAB_STRIP_TEXT.waitingForApproval(input.title) : input.title,
    isActive: input.tab.id === input.activeTabId,
    isFocused: input.tab.id === input.focusedTabId,
    isBusy: input.isBusy,
    needsAttention: input.needsAttention,
  };
}
