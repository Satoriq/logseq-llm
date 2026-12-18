import { createButton } from '../../shared/dom/buttons.ts';
import { createElement, setChildren } from '../../shared/dom/element.ts';
import { ModalDialog } from '../../shared/modal-dialog/index.ts';
import { hasAcceptedCurrentTerms, readTermsRecord, saveTermsAcceptance } from './terms-record.ts';
import { TERMS_DISCLAIMER_URL, TERMS_NOTICE_DIALOG, TERMS_VERSION } from './terms-notice-constants.ts';
import type { TermsAcceptance, TermsNoticeOptions } from './types.ts';

export type { TermsNoticeOptions, TermsStorage } from './types.ts';

const { class: CLASS, text: TEXT } = TERMS_NOTICE_DIALOG;

async function acceptanceNow(options: TermsNoticeOptions): Promise<TermsAcceptance> {
  return {
    termsVersion: TERMS_VERSION,
    noticeText: TEXT.notice,
    disclaimerUrl: TERMS_DISCLAIMER_URL,
    acceptedAt: new Date().toISOString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(await options.environment()),
  };
}

/**
 * Shows the terms once per terms version, before the panel is used. Resolves true when they are accepted
 * (now or before) and false when the dialog is closed without accepting. Only a saved acceptance counts:
 * if saving fails, the dialog stays open and says so.
 */
export function ensureTermsAccepted(options: TermsNoticeOptions, onSaveFailed: () => void): Promise<boolean> {
  return readTermsRecord(options.storage).then((record) => {
    if (hasAcceptedCurrentTerms(record)) return true;

    return new Promise<boolean>((resolve) => {
      let accepted = false;
      const modal = new ModalDialog({
        document: options.doc,
        host: options.host,
        label: TEXT.label,
        title: TEXT.title,
        closeTitle: TEXT.close,
        instanceKey: TERMS_NOTICE_DIALOG.instanceKey,
        onClose: () => resolve(accepted),
      });

      const accept = async (): Promise<void> => {
        try {
          await saveTermsAcceptance(options.storage, await acceptanceNow(options));
          accepted = true;
          modal.close();
        } catch {
          onSaveFailed();
        }
      };

      setChildren(modal.body, [createElement(options.doc, 'div', { className: CLASS.text, text: TEXT.notice })]);
      setChildren(modal.actions, [
        createButton(options.doc, {
          className: CLASS.secondaryButton,
          label: TEXT.disclaimer,
          title: TEXT.disclaimerHint,
          signal: modal.lifecycleSignal,
          onClick: () => options.openLink(TERMS_DISCLAIMER_URL),
        }),
        createButton(options.doc, {
          className: CLASS.primaryButton,
          label: TEXT.accept,
          title: TEXT.acceptHint,
          signal: modal.lifecycleSignal,
          onClick: () => void accept(),
        }),
      ]);
      modal.open();
    });
  });
}
