import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import type { GNode } from '../graph-entities/index.ts';
import type { ToolImage } from '../../tools/tool-contracts/index.ts';
import { toBytes } from '../../../../core/src/shared/units.ts';
import { MAX_GRAPH_NAME_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { imageTypeFromBytes } from '../../shared/image-signatures.ts';

const MARKDOWN_IMAGE_LINK = /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+[^)]*)?\s*\)/g;
const URL_QUERY_OR_FRAGMENT = /[?#]/;
const GRAPH_ASSET_PATH = /^(?:(?:\.\.\/)+|\.\/)?assets\/(.+)$/i;

const MAX_GRAPH_PATH_CHARS = 4_096;

/** Bounded so one page read cannot turn into an accidental large cloud upload. */
export const MAX_ASSET_IMAGES = 4;
export const MAX_ASSET_IMAGE_BYTES = toBytes({ mebibytes: 4 });
export const MAX_ASSET_IMAGE_TOTAL_BYTES = toBytes({ mebibytes: 8 });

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
    if (graph.trim() === '' || graph.length > MAX_GRAPH_NAME_CHARS) throw new Error('invalid graph name');
    if (!isPossibleGraphPath(graphPath)) throw new Error('invalid graph path');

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

    const images: ToolImage[] = [];
    let remainingBytes = MAX_ASSET_IMAGE_TOTAL_BYTES;

    for (const assetPath of new Set(nodes.flatMap((node) => assetImagePaths(node.title)))) {
      if (images.length >= MAX_ASSET_IMAGES || remainingBytes <= 0) break;

      const image = await readImage(root, assetPath, remainingBytes);
      // The user switched graphs while the file was read: the rest is not from the open graph.
      if (this.#root !== root) break;
      if (!image) continue;

      remainingBytes -= image.bytes;
      images.push({ data: image.data, mimeType: image.mimeType });
    }

    return images;
  }
}

/** Extract only ordinary Markdown image links that point at this graph's assets directory. */
export function assetImagePaths(markdown: string): string[] {
  const paths: string[] = [];

  for (const match of markdown.matchAll(MARKDOWN_IMAGE_LINK)) {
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

  if (
    decodedPath === '' ||
    decodedPath.includes('\0') ||
    decodedPath.includes('\\') ||
    URL_QUERY_OR_FRAGMENT.test(decodedPath)
  ) {
    return null;
  }

  const match = GRAPH_ASSET_PATH.exec(decodedPath);
  if (!match?.[1]) return null;

  const segments = match[1].split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;

  return segments.join('/');
}

async function readImage(
  root: AssetRoot,
  assetPath: string,
  remainingBytes: number,
): Promise<(ToolImage & { bytes: number }) | null> {
  const maximum = Math.min(MAX_ASSET_IMAGE_BYTES, remainingBytes);

  try {
    const file = await canonicalAssetFile(root, assetPath);
    const bytes = file === null ? null : await readBounded(file, maximum);
    const mimeType = bytes && imageTypeFromBytes(bytes);
    return mimeType ? { data: bytes.toString('base64'), mimeType, bytes: bytes.length } : null;
  } catch {
    // A missing or unreadable image is left out of the answer.
    return null;
  }
}

/** The real path of an asset, or null when it does not stay inside this graph's own folder. */
async function canonicalAssetFile(root: AssetRoot, assetPath: string): Promise<string | null> {
  const assetDirectory = join(root.graphPath, 'assets');
  const canonicalDirectory = await realpath(assetDirectory);
  const canonicalFile = await realpath(join(assetDirectory, assetPath));
  // An `assets` symlink could otherwise make a visible note an arbitrary-file reader.
  if (relative(root.graphPath, canonicalDirectory) !== 'assets') return null;

  const fromAssets = relative(canonicalDirectory, canonicalFile);
  const isInside = fromAssets !== '' && !fromAssets.startsWith('..') && !isAbsolute(fromAssets);
  return isInside ? canonicalFile : null;
}

async function readBounded(file: string, maximum: number): Promise<Buffer | null> {
  const info = await stat(file);
  if (!info.isFile() || info.size <= 0 || info.size > maximum) return null;

  const bytes = await readFile(file);
  return bytes.length === 0 || bytes.length > maximum ? null : bytes;
}

function isPossibleGraphPath(graphPath: string): boolean {
  return (
    graphPath.length > 0 &&
    graphPath.length <= MAX_GRAPH_PATH_CHARS &&
    !graphPath.includes('\0') &&
    isAbsolute(graphPath)
  );
}
