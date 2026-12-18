/** Text for Linux `.desktop` files. */

const BACKSLASH = /\\/g;
const PERCENT = /%/g;
const SHELL_SPECIAL = /["`$\\]/g;

/** One argument of `Exec`, quoted twice: for the command line, then as a value of the file itself. */
export function desktopQuote(value: string): string {
  const argument = `"${value.replace(SHELL_SPECIAL, '\\$&')}"`;
  return argument.replace(BACKSLASH, '\\\\').replace(PERCENT, '%%');
}
