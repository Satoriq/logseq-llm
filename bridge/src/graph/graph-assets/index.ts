import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import type { GNode } from '../graph-entities/index.ts';
import type { ToolImage } from '../../tools/tool-contracts/index.ts';

/** Bounded so one page read cannot turn into an accidental large cloud upload. */
export const MAX_ASSET_IMAGES = 4;
export const MAX_ASSET_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_ASSET_IMAGE_TOTAL_BYTES = 8 * 1024 * 1024;

type AssetRoot = { graph: string; graphPath: string };

/**
 * Read image files which a visible Logseq block embeds from its own `assets/` directory.
 *
 * The Logseq plugin reports the active graph's local path. It is deliberately kept only in
 * memory. Every actual file path is canonicalized and checked beneath `<graph>/assets`, so a
 * note can never use this path to read an arbitrary local file or ask us to fetch a URL.
 */
export class GraphAssets {
  #root: AssetRoot | null = null;

  async setGraph(graph: string, graphPath: string): Promise<void> {
    if (graph.trim() === '' || graph.length > 300) throw new Error('invalid graph name');
    if (graphPath.length === 0 || graphPath.length > 4096 || graphPath.includes('\0') || !isAbsolute(graphPath)) throw new Error('invalid graph path');
    const canonicalPath = await realpath(graphPath);
    if (!(await stat(canonicalPath)).isDirectory()) throw new Error('graph path is not a directory');
    this.#root = { graph, graphPath: canonicalPath };
  }

  clear(): void {
    this.#root = null;
  }

  /** Returns nothing until the Logseq plugin has reported the currently open graph. */
  async imagesFor(graph: string | null, nodes: readonly GNode[]): Promise<ToolImage[]> {
    const root = this.#root;
    if (!root || graph === null || root.graph !== graph) return [];

    const paths = new Set<string>();
    for (const node of nodes) for (const imagePath of assetImagePaths(node.title)) paths.add(imagePath);

    const images: ToolImage[] = [];
    let totalBytes = 0;
    for (const assetPath of paths) {
      if (images.length >= MAX_ASSET_IMAGES || totalBytes >= MAX_ASSET_IMAGE_TOTAL_BYTES || this.#root !== root) break;
      const image = await readImage(root, assetPath, MAX_ASSET_IMAGE_TOTAL_BYTES - totalBytes);
      if (!image || this.#root !== root) continue;
      totalBytes += image.bytes;
      images.push({ data: image.data, mimeType: image.mimeType });
    }
    return images;
  }
}

/** Extract only ordinary Markdown image links that point at this graph's assets directory. */
export function assetImagePaths(markdown: string): string[] {
  const paths: string[] = [];
  const imageLink = /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+[^)]*)?\s*\)/g;
  for (const match of markdown.matchAll(imageLink)) {
    const rawPath = match[1] ?? match[2];
    const safePath = safeAssetPath(rawPath ?? '');
    if (safePath !== null) paths.push(safePath);
  }
  return paths;
}

/** Turns `../assets/picture.png` or `assets/picture.png` into a safe assets-relative path. */
export function safeAssetPath(rawPath: string): string | null {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawPath.trim());
  } catch {
    return null;
  }
  if (decodedPath === '' || decodedPath.includes('\0') || decodedPath.includes('\\') || /[?#]/.test(decodedPath)) return null;
  const match = /^(?:(?:\.\.\/)+|\.\/)?assets\/(.+)$/i.exec(decodedPath);
  if (!match?.[1]) return null;
  const segments = match[1].split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  return segments.join('/');
}

async function readImage(root: AssetRoot, assetPath: string, remainingBytes: number): Promise<(ToolImage & { bytes: number }) | null> {
  const assetDirectory = join(root.graphPath, 'assets');
  let canonicalDirectory: string;
  let canonicalFile: string;
  try {
    canonicalDirectory = await realpath(assetDirectory);
    canonicalFile = await realpath(join(assetDirectory, assetPath));
  } catch {
    return null;
  }
  // An `assets` symlink could otherwise make a visible note an arbitrary-file reader.
  if (relative(root.graphPath, canonicalDirectory) !== 'assets') return null;
  const fromAssets = relative(canonicalDirectory, canonicalFile);
  if (fromAssets === '' || fromAssets.startsWith('..') || isAbsolute(fromAssets)) return null;

  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(canonicalFile);
  } catch {
    return null;
  }
  const maximum = Math.min(MAX_ASSET_IMAGE_BYTES, remainingBytes);
  if (!info.isFile() || info.size <= 0 || info.size > maximum) return null;

  let bytes: Buffer;
  try {
    bytes = await readFile(canonicalFile);
  } catch {
    return null;
  }
  if (bytes.length === 0 || bytes.length > maximum) return null;
  const mimeType = imageMimeType(bytes);
  return mimeType ? { data: bytes.toString('base64'), mimeType, bytes: bytes.length } : null;
}

function imageMimeType(bytes: Buffer): ToolImage['mimeType'] | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6 && (bytes.subarray(0, 6).toString('ascii') === 'GIF87a' || bytes.subarray(0, 6).toString('ascii') === 'GIF89a')) return 'image/gif';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}
