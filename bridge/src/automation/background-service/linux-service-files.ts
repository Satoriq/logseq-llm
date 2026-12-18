import { dirname, join } from 'node:path';
import { desktopQuote } from '../../../../core/src/shared/desktop-entry.ts';
import type { ServiceProgram } from './types.ts';

/** The two ways a Linux desktop starts a user's own programs: systemd where it works, else XDG autostart. */

export const SYSTEMD_UNIT = 'logseq-ai-bridge.service';
const AUTOSTART_FILE = 'logseq-ai-bridge.desktop';

const BACKSLASH = /\\/g;
const PERCENT = /%/g;
const DOLLAR = /\$/g;
const DOUBLE_QUOTE = /"/g;

export function linuxServicePaths(configFolder: string): { unit: string; autostart: string } {
  return {
    unit: join(configFolder, 'systemd', 'user', SYSTEMD_UNIT),
    autostart: join(configFolder, 'autostart', AUTOSTART_FILE),
  };
}

/** A path or assignment as systemd reads it in double quotes; `%` starts one of its specifiers. */
function systemdQuote(value: string): string {
  return `"${value.replace(BACKSLASH, '\\\\').replace(DOUBLE_QUOTE, '\\"').replace(PERCENT, '%%')}"`;
}

/** Only command lines expand `$NAME`, not `Environment=`. */
function systemdArgument(value: string): string {
  return systemdQuote(value).replace(DOLLAR, '$$$$');
}

export function systemdUnit({ node, script, environment, logFile }: ServiceProgram & { logFile: string }): string {
  const log = `append:${logFile.replace(PERCENT, '%%')}`;
  return [
    '[Unit]',
    'Description=Logseq AI Bridge',
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${dirname(dirname(script)).replace(PERCENT, '%%')}`,
    ...Object.entries(environment).map(([name, value]) => `Environment=${systemdQuote(`${name}=${value}`)}`),
    `ExecStart=${[node, script].map(systemdArgument).join(' ')} start --replace`,
    // After a crash only: a clean exit means it was told to stop, or another Bridge already runs.
    'Restart=on-failure',
    'RestartSec=10',
    `StandardOutput=${log}`,
    `StandardError=${log}`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

export function autostartEntry({ node, script, environment }: ServiceProgram): string {
  const assignments = Object.entries(environment).map(([name, value]) => `${name}=${value}`);
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Logseq AI Bridge',
    'Comment=Connects the Logseq AI panel to Claude, Codex and Ollama',
    `Exec=env ${[...assignments, node, script].map(desktopQuote).join(' ')} agent start`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}
