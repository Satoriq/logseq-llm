import { createElement } from '../shared/dom/element.ts';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';

import { MAX_ATTACHMENT_NAME_CHARS } from '../../../core/src/contracts/attachment-limits.ts';
import type { ChatAttachment, ImageAttachment, PdfAttachment } from '../contracts/plugin-contracts.ts';

const MAX_PAGE_EDGE = 1800;
const JPEG_QUALITY = 0.9;

async function pageText(document: PDFDocumentProxy, number: number): Promise<string> {
  const page = await document.getPage(number);

  try {
    const { items } = await page.getTextContent();
    const pieces: string[] = [];

    for (const item of items) {
      if (!('str' in item)) continue;

      pieces.push(item.str);
      if (item.hasEOL) pieces.push('\n');
    }

    return pieces.join('').trim();
  } finally {
    page.cleanup();
  }
}

/** Load PDF.js only for a PDF drop. Both the reader and its worker ship with the panel. */
export async function withPdf<T>(
  data: ArrayBuffer,
  read: (pdf: PDFDocumentProxy) => T | Promise<T>,
  ownerDocument?: Document,
): Promise<T> {
  const pdf = await import(/* webpackChunkName: "pdf-reader" */ 'pdfjs-dist/legacy/build/pdf.mjs');
  pdf.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).href;
  const task = pdf.getDocument({
    // Logseq's host window owns dropped files. Its ArrayBuffer fails PDF.js's
    // instanceof check in the plugin frame, so wrap it in a local typed array.
    data: new Uint8Array(data),
    useWorkerFetch: false,
    useWasm: false,
    // Register embedded fonts in the same document as the canvas, even across Logseq frames.
    ownerDocument,
  });

  try {
    return await read(await task.promise);
  } catch (error) {
    if (error instanceof Error && error.name === 'PasswordException') {
      throw new Error('This PDF requires a password. Attach an unlocked copy.', { cause: error });
    }

    if (error instanceof Error && error.name === 'InvalidPDFException') {
      throw new Error('Could not read this PDF. Check that the file opens correctly.', { cause: error });
    }

    throw error;
  } finally {
    await task.destroy();
  }
}

async function pdfText(document: PDFDocumentProxy): Promise<string> {
  const pages: string[] = [];

  for (let number = 1; number <= document.numPages; number++) {
    const text = await pageText(document, number);
    if (!text) continue;

    const section = `[Page ${number}]\n${text}`;
    pages.push(section);
  }

  return pages.join('\n\n');
}

function named(name: string, suffix: string): string {
  return name.slice(0, MAX_ATTACHMENT_NAME_CHARS - suffix.length) + suffix;
}

async function pageImage(page: PDFPageProxy, name: string, doc: Document): Promise<ImageAttachment> {
  const original = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: MAX_PAGE_EDGE / Math.max(original.width, original.height) });
  const canvas = createElement(doc, 'canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);

  try {
    await page.render({ canvas, viewport }).promise;
    const data = canvas.toDataURL('image/jpeg', JPEG_QUALITY).split(',')[1];
    if (!data) throw new Error('Could not render this PDF page.');

    return { type: 'image', name: named(name, ` - page ${page.pageNumber}.jpg`), mediaType: 'image/jpeg', data };
  } finally {
    canvas.width = canvas.height = 0;
    page.cleanup();
  }
}

type PdfOptions = {
  doc: Document;
  images: boolean;
};

export async function convertPdfs(items: readonly ChatAttachment[], options: PdfOptions): Promise<ChatAttachment[]> {
  const result: ChatAttachment[] = [];

  const add = (item: ChatAttachment): void => {
    result.push(item);
  };

  for (const item of items) {
    if (item.type !== 'pdf') add(item);
    else await convertPdf(item, options, add);
  }

  return result;
}

async function convertPdf(
  { name, data }: PdfAttachment,
  { doc, images }: PdfOptions,
  add: (item: ChatAttachment) => void,
): Promise<void> {
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  await withPdf(
    bytes.buffer,
    async (pdf) => {
      if (images) {
        for (let number = 1; number <= pdf.numPages; number++) {
          add(await pageImage(await pdf.getPage(number), name, doc));
        }
      }

      const text = await pdfText(pdf);
      if (text) add({ type: 'file', name: named(name, '.txt'), text });
      else if (!images) throw new Error('No readable text in this PDF. Run OCR on scanned pages before attaching.');
    },
    doc,
  );
}
