import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ImageAttachment } from '../../chats/chat-store/index.ts';

const IMAGE_EXTENSIONS: Record<ImageAttachment['mediaType'], string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

/** Codex accepts image paths, never image bytes. Keep those bridge-owned files short-lived. */
export async function writeImageFiles(
  runDir: string,
  turnId: string,
  imageAttachments: readonly ImageAttachment[],
): Promise<string[]> {
  const imagePaths = imageAttachments.map((image, index) =>
    join(runDir, `image-${turnId}-${index}.${IMAGE_EXTENSIONS[image.mediaType]}`),
  );

  try {
    await Promise.all(
      imagePaths.map((imagePath, index) =>
        writeFile(imagePath, Buffer.from(imageAttachments[index]?.data ?? '', 'base64'), { mode: 0o600 }),
      ),
    );
    return imagePaths;
  } catch (fileSystemError) {
    await Promise.all(imagePaths.map((imagePath) => unlink(imagePath).catch(() => undefined)));
    throw fileSystemError;
  }
}

export function removeImageFiles(imagePaths: readonly string[]): Promise<void> {
  return Promise.all(imagePaths.map((imagePath) => unlink(imagePath).catch(() => undefined))).then(() => undefined);
}
