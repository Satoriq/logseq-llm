import { PANEL_VERSION } from '../../metadata/panel-version.ts';
import { ensureTermsAccepted } from './index.ts';
import { TERMS_NOTICE_DIALOG } from './terms-notice-constants.ts';
import type { TermsNoticeOptions } from './types.ts';

const UNKNOWN_VERSION = 'unknown';

async function logseqEnvironment(): ReturnType<TermsNoticeOptions['environment']> {
  const baseInfo = logseq.baseInfo as { version?: unknown } | undefined;
  const logseqVersion: unknown = await logseq.App.getInfo('version').catch(() => null);
  return {
    pluginVersion: typeof baseInfo?.version === 'string' ? baseInfo.version : UNKNOWN_VERSION,
    panelVersion: PANEL_VERSION,
    logseqVersion: typeof logseqVersion === 'string' ? logseqVersion : null,
    platform: navigator.platform,
  };
}

/**
 * The terms gate for the panel, backed by the plugin's FileStorage. Once accepted it answers at once for
 * the rest of the session.
 */
export function logseqTermsGate(doc: Document): (host: HTMLElement) => Promise<boolean> {
  let accepted = false;

  return async (host) => {
    if (accepted) return true;

    const options: TermsNoticeOptions = {
      doc,
      host,
      storage: logseq.FileStorage,
      openLink: (url) => void logseq.App.openExternalLink(url),
      environment: logseqEnvironment,
    };
    accepted = await ensureTermsAccepted(options, () => {
      void logseq.UI.showMsg(TERMS_NOTICE_DIALOG.text.saveFailed, 'error');
    });
    return accepted;
  };
}
