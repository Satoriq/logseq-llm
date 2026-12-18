import { parentPort, workerData } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import type { PdfJob } from './pdf-tools.ts';
import type { ToolImage } from '../tools/tool-contracts/index.ts';

const MAX_TEXT = 16_000;
const UINT32_BYTES = 4;
const RGBA_BYTES = 4;
const PNG_RGBA_HEADER = '0806000000';
const SPACE = /\s+/gu;
type Library = { loadDocument(bytes: Uint8Array): Promise<Document>; destroy(): void };
type PdfModule = Record<'PDFiumLibrary', { init(): Promise<Library> }>;
const MAX_EDGE = 1600;
const MAX_HITS = 20;
const CONTEXT = 110;
const SEARCH_PAGES = 200;
type Bitmap = { width: number; height: number; data: Uint8Array };
type Page = {
  getText(): string;
  close(): void;
  getOriginalSize(): { originalWidth: number; originalHeight: number };
  render(options: { scale: number; render: 'bitmap' }): Promise<Bitmap>;
};
type Document = { getPageCount(): number; getPage(index: number): Page; destroy(): void };

function uint32(value: number): Buffer {
  const bytes = Buffer.alloc(UINT32_BYTES);
  bytes.writeUInt32BE(value);
  return bytes;
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([uint32(data.length), body, uint32(crc32(body))]);
}

/** PDFium supplies RGBA. Encode unfiltered PNG rows without native dependencies. */
function png({ width, height, data }: Bitmap): ToolImage {
  const stride = width * RGBA_BYTES;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) rows.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const header = Buffer.concat([uint32(width), uint32(height), Buffer.from(PNG_RGBA_HEADER, 'hex')]);
  const bytes = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return { mimeType: 'image/png', data: bytes.toString('base64') };
}

function search(pdf: Document, job: PdfJob): string {
  const hits: string[] = [];
  const needle = job.query.toLowerCase().replace(SPACE, ' ').trim();
  let number = job.page;

  while (number <= pdf.getPageCount() && number < job.page + SEARCH_PAGES && hits.length < MAX_HITS) {
    const page = pdf.getPage(number - 1);

    try {
      const text = page.getText().replace(SPACE, ' ');
      const index = text.toLowerCase().indexOf(needle);

      if (index >= 0) {
        hits.push(`Page ${number}: ${text.slice(Math.max(0, index - CONTEXT), index + needle.length + CONTEXT)}`);
      }
    } finally {
      page.close();
    }

    number++;
  }

  if (!hits.length) hits.push('No text matches in the searched pages.');
  if (number <= pdf.getPageCount()) hits.push(`Continue at page ${number}.`);

  return hits.join('\n');
}

async function read(pdf: Document, job: PdfJob) {
  const count = pdf.getPageCount();
  if (job.page > count) return `Page out of range. This PDF has ${count} pages.`;
  if (job.name === 'pdf_info') return { text: `Pages: ${count}` };
  if (job.name === 'pdf_search') return { text: search(pdf, job) };

  const page = pdf.getPage(job.page - 1);
  const label = `Page ${job.page} of ${count}`;

  try {
    if (job.name === 'pdf_image') {
      const { originalWidth, originalHeight } = page.getOriginalSize();
      const scale = MAX_EDGE / Math.max(originalWidth, originalHeight);
      if (!Number.isFinite(scale) || scale <= 0) return 'Invalid page dimensions.';

      return { text: label, images: [png(await page.render({ scale, render: 'bitmap' }))] };
    }

    const text = page.getText();
    const end = job.offset + MAX_TEXT;
    const continuation = end < text.length ? `\nContinue at offset ${end}.` : '';
    return { text: `${label}\n${text.slice(job.offset, end) || 'No text here. Try pdf_image.'}${continuation}` };
  } finally {
    page.close();
  }
}

async function run(job: PdfJob) {
  const bundled = new URL('./vendor/index.esm.js', import.meta.url);
  const source = new URL('../../../plugin/node_modules/@hyzyla/pdfium/dist/index.esm.js', import.meta.url);
  const { PDFiumLibrary } = (await import((existsSync(bundled) ? bundled : source).href)) as PdfModule;
  const library = await PDFiumLibrary.init();

  try {
    const pdf: Document = await library.loadDocument(Buffer.from(job.data, 'base64'));

    try {
      const result = await read(pdf, job);
      return typeof result === 'string' ? result : { ...result, sentUuids: [], hiddenCount: 0 };
    } finally {
      pdf.destroy();
    }
  } finally {
    library.destroy();
  }
}

void run(workerData as PdfJob).then(
  (result) => parentPort?.postMessage(result),
  () => parentPort?.postMessage('Cannot open or render this PDF. Check that it is valid and unlocked.'),
);
