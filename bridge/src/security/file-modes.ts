export const OWNER_ONLY_DIRECTORY_MODE = 0o700;

/** Windows has no such bits: Node makes them up there, and a user's own folders are protected by default. */
export const HAS_FILE_MODES = process.platform !== 'win32';

const PERMISSION_BITS = 0o777;
const GROUP_AND_OTHER_BITS = 0o077;
const GROUP_AND_OTHER_WRITE_BITS = 0o022;
const OTHER_WRITE_BITS = 0o002;
const EXECUTE_BITS = 0o111;
const OCTAL_RADIX = 8;

export function isOwnerOnly(mode: number): boolean {
  return (mode & GROUP_AND_OTHER_BITS) === 0;
}

export function isWritableByOthers(mode: number): boolean {
  return (mode & GROUP_AND_OTHER_WRITE_BITS) !== 0;
}

export function isWritableByEveryone(mode: number): boolean {
  return (mode & OTHER_WRITE_BITS) !== 0;
}

export function isExecutable(mode: number): boolean {
  return (mode & EXECUTE_BITS) !== 0;
}

/** As `chmod` writes it: "600". */
export function formatFileMode(mode: number): string {
  return (mode & PERMISSION_BITS).toString(OCTAL_RADIX);
}
