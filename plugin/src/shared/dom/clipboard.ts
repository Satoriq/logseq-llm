/** Writes text to the system clipboard. False when the host has no clipboard or refuses the write. */
export async function copyText(doc: Document, text: string): Promise<boolean> {
  const clipboard = doc.defaultView?.navigator.clipboard;
  if (!clipboard) return false;

  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    // Clipboard access is the host's permission decision; callers offer a manual copy instead.
    return false;
  }
}
