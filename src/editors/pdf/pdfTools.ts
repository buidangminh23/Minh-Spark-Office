import JSZip from 'jszip';
import fontUrl from 'dejavu-fonts-ttf/ttf/DejaVuSans.ttf?url';
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readPageTextPieces, renderPageImage } from './pdfRender';
import { contentBounds, type ViewRect } from './pdfGeometry';
import { groupLines, lineText, parseCellValue, tableRows } from './pdfText';
import {
  addWatermark,
  compactPdf,
  createBlankPdf,
  cropMargins,
  cropToRects,
  deletePages,
  drawShapes,
  extractPages,
  insertPdfs,
  rasterPagesToPdf,
  replacePagesWithImages,
  rotatePages,
  stampImage,
  type DocumentInfo,
  type Margins,
  type RasterPage,
  type ShapeMark,
  type StampPlacement,
} from './pdfOps';

export type Progress = (done: number, total: number) => void;
export type OutputFile = { blob: Blob; name: string };

const PDF_MIME = 'application/pdf';
const MM_TO_PT = 72 / 25.4;

export { deletePages, drawShapes, extractPages, rotatePages, stampImage, cropMargins, insertPdfs };
export type { DocumentInfo, Margins, ShapeMark, StampPlacement };

const pdfBlob = (bytes: Uint8Array) => new Blob([bytes as BlobPart], { type: PDF_MIME });

async function bundle(files: OutputFile[], zipName: string): Promise<OutputFile> {
  if (files.length === 1) return files[0];
  const zip = new JSZip();
  for (const file of files) zip.file(file.name, file.blob);
  return { blob: await zip.generateAsync({ type: 'blob' }), name: zipName };
}

const rangeLabel = (pages: number[]) => (pages.length === 1 ? `${pages[0]}` : `${pages[0]}-${pages[pages.length - 1]}`);

export async function splitDocument(bytes: Uint8Array, groups: number[][], base: string, info: DocumentInfo, onProgress?: Progress): Promise<OutputFile> {
  const files: OutputFile[] = [];
  for (const [index, pages] of groups.entries()) {
    const part = await extractPages(bytes, pages, info);
    files.push({ blob: pdfBlob(part), name: `${base} - trang ${rangeLabel(pages)}.pdf` });
    onProgress?.(index + 1, groups.length);
  }
  return bundle(files, `${base} - da tach.zip`);
}

export async function autoCropPages(doc: PDFDocumentProxy, bytes: Uint8Array, pages: number[], paddingMm: number, info: DocumentInfo, onProgress?: Progress): Promise<Uint8Array> {
  const rects = new Map<number, ViewRect>();
  for (const [index, n] of pages.entries()) {
    const { canvas } = await renderPageImage(doc, n, { scale: 1, mime: 'image/png' });
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D không khả dụng');
    const bounds = contentBounds(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
    if (bounds) {
      const pad = paddingMm * MM_TO_PT;
      const u = Math.max(0, bounds.left - pad);
      const v = Math.max(0, bounds.top - pad);
      const right = Math.min(canvas.width, bounds.right + pad);
      const bottom = Math.min(canvas.height, bounds.bottom + pad);
      if (right - u >= 36 && bottom - v >= 36) rects.set(n, { u, v, w: right - u, h: bottom - v });
    }
    onProgress?.(index + 1, pages.length);
  }
  if (!rects.size) throw new Error('Không tìm thấy lề trắng để cắt');
  return cropToRects(bytes, rects, info);
}

export type CompressLevel = 'lossless' | 'high' | 'medium' | 'low';

const RASTER_LEVELS: Record<Exclude<CompressLevel, 'lossless'>, { scale: number; quality: number }> = {
  high: { scale: 1.6, quality: 0.78 },
  medium: { scale: 1.25, quality: 0.62 },
  low: { scale: 1, quality: 0.45 },
};

async function rasterizeAll(doc: PDFDocumentProxy, scale: number, quality: number, onProgress?: Progress): Promise<RasterPage[]> {
  const pages: RasterPage[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const { bytes, mime, widthPt, heightPt } = await renderPageImage(doc, n, { scale, mime: 'image/jpeg', quality });
    pages.push({ bytes, mime, widthPt, heightPt });
    onProgress?.(n, doc.numPages);
  }
  return pages;
}

export async function compressDocument(doc: PDFDocumentProxy, bytes: Uint8Array, level: CompressLevel, info: DocumentInfo, onProgress?: Progress): Promise<Uint8Array> {
  if (level === 'lossless') return compactPdf(bytes, info);
  const { scale, quality } = RASTER_LEVELS[level];
  return rasterPagesToPdf(await rasterizeAll(doc, scale, quality, onProgress), info);
}

export async function imageOnlyPdf(doc: PDFDocumentProxy, info: DocumentInfo, onProgress?: Progress): Promise<Uint8Array> {
  return rasterPagesToPdf(await rasterizeAll(doc, 2, 0.88, onProgress), info);
}

export async function redactPages(doc: PDFDocumentProxy, bytes: Uint8Array, marks: Map<number, ViewRect[]>, info: DocumentInfo, onProgress?: Progress): Promise<Uint8Array> {
  const replacements = new Map<number, RasterPage>();
  let done = 0;
  for (const [n, rects] of marks) {
    if (!rects.length) continue;
    const page = await renderPageImage(doc, n, {
      scale: 2,
      mime: 'image/jpeg',
      quality: 0.92,
      paint: (context, scale) => {
        context.fillStyle = '#000000';
        for (const rect of rects) context.fillRect(rect.u * scale, rect.v * scale, rect.w * scale, rect.h * scale);
      },
    });
    replacements.set(n, { bytes: page.bytes, mime: page.mime, widthPt: page.widthPt, heightPt: page.heightPt });
    onProgress?.(++done, marks.size);
  }
  if (!replacements.size) throw new Error('Chưa chọn vùng nào để che');
  return replacePagesWithImages(bytes, replacements, info);
}

export async function watermarkDocument(bytes: Uint8Array, options: { text: string; color: string; opacity: number; size: number; pages: number[] }, info: DocumentInfo): Promise<Uint8Array> {
  const fontBytes = new Uint8Array(await (await fetch(fontUrl)).arrayBuffer());
  return addWatermark(bytes, { ...options, fontBytes }, info);
}

export async function insertBlankPage(bytes: Uint8Array, afterPage: number, info: DocumentInfo): Promise<Uint8Array> {
  return insertPdfs(bytes, [await createBlankPdf(1)], afterPage, info);
}

async function readLines(doc: PDFDocumentProxy, onProgress?: Progress) {
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    pages.push(groupLines(await readPageTextPieces(doc, n)));
    onProgress?.(n, doc.numPages);
  }
  if (!pages.some((lines) => lines.length)) throw new Error('Tệp PDF này là ảnh quét, không có lớp chữ để chuyển đổi');
  return pages;
}

export async function toWord(doc: PDFDocumentProxy, base: string, onProgress?: Progress): Promise<OutputFile> {
  const { Document, Packer, Paragraph, TextRun, PageBreak } = await import('docx');
  const pages = await readLines(doc, onProgress);
  const children: InstanceType<typeof Paragraph>[] = [];
  pages.forEach((lines, index) => {
    lines.forEach((line, lineIndex) => {
      const text = lineText(line).replace(/\t/g, '    ');
      const previous = lines[lineIndex - 1];
      const gapBefore = previous ? line.y - (previous.y + previous.height) : 0;
      children.push(new Paragraph({
        spacing: { before: gapBefore > line.height ? 160 : 0, after: 40 },
        children: [new TextRun({ text, size: Math.max(16, Math.min(48, Math.round(line.height * 1.6))), font: 'Times New Roman' })],
      }));
    });
    if (index < pages.length - 1) children.push(new Paragraph({ children: [new PageBreak()] }));
  });
  const document = new Document({ creator: 'Minh Spark Office', sections: [{ children }] });
  return { blob: await Packer.toBlob(document), name: `${base}.docx` };
}

export async function toExcel(doc: PDFDocumentProxy, base: string, onProgress?: Progress): Promise<OutputFile> {
  const { default: ExcelJS } = await import('exceljs');
  const pages = await readLines(doc, onProgress);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Minh Spark Office';
  pages.forEach((lines, index) => {
    if (!lines.length) return;
    const sheet = workbook.addWorksheet(`Trang ${index + 1}`);
    const rows = tableRows(lines);
    rows.forEach((row) => sheet.addRow(row.map(parseCellValue)));
    const widths: number[] = [];
    rows.forEach((row) => row.forEach((cell, column) => { widths[column] = Math.max(widths[column] ?? 8, Math.min(60, cell.length + 2)); }));
    widths.forEach((width, column) => { sheet.getColumn(column + 1).width = width; });
  });
  const buffer = await workbook.xlsx.writeBuffer();
  return { blob: new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name: `${base}.xlsx` };
}

const toDataUrl = (bytes: Uint8Array, mime: string) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(new Blob([bytes as BlobPart], { type: mime }));
});

export async function toPowerPoint(doc: PDFDocumentProxy, base: string, onProgress?: Progress): Promise<OutputFile> {
  const { default: PptxGenJS } = await import('pptxgenjs');
  const pres = new PptxGenJS();
  const first = (await doc.getPage(1)).getViewport({ scale: 1 });
  const slideWidth = 10;
  const slideHeight = (slideWidth * first.height) / first.width;
  pres.defineLayout({ name: 'PDF', width: slideWidth, height: slideHeight });
  pres.layout = 'PDF';
  pres.title = base;
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await renderPageImage(doc, n, { scale: 2, mime: 'image/jpeg', quality: 0.86 });
    const fit = Math.min(slideWidth / page.widthPt, slideHeight / page.heightPt);
    const w = page.widthPt * fit;
    const h = page.heightPt * fit;
    pres.addSlide().addImage({ data: await toDataUrl(page.bytes, page.mime), x: (slideWidth - w) / 2, y: (slideHeight - h) / 2, w, h });
    onProgress?.(n, doc.numPages);
  }
  return { blob: (await pres.write({ outputType: 'blob' })) as Blob, name: `${base}.pptx` };
}

export async function toPictures(doc: PDFDocumentProxy, pages: number[], format: 'png' | 'jpg', dpi: number, base: string, onProgress?: Progress): Promise<OutputFile> {
  const files: OutputFile[] = [];
  const mime = format === 'png' ? 'image/png' : 'image/jpeg';
  for (const [index, n] of pages.entries()) {
    const page = await renderPageImage(doc, n, { scale: dpi / 72, mime, quality: 0.92 });
    files.push({ blob: new Blob([page.bytes as BlobPart], { type: mime }), name: `${base} - trang ${n}.${format}` });
    onProgress?.(index + 1, pages.length);
  }
  return bundle(files, `${base} - anh.zip`);
}

async function imageFileToRaster(file: File): Promise<RasterPage> {
  const bitmap = await createImageBitmap(file);
  const widthPt = bitmap.width * 0.75;
  const heightPt = bitmap.height * 0.75;
  if (file.type === 'image/jpeg' || file.type === 'image/png') {
    bitmap.close();
    return { bytes: new Uint8Array(await file.arrayBuffer()), mime: file.type, widthPt, heightPt };
  }
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => (value ? resolve(value) : reject(new Error(`Không đọc được ảnh ${file.name}`))), 'image/png'));
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/png', widthPt, heightPt };
}

export async function imagesToPdf(files: File[], info: DocumentInfo): Promise<Uint8Array> {
  const pages: RasterPage[] = [];
  for (const file of files) pages.push(await imageFileToRaster(file));
  return rasterPagesToPdf(pages, info);
}

export async function printDocument(doc: PDFDocumentProxy, onProgress?: Progress): Promise<void> {
  const urls: string[] = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await renderPageImage(doc, n, { scale: 2, mime: 'image/jpeg', quality: 0.9 });
      urls.push(URL.createObjectURL(new Blob([page.bytes as BlobPart], { type: page.mime })));
      onProgress?.(n, doc.numPages);
    }
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    document.body.appendChild(frame);
    const target = frame.contentDocument;
    if (!target || !frame.contentWindow) throw new Error('Không mở được khung in');
    target.open();
    target.write(`<!doctype html><html><head><meta charset="utf-8"><style>@page{margin:0}html,body{margin:0;padding:0}img{display:block;width:100%;height:auto;break-after:page}img:last-child{break-after:auto}</style></head><body>${urls.map((url) => `<img src="${url}">`).join('')}</body></html>`);
    target.close();
    await Promise.all(Array.from(target.images, (image) => (image.complete ? Promise.resolve() : new Promise((resolve) => { image.onload = resolve; image.onerror = resolve; }))));
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => frame.remove(), 60000);
  } finally {
    setTimeout(() => urls.forEach((url) => URL.revokeObjectURL(url)), 60000);
  }
}
