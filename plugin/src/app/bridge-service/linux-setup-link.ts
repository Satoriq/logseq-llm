import { desktopQuote } from '../../../../core/src/shared/desktop-entry.ts';
import { BRIDGE_SERVICE_LIMIT, BRIDGE_SERVICE_TEXT } from './bridge-service-constants.ts';
import { fileExists } from './desktop-api.ts';
import type { DesktopApi } from './desktop-api.ts';

const SCHEME = 'logseq-ai-setup';
const ENTRY_NAME = `${SCHEME}.desktop`;
const APPLICATIONS_FOLDER = '.local/share/applications';
/** GNOME looks for a link's program only in lists such as these two. KDE reads the entry itself. */
const ASSOCIATION_FILES = ['mimeapps.list', 'defaults.list'] as const;

/** `lib.sh` removes a list only when it has exactly this text. */
export const SETUP_LINK_ASSOCIATION = `[Default Applications]\nx-scheme-handler/${SCHEME}=${ENTRY_NAME}\n`;

/** The link itself goes nowhere: which script runs is fixed here, whoever opens the link. */
export function setupLinkEntry(script: string): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Logseq AI setup',
    `Exec=/usr/bin/env bash ${desktopQuote(script)}`,
    'Terminal=false',
    'NoDisplay=true',
    `MimeType=x-scheme-handler/${SCHEME};`,
    '',
  ].join('\n');
}

export type LinuxSetupLinkOptions = {
  api: DesktopApi;
  /** Null where Logseq does not say where it is. */
  home: string | null;
  openLink: (url: string) => void;
  wait: (durationMs: number) => Promise<void>;
};

/**
 * Linux shows a script in a text editor instead of running it, but it starts the program registered for a link.
 * So the panel registers the script for a link of its own and opens that; Logseq asks the user first. The script
 * removes both files when it starts.
 */
export async function openWithSetupLink(script: string, options: LinuxSetupLinkOptions): Promise<void> {
  const { api, home, openLink, wait } = options;
  if (home === null) throw new Error(BRIDGE_SERVICE_TEXT.appNotOpened);

  const write = (name: string, text: string): void =>
    api.writeFileBytes(`${home}/${APPLICATIONS_FOLDER}/${name}`, new TextEncoder().encode(text));
  write(ENTRY_NAME, setupLinkEntry(script));

  // A list that exists holds the user's own choices, so it stays as it is.
  for (const name of ASSOCIATION_FILES) {
    if (await fileExists(api, `${home}/${APPLICATIONS_FOLDER}/${name}`)) continue;

    write(name, SETUP_LINK_ASSOCIATION);
    break;
  }

  await wait(BRIDGE_SERVICE_LIMIT.linkDelayMs);
  openLink(`${SCHEME}://open`);
}
