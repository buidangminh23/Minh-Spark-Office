import { GlobalWorkerOptions, Util, getDocument, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { pdfDataUrlToBytes } from './pdfBytes';
import type { TextPiece } from './pdfText';
import type { RasterPage } from './pdfOps';

GlobalWorkerOptions.workerSrc = workerUrl;

export type PdfPageSize = { width: number; height: number };

export type OpenedPdf = { doc: PDFDocumentProxy; close: () => Promise<void> };

export function openPdfDocument(dataUrl: string): { opened: Promise<OpenedPdf>; close: () => Promise<void> } {
  const task = getDocument({ data: pdfDataUrlToBytes(dataUrl) });
  const close = () => task.destroy();
  return { opened: task.promise.then((doc) => ({ doc, close })), close };
}

export async function readPageSizes(doc: PDFDocumentProxy): Promise<PdfPageSize[]> {
  const numbers = Array.from({ length: doc.numPages }, (_, i) => i + 1);
  return Promise.all(numbers.map(async (n) => {
    const viewport = (await doc.getPage(n)).getViewport({ scale: 1 });
    return { width: viewport.width, height: viewport.height };
  }));
}

export async function readPageText(doc: PDFDocumentProxy, pageNumber: number): Promise<string> {
  const page = await doc.getPage(pageNumber);
  const content = await page.getTextContent();
  return content.items
    .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
    .join('')
    .trim();
}

export async function renderPageToCanvas(
  doc: PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  cssWidth: number,
  pixelRatio: number,
  isCancelled: () => boolean,
  viewRotation = 0,
): Promise<void> {
  const page = await doc.getPage(pageNumber);
  if (isCancelled()) return;
  const rotation = (page.rotate + viewRotation) % 360;
  const base = page.getViewport({ scale: 1, rotation });
  const viewport = page.getViewport({ scale: (cssWidth / base.width) * pixelRatio, rotation });
  const offscreen = document.createElement('canvas');
  offscreen.width = Math.max(1, Math.floor(viewport.width));
  offscreen.height = Math.max(1, Math.floor(viewport.height));
  await page.render({ canvas: offscreen, viewport }).promise;
  if (isCancelled()) return;
  canvas.width = offscreen.width;
  canvas.height = offscreen.height;
  canvas.getContext('2d')?.drawImage(offscreen, 0, 0);
}

export async function renderPageThumbnail(doc: PDFDocumentProxy, pageNumber: number, width: number, viewRotation = 0): Promise<string> {
  const canvas = document.createElement('canvas');
  await renderPageToCanvas(doc, pageNumber, canvas, width, 2, () => false, viewRotation);
  return canvas.toDataURL('image/jpeg', 0.8);
}

export async function readPageTextPieces(doc: PDFDocumentProxy, pageNumber: number): Promise<TextPiece[]> {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const pieces: TextPiece[] = [];
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue;
    const m = Util.transform(viewport.transform, item.transform);
    const height = Math.hypot(m[2], m[3]) || Math.abs(item.height);
    pieces.push({ text: item.str, x: m[4], y: m[5] - height, width: item.width * viewport.scale, height });
  }
  return pieces;
}

export type PagePaint = (context: CanvasRenderingContext2D, scale: number) => void;

export async function renderPageImage(
  doc: PDFDocumentProxy,
  pageNumber: number,
  options: { scale: number; mime: 'image/png' | 'image/jpeg'; quality?: number; paint?: PagePaint },
): Promise<RasterPage & { canvas: HTMLCanvasElement }> {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: options.scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D không khả dụng');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, viewport, background: '#ffffff' }).promise;
  options.paint?.(context, options.scale);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('Không tạo được ảnh trang'))), options.mime, options.quality));
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: options.mime, widthPt: base.width, heightPt: base.height, canvas };
}
