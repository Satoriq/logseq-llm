import tokens from './tokens.css';
import panel from './panel.css';
import header from './header.css';
import sidebar from './sidebar.css';
import transcript from './transcript.css';
import markdown from './markdown.css';
import activity from './activity.css';
import approvals from './approvals.css';
import inbox from './inbox.css';
import composer from './composer.css';
import menus from './menus.css';
import contextPicker from './context-picker.css';
import modelControls from './model-controls.css';
import chatOptions from './chat-options.css';
import instructions from './instructions.css';
import tabs from './tabs.css';
import privacySettings from './privacy-settings.css';
import workspace from './workspace.css';
import messages from './messages.css';
import runCard from './run-card.css';
import changeCard from './change-card.css';
import reviewTray from './review-tray.css';
import suggestions from './suggestions.css';
import prompt from './prompt.css';
import engineDialog from './engine-dialog.css';
import bridgeService from './bridge-service.css';
import cancellation from './cancellation.css';
import palette from './palette.css';
import chrome from './chrome.css';
import conversation from './conversation.css';
import workDetails from './work-details.css';
import review from './review.css';
import promptSurface from './prompt-surface.css';
import attachments from './attachments.css';
import timing from './timing.css';
import contentReview from './content-review.css';
import activityReceipt from './activity-receipt.css';
import modelSettings from './model-settings.css';
import turnInspector from './turn-inspector.css';
import contextPopover from './context-popover.css';
import modelDescription from './model-description.css';
import webSearch from './web-search.css';
import apiKeys from './api-keys.css';
import dictation from './dictation.css';

// Webpack supplies raw text. Later component refinements override the base rules.
export default [
  tokens,
  panel,
  header,
  sidebar,
  transcript,
  markdown,
  activity,
  approvals,
  inbox,
  composer,
  menus,
  contextPicker,
  modelControls,
  chatOptions,
  instructions,
  tabs,
  privacySettings,
  workspace,
  messages,
  runCard,
  changeCard,
  reviewTray,
  suggestions,
  prompt,
  engineDialog,
  bridgeService,
  cancellation,
  palette,
  chrome,
  conversation,
  workDetails,
  review,
  promptSurface,
  attachments,
  timing,
  contentReview,
  activityReceipt,
  modelSettings,
  turnInspector,
  contextPopover,
  modelDescription,
  webSearch,
  apiKeys,
  dictation,
].join('\n');
