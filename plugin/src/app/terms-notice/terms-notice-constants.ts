/**
 * The first-run terms notice. Change TERMS_VERSION whenever the notice or the README disclaimer changes in
 * substance: everyone is then asked again, and the new acceptance is added to the record.
 */
export const TERMS_VERSION = '2026-12-18';

export const TERMS_DISCLAIMER_URL = 'https://github.com/Satoriq/logseq-llm#disclaimer';

/** In the plugin's FileStorage folder (`~/.logseq/storages/<plugin id>/`). */
export const TERMS_RECORD_FILE = 'terms-acceptance.json';

/** The record file's own format, apart from the terms version. */
export const TERMS_RECORD_FORMAT = 1;

export const TERMS_NOTICE_DIALOG = {
  instanceKey: 'terms-notice',
  class: {
    text: 'lsai-mic-help-text',
    primaryButton: 'lsai-primary',
    secondaryButton: 'lsai-btn2',
  },
  text: {
    label: 'Logseq AI terms',
    title: 'Before you use Logseq AI',
    close: 'Decline and close the panel',
    notice:
      'Logseq AI is provided "as is", without warranty. Privacy safeguards are best effort and can still fail; private notes may reach a model or be changed despite them. The authors are not liable for any damage or leaked information. See the disclaimer.',
    accept: 'I accept',
    acceptHint: 'Accept the disclaimer and the MIT license, and open the panel',
    disclaimer: 'Read the disclaimer',
    disclaimerHint: TERMS_DISCLAIMER_URL,
    saveFailed: 'Could not save your acceptance of the terms. Check plugin storage and disk space.',
  },
} as const;
