import { join } from 'node:path';
import type { ServiceProgram } from './types.ts';

/**
 * Windows starts every file in a user's own Startup folder at sign-in. Unlike a Scheduled Task this needs no
 * administrator, has no time limit and does not stop on battery power.
 */

const STARTUP_FOLDER = ['Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'] as const;
const STARTUP_FILE = 'logseq-ai-bridge.cmd';
const PERCENT = /%/g;
const UTF8_CODE_PAGE = 65_001;

export function windowsServicePath(appData: string): string {
  return join(appData, ...STARTUP_FOLDER, STARTUP_FILE);
}

/** `%USERPROFILE%` in place of the home folder, so a user name in any alphabet never has to be spelled out. */
function batchText(value: string, home: string): string {
  if (value.includes('"')) throw new Error(`not usable in a startup file: ${value}`);

  const isInHome = value.toLowerCase().startsWith(`${home.toLowerCase()}\\`);
  return isInHome ? `%USERPROFILE%${value.slice(home.length).replace(PERCENT, '%%')}` : value.replace(PERCENT, '%%');
}

export function startupScript({ node, script, environment }: ServiceProgram, home: string): string {
  return [
    '@echo off',
    'rem Starts the Logseq AI Bridge at sign-in. The plugin settings (Uninstall) or deleting this file end that.',
    `chcp ${UTF8_CODE_PAGE} >nul`,
    ...Object.entries(environment).map(([name, value]) => `set "${name}=${batchText(value, home)}"`),
    `"${batchText(node, home)}" "${batchText(script, home)}" agent start`,
    '',
  ].join('\r\n');
}
