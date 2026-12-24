import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { ConversionFile, ConversionOptions, ConversionResult } from './conversionTypes';
import { MAX_BLOB_OUTPUT_BYTES, MAX_MEMORY_OUTPUT_BYTES, checkOutputBytes, conversionPacer } from './conversionLimits';
import { checkConversionAbort, cleanPdfText, conversionBaseName } from './conversionTypes';
import type { OcrPage } from './conversionOcr';
import type { EditableSlide } from './editableSlidesDeck';
import type { TextSegment } from './slideTextPaint';
import { includeWidgetValues, pdfFormFields, wordPageSize, type PdfFormField } from './mediaPageLayout';

export type MediaTextLine = { text: string; x: number; y: number; width: number; height: number; rotated?: boolean; confidence?: number; bold?: boolean; link?: string; startsCell?: boolean };
export type MediaPage = { width: number; height: number; lines: MediaTextLine[]; image?: Blob; transform?: number[]; fields?: PdfFormField[]; hasAnnotations?: boolean; scanned?: boolean; ocrAngle?: number; ocrLines?: MediaTextLine[]; pictures?: MediaPicture[]; skippedPictures?: number; ocrRules?: PageRule[]; rules?: PageRule[]; orientation?: number };

const MAX_PIXELS = 16_000_000;
const MAX_BYTES = 100 * 1024 * 1024;
const OCR_MAX_EDGE = 2600;
const LAYOUT_MAX_EDGE = 3200;
const PAGES_BETWEEN_CLEANUPS = 50;
const BLOB_TARGETS = [...IMAGE_OUTPUT_EXTENSIONS, 'html', 'docx', 'pptx', 'xlsx'];
const IMAGE_POINTS_PER_PIXEL = 0.75;
const POINTS_PER_INCH = 72;
const MAX_PAGE_POINTS = 14_400;
export { mediaConversionTargets } from './mediaConversionFormats';
import { pictureSlots, type PictureSlots } from './pictureSlots';
import { imageSourceFormat, IMAGE_OUTPUT_EXTENSIONS, mediaConversionTargets } from './mediaConversionFormats';
import { sourceImages, svgzImage, validatedImageCopy, type FrameTiming } from './mediaConversionImage';
import { checkSourceImageSize, encodeBmp, encodeTiff, fittedImageSize, joinEncodedTiffPages } from './mediaConversionRaster';
import { DEFAULT_IMAGE_DPI, readImageInfo, withImageResolution, type ImageInfo } from './imageResolution';
import { compressedSvg, encodeIcon, encodeImageInWorker, hasJfifHeader, jpegAsJfif, svgWithImage } from './mediaConversionOutput';
import { itemsWithActualText } from './mediaConversionPdfActualText';
import { pageRules, splitAtRules } from './mediaConversionPdfRules';
import { splitAtColumns } from './mediaConversionPdfColumns';
import { applyScannedRules } from './mediaConversionScanRules';
import type { TextColumn } from './mediaConversionArrange';
import { alignColumns, pageRows, positionedRows, type CellRun, type PositionedRow } from './mediaConversionRows';
import type { PageRule } from './mediaConversionTables';
import { pdfReadingSpans, type PdfTextSpan } from './mediaConversionPdfGlyphs';
import { withPrintedHyphens } from './mediaConversionPdfHyphens';
import { boldFonts, linkLines, pageLinks, pagePictures, type MediaPicture } from './mediaConversionPdfObjects';

type PictureSlide = Omit<EditableSlide, 'background'> & { background: Blob };

export function mediaTextRows(lines: MediaTextLine[], rules?: PageRule[]): string[][] {
  return positionedRows(lines, rules).map((row) => row.cells.map((cell) => cell.text));
}

const alignedTable = (rows: PositionedRow[]) => alignColumns(rows).map((row) => row.map((runs) => runs.map((run) => run.text).join('')));

export function mediaTextTable(lines: MediaTextLine[], rules?: PageRule[]): string[][] {
  return alignedTable(positionedRows(lines, rules));
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (value) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[value]!);
const pageText = (page: MediaPage) => pageRows(page).map((row) => row.cells.map((cell) => cell.text).join('\t')).join('\n');
const runHtml = (run: CellRun) => run.link && run.text.trim() ? `<a href="${escapeHtml(run.link)}">${escapeHtml(run.text)}</a>` : escapeHtml(run.text);

type PageBlock = { rows: PositionedRow[] } | { picture: MediaPicture };

function pageBlocks(page: MediaPage): PageBlock[] {
  const blocks: PageBlock[] = [];
  let pictures = [...page.pictures ?? []].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = pageRows(page);
  const within = ({ x, width }: MediaPicture, column: TextColumn) => x + width / 2 >= column.x0 && x + width / 2 < column.x1;
  let previous: TextColumn | undefined;
  for (const { column, ...row } of rows) {
    const left = column === previous ? undefined : previous;
    const due = pictures.filter((picture) => (picture.y <= row.y && (!column || within(picture, column))) || (left && picture.y <= left.y1 && within(picture, left)));
    pictures = pictures.filter((picture) => !due.includes(picture));
    blocks.push(...due.map((picture) => ({ picture })));
    previous = column;
    const last = blocks.at(-1);
    if (last && 'rows' in last) last.rows.push(row);
    else blocks.push({ rows: [row] });
  }
  return [...blocks, ...pictures.map((picture) => ({ picture }))];
}

async function pageHtml(page: MediaPage): Promise<string> {
  const parts: string[] = [];
  for (const block of pageBlocks(page)) parts.push('picture' in block
    ? `<img alt="" src="${await blobDataUrl(block.picture.blob)}" style="width:${Math.round(block.picture.width)}pt;margin-left:${Math.round(Math.max(0, block.picture.x) / page.width * 100)}%">`
    : `<pre>${block.rows.map((row) => row.cells.map((cell) => cell.runs.map(runHtml).join('')).join('\t')).join('\n')}</pre>`);
  return parts.join('') || '<pre></pre>';
}

export async function buildMediaTextResult(pages: MediaPage[], target: string, title: string, options: ConversionOptions = {}): Promise<ConversionResult> {
  const pace = conversionPacer(options);
  if (!pages.some((page) => (target === 'docx' && page.image) || (['docx', 'html'].includes(target) && page.pictures?.length) || page.lines.some((line) => line.text.trim()))) throw new Error('Không tìm thấy chữ để chuyển đổi. Bật OCR cho bản quét hoặc chọn định dạng giữ ảnh trang.');
  let blob: Blob;
  const warnings = ['Chữ và cột được tái dựng từ vị trí trên trang. Hãy đối chiếu số liệu, bảng và thứ tự đọc; phông chữ, công thức và bố cục gốc không được giữ nguyên.'];
  if (pages.some((page) => !(target === 'docx' && page.image) && !page.lines.some((line) => line.text.trim()))) warnings.push('Một số trang không có chữ nhận dạng được; xem lại các trang trống trong kết quả.');
  if (pages.some((page) => page.skippedPictures)) warnings.push('Một số ảnh trong PDF không đọc được nên không có trong kết quả.');
  if (['csv', 'tsv', 'json'].includes(target)) {
    const files: ConversionFile[] = [];
    for (const [index, page] of pages.entries()) {
      await pace();
      const rows = alignedTable(pageRows(page));
      const name = mediaPageName(title, target, index, pages.length);
      if (target === 'json') {
        files.push({ name, blob: new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json;charset=utf-8' }) });
        continue;
      }
      const separator = target === 'csv' ? ',' : '\t';
      const quote = (cell: string) => /["\r\n\t,]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
      const content = rows.map((row) => row.map(quote).join(separator)).join('\r\n');
      const mime = target === 'csv' ? 'text/csv' : 'text/tab-separated-values';
      files.push({ name, blob: new Blob(['\uFEFF', content, '\r\n'], { type: `${mime};charset=utf-8` }) });
    }
    return { files, warnings };
  }
  if (target === 'txt') {
    const parts: BlobPart[] = [];
    for (const [index, page] of pages.entries()) {
      await pace();
      parts.push(`${index ? '\n\n' : ''}--- Trang ${index + 1} ---\n${pageText(page)}`);
    }
    blob = new Blob(parts, { type: 'text/plain;charset=utf-8' });
  } else if (target === 'html') {
    const parts: BlobPart[] = [`<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>body{max-width:900px;margin:32px auto;padding:16px;font-family:Arial,sans-serif}section{break-after:page}pre{white-space:pre-wrap;overflow-wrap:anywhere}img{display:block;max-width:100%;height:auto}</style><body>`];
    for (const [index, page] of pages.entries()) {
      await pace();
      parts.push(new Blob([`<section><h2>Trang ${index + 1}</h2>${await pageHtml(page)}</section>`]));
    }
    blob = new Blob([...parts, '</body></html>'], { type: 'text/html;charset=utf-8' });
  } else if (target === 'xlsx') {
    const XLSX = await import('xlsx');
    const workbook = XLSX.utils.book_new();
    for (const [index, page] of pages.entries()) {
      await pace();
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(alignedTable(pageRows(page))), `Trang ${index + 1}`);
    }
    blob = new Blob([XLSX.write(workbook, { type: 'array', bookType: 'xlsx' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  } else if (target === 'docx') {
    blob = await wordDocument(pages, title, options, warnings);
  } else throw new Error('Định dạng trích chữ chưa được hỗ trợ.');
  return { files: [{ name: `${title}.${target}`, blob }], warnings };
}

async function pictureParagraph(picture: MediaPicture, page: MediaPage, available: number, slots: PictureSlots) {
  const { Paragraph, ImageRun, AlignmentType } = await import('docx');
  const scale = wordPageSize(page).width / page.width;
  const fit = Math.min(scale, available / picture.width, page.height * scale * 0.85 / picture.height) / IMAGE_POINTS_PER_PIXEL;
  const left = Math.max(0, picture.x);
  const right = Math.max(0, page.width - picture.x - picture.width);
  const centred = Math.abs(left - right) <= page.width * 0.05;
  return new Paragraph({
    spacing: { before: 0, after: 50 },
    alignment: centred ? AlignmentType.CENTER : left > right * 2 ? AlignmentType.RIGHT : AlignmentType.LEFT,
    children: [new ImageRun({
      type: picture.blob.type === 'image/jpeg' ? 'jpg' : 'png', data: slots.bytes(picture.blob),
      transformation: { width: Math.max(1, Math.round(picture.width * fit)), height: Math.max(1, Math.round(picture.height * fit)) },
    })],
  });
}

async function wordDocument(pages: MediaPage[], title: string, options: ConversionOptions, editableWarnings?: string[]) {
  const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, ImageRun, SectionType, AlignmentType, ExternalHyperlink } = await import('docx');
  const sections = [];
  const slots = pictureSlots();
  const fallback: number[] = [];
  const pace = conversionPacer(options);
  for (const [index, page] of pages.entries()) {
    await pace();
    const { width, height, size } = wordPageSize(page);
    const rows = editableWarnings ? pageRows(page) : [];
    const needsImage = !rows.length || (page.scanned && !page.ocrLines?.length)
      || (page.ocrLines && !page.ocrLines.some(line => /[\p{L}\p{N}]/u.test(line.text)));
    const children: (InstanceType<typeof Paragraph> | InstanceType<typeof Table>)[] = [];
    let margin = Math.round(Math.min(36, Math.min(width, height) / 12) * 20);
    if (page.image && needsImage) {
      if (editableWarnings) fallback.push(index + 1);
      margin = 0;
      const scale = Math.max(0.8, (height - 5) / height) * 4 / 3;
      const picture = new ImageRun({
        type: 'png', data: slots.bytes(page.image),
        transformation: { width: width * scale, height: height * scale },
        altText: { name: `Page ${index + 1}`, title: `Page ${index + 1}`, description: '' },
      });
      children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 0, after: 0 }, run: { size: 2 }, children: [picture] }));
    } else {
      const textRuns = (text: string, link = false) => text.split(/\r\n?|\n/).map((value, i) => new TextRun({ text: value, break: i ? 1 : undefined, font: 'Arial', size: 22, style: link ? 'Hyperlink' : undefined }));
      const paragraph = (runs: CellRun[], inTable = false) => new Paragraph({
        spacing: { before: 0, after: inTable ? 0 : 50 },
        alignment: inTable && /^[-+()\d.,%\s]+$/.test(runs.map((run) => run.text).join('')) ? AlignmentType.RIGHT : undefined,
        children: runs.flatMap((run): (InstanceType<typeof ExternalHyperlink> | InstanceType<typeof TextRun>)[] => run.link && run.text.trim() ? [new ExternalHyperlink({ link: run.link, children: textRuns(run.text, true) })] : textRuns(run.text)),
      });
      for (const part of pageBlocks(page)) {
        if ('picture' in part) {
          children.push(await pictureParagraph(part.picture, page, width - margin / 10, slots));
          continue;
        }
        const { rows } = part;
        for (let start = 0; start < rows.length;) {
          let end = start + 1;
          if (rows[start].cells.length > 1) {
            while (end < rows.length && rows[end].cells.length > 1 && rows[end].table === rows[start].table) end++;
          }
          const block = rows.slice(start, end);
          const maxCells = block.reduce((max, row) => Math.max(max, row.cells.length), 0);
          const table = block.length > 1 && maxCells <= 63 ? alignColumns(block, Math.min(63, maxCells + 1)) : [];
          if (table.length && table[0].length >= maxCells) {
            const available = Math.round(width * 20) - 2 * margin;
            const columnWidths = table[0].map(() => Math.floor(available / table[0].length));
            children.push(new Table({
              width: { size: available, type: WidthType.DXA }, columnWidths,
              rows: table.map(row => new TableRow({ children: row.map(runs => new TableCell({ children: [paragraph(runs, true)] })) })),
            }));
          } else {
            for (const row of block) children.push(paragraph(row.cells.flatMap((cell, column) => column ? [{ text: '\t' }, ...cell.runs] : cell.runs)));
          }
          start = end;
        }
      }
      if (!children.length) children.push(paragraph([]));
    }
    sections.push({ properties: { type: SectionType.NEXT_PAGE, page: { size, margin: { top: margin, right: margin, bottom: margin, left: margin, header: 0, footer: 0 } } }, children });
  }
  if (fallback.length) editableWarnings?.push(`Không trích được đầy đủ chữ ở trang ${fallback.join(', ')}. Đã giữ ảnh gốc của các trang này trong Word.`);
  return slots.fill(await Packer.toBlob(new Document({ title, sections })), options);
}

function mediaPageName(title: string, target: string, index: number, count: number) {
  return `${title}${count > 1 ? ` - trang ${String(index + 1).padStart(3, '0')}` : ''}.${target}`;
}

async function canvasBlob(canvas: HTMLCanvasElement, target: string, options: ConversionOptions = {}, frame?: FrameTiming, dpi?: number): Promise<Blob> {
  const pixels = () => {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Không khởi tạo được bộ xử lý ảnh.');
    return context.getImageData(0, 0, canvas.width, canvas.height);
  };
  if (target === 'bmp') return encodeBmp(pixels(), dpi);
  if (target === 'dib') return encodeBmp(pixels(), dpi).slice(14, undefined, 'image/bmp');
  if (target === 'tiff') return encodeTiff(pixels(), dpi);
  if (target === 'ico') return encodeIcon(canvas);
  if (target === 'jfif') return jpegAsJfif(await canvasBlob(canvas, 'jpg', options, frame, dpi));
  if (['gif', 'avif', 'heic', 'heif'].includes(target)) return encodeImageInWorker(canvas, target, options, frame);
  if (target === 'svg' || target === 'svgz') {
    const svg = await svgWithImage(await canvasBlob(canvas, 'png'), canvas.width, canvas.height);
    return target === 'svgz' ? compressedSvg(svg) : svg;
  }
  const mime = target === 'jpg' ? 'image/jpeg' : `image/${target}`;
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, 0.92));
  if (target === 'webp' && blob?.type !== mime) {
    const { default: encode } = await import('@jsquash/webp/encode');
    return new Blob([await encode(pixels(), { quality: 92 })], { type: mime });
  }
  if (blob?.type !== mime) throw new Error(`Trình duyệt này không xuất được ${target.toUpperCase()}. Hãy chọn PNG hoặc JPEG.`);
  return dpi ? withImageResolution(blob, dpi) : blob;
}

async function renderPdfCanvas(doc: PDFDocumentProxy, number: number, maxEdge: number, options: ConversionOptions): Promise<{ canvas: HTMLCanvasElement; scale: number }> {
  checkConversionAbort(options);
  const page = await doc.getPage(number);
  checkConversionAbort(options);
  const base = page.getViewport({ scale: 1 });
  const longest = Math.max(base.width, base.height);
  const scale = Math.min(2, Math.sqrt(MAX_PIXELS / (base.width * base.height)), 8192 / longest, maxEdge / longest);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  const render = page.render({ canvas, viewport, background: '#ffffff' });
  const cancel = () => render.cancel();
  options.signal?.addEventListener('abort', cancel, { once: true });
  try {
    await render.promise;
    checkConversionAbort(options);
    return { canvas, scale };
  } catch (error) {
    canvas.width = canvas.height = 0;
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', cancel);
    page.cleanup();
  }
}

export async function renderPdfPage(doc: PDFDocumentProxy, number: number, target: string, options: ConversionOptions, maxEdge = Infinity): Promise<Blob> {
  const { canvas, scale } = await renderPdfCanvas(doc, number, maxEdge, options);
  try {
    return await canvasBlob(canvas, target, options, undefined, POINTS_PER_INCH * scale);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export function shouldOcrPdfPage(page: MediaPage): boolean {
  return !page.lines.length || !!page.scanned;
}

const paintsImage = (OPS: Record<string, number>, op: number) => [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup, OPS.paintImageMaskXObjectRepeat].includes(op);

async function hasScanImage(page: Awaited<ReturnType<PDFDocumentProxy['getPage']>>) {
  const [ops, { OPS }] = await Promise.all([page.getOperatorList(), import('pdfjs-dist/legacy/build/pdf.mjs')]);
  const [x0, y0, x1, y1] = page.view;
  const area = Math.abs((x1 - x0) * (y1 - y0));
  const stack: number[] = [];
  let scale = 1;
  let coverage = 0;
  const determinant = (matrix: number[]) => Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]);
  for (const [i, op] of ops.fnArray.entries()) {
    const args = ops.argsArray[i];
    if (op === OPS.save || op === OPS.paintFormXObjectBegin) {
      stack.push(scale);
      if (op === OPS.paintFormXObjectBegin && args?.[0]) scale *= determinant(args[0]);
    } else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) scale = stack.pop() ?? 1;
    else if (op === OPS.transform) scale *= determinant(args);
    else if (paintsImage(OPS, op)) {
      if (op === OPS.paintImageMaskXObjectGroup) for (const { transform } of args[0]) coverage += scale * determinant(transform);
      else if (op === OPS.paintImageMaskXObjectRepeat) coverage += scale * determinant([args[1], args[2], args[3], args[4]]) * args[5].length / 2;
      else coverage += scale;
      if (coverage >= area * 0.3) return true;
    }
  }
  return false;
}

export async function hasHiddenTextLayer(doc: PDFDocumentProxy, number: number): Promise<boolean> {
  const page = await doc.getPage(number);
  try {
    if (!await hasScanImage(page)) return false;
    const [ops, { OPS }] = await Promise.all([page.getOperatorList(), import('pdfjs-dist/legacy/build/pdf.mjs')]);
    const lastImage = ops.fnArray.findLastIndex((op) => paintsImage(OPS, op));
    const stack: number[] = [];
    let mode = 0, hidden = 0, visible = 0;
    for (const [index, op] of ops.fnArray.entries()) {
      const args = ops.argsArray[index];
      if (op === OPS.save || op === OPS.paintFormXObjectBegin) stack.push(mode);
      else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) mode = stack.pop() ?? 0;
      else if (op === OPS.setTextRenderingMode) mode = args[0];
      else if (op === OPS.showText) {
        const count = args[0]?.length ?? 1;
        if (mode === 3 || mode === 7 || index < lastImage) hidden += count; else visible += count;
      }
    }
    return hidden > visible;
  } finally { page.cleanup(); }
}

export async function readPdfLines(doc: PDFDocumentProxy, number: number, includeAnnotations = false, detectScan = true, details: { pictures?: boolean; weights?: boolean; options?: ConversionOptions } = {}): Promise<MediaPage> {
  const page = await doc.getPage(number);
  const viewport = page.getViewport({ scale: 1 });
  try {
    const [content, annotations] = await Promise.all([page.getTextContent({ includeMarkedContent: true }), includeAnnotations ? page.getAnnotations({ intent: 'any' }) : Promise.resolve([])]);
    const items = await withPrintedHyphens(page, await itemsWithActualText(doc, page, content.items));
    const weights = details.weights && items.length ? await boldFonts(page, items.map((item) => item.fontName)) : new Map<string, boolean | undefined>();
    const spans = items.flatMap((item): PdfTextSpan[] => {
      if (!cleanPdfText(item.str).replace(/\u034f/gu, '').trim()) return [];
      const [a, b, c, d, e, f] = item.transform;
      const advance = item.width / (Math.hypot(a, b) || 1);
      const rise = (item.height || Math.hypot(c, d)) / (Math.hypot(c, d) || 1);
      const start = viewport.convertToViewportPoint(e, f);
      const end = viewport.convertToViewportPoint(e + a * advance, f + b * advance);
      const top = viewport.convertToViewportPoint(e + c * rise, f + d * rise);
      const far = [end[0] + top[0] - start[0], end[1] + top[1] - start[1]];
      const xs = [start[0], end[0], top[0], far[0]];
      const ys = [start[1], end[1], top[1], far[1]];
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      return [{ item, line: { text: item.str, bold: weights.get(item.fontName), x, y, width: Math.max(1, Math.max(...xs) - x), height: Math.max(1, Math.max(...ys) - y), rotated: end[0] <= start[0] || Math.abs(end[1] - start[1]) > Math.abs(end[0] - start[0]) * 0.05 } }];
    });
    const rules = spans.length ? await pageRules(page, viewport.transform) : [];
    const extracted = (await pdfReadingSpans(page, await splitAtColumns(page, await splitAtRules(page, spans, rules)))).map((line) => ({ ...line, text: cleanPdfText(line.text) })).filter((line) => line.text.trim());
    const readable = detectScan ? extracted.filter(line => !/^[\p{Co}\p{Cf}\s\uFFFD]+$/u.test(line.text)) : extracted;
    const toViewport = (x: number, y: number) => viewport.convertToViewportPoint(x, y);
    const lines = linkLines(readable, pageLinks(annotations, toViewport));
    const sparse = readable.length > 0 && readable.length <= 32 && readable.reduce((sum, line) => sum + line.text.trim().length, 0) < 240;
    const scanned = extracted.length - readable.length > readable.length || (detectScan && sparse && await hasScanImage(page));
    const { pictures, skipped } = details.pictures && !scanned ? await pagePictures(page, viewport.transform, viewport, details.options, spans.map((span) => span.line)) : { pictures: [], skipped: 0 };
    return { width: viewport.width, height: viewport.height, lines, scanned, rules, transform: viewport.transform, fields: pdfFormFields(annotations, toViewport), hasAnnotations: annotations.length > 0, ...(details.pictures ? { pictures, skippedPictures: skipped } : {}) };
  } finally { page.cleanup(); }
}

export async function buildMediaLayoutResult(pages: MediaPage[], target: string, title: string, options: ConversionOptions = {}): Promise<ConversionResult> {
  if (!pages.length || pages.some((page) => !page.image)) throw new Error('Thiếu ảnh trang để giữ bố cục.');
  let blob: Blob;
  if (target === 'docx') {
    blob = await wordDocument(pages, title, options);
  } else if (target === 'pptx') {
    const { default: PptxGenJS } = await import('pptxgenjs');
    const deck = new PptxGenJS();
    const first = pages[0];
    const width = 10;
    const height = Math.min(56, Math.max(1, width * first.height / first.width));
    deck.defineLayout({ name: 'CONVERSION', width, height });
    deck.layout = 'CONVERSION';
    deck.title = title;
    const slots = pictureSlots();
    for (const page of pages) {
      const data = slots.dataUrl(page.image!);
      const scale = Math.min(width / page.width, height / page.height);
      const w = page.width * scale;
      const h = page.height * scale;
      deck.addSlide().addImage({ data, x: (width - w) / 2, y: (height - h) / 2, w, h });
    }
    blob = await slots.fill(await deck.write({ outputType: 'blob' }) as Blob, options);
  } else if (target === 'html' || target === 'xlsx') {
    return buildPageReference(pages, target, title, options);
  } else throw new Error('Định dạng giữ bố cục chưa được hỗ trợ.');
  return { files: [{ name: `${title}.${target}`, blob }], warnings: ['Mỗi trang được giữ dưới dạng ảnh. Chữ, ô bảng và đối tượng trong trang không chỉnh sửa riêng được.', ...(target === 'pptx' && pages.some((page) => Math.abs(page.width / page.height - pages[0].width / pages[0].height) > 0.01) ? ['Các trang khác tỷ lệ được đặt vừa slide với khoảng trắng xung quanh.'] : [])] };
}

async function blobDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 24_576) parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24_576))));
  return `data:${blob.type};base64,${parts.join('')}`;
}

function htmlFormField(field: PdfFormField, page: MediaPage) {
  const { x, y, width, height } = field.line;
  const attributes = `class="field" aria-label="${escapeHtml(field.label)}" name="pdf-${escapeHtml(field.name)}" style="left:${100*x/page.width}%;top:${100*y/page.height}%;width:${100*width/page.width}%;height:${100*height/page.height}%;font-size:${Math.min(13, height * 0.75) / page.width * 100}cqw"${field.readOnly ? ' disabled' : ''}`;
  const value = escapeHtml(field.values.join('\n'));
  if (field.kind === 'textarea') return `<textarea ${attributes}>${value}</textarea>`;
  if (field.kind === 'select') {
    const choices = [...field.choices];
    for (const entry of field.values) if (!choices.some((choice) => choice.exportValue === entry)) choices.push({ displayValue: entry, exportValue: entry });
    const empty = field.values.length || field.multiple ? '' : '<option selected value=""></option>';
    const items = choices.map((choice) => `<option value="${escapeHtml(choice.exportValue)}"${field.values.includes(choice.exportValue) ? ' selected' : ''}>${escapeHtml(choice.displayValue)}</option>`).join('');
    return `<select ${attributes}${field.multiple ? ' multiple' : ''}>${empty}${items}</select>`;
  }
  return `<input ${attributes} type="${field.kind}" value="${value}"${field.checked ? ' checked' : ''}>`;
}

async function buildPageReference(pages: MediaPage[], target: 'xlsx' | 'html', title: string, options: ConversionOptions): Promise<ConversionResult> {
  if (target === 'html') {
    const parts: BlobPart[] = ['<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>', escapeHtml(title), '</title><style>*{box-sizing:border-box}body{margin:0;background:#eee}section{position:relative;container-type:inline-size;margin:auto auto 16px;background:white;break-after:page}section:last-child{break-after:auto}img{display:block;width:100%;height:100%}span{position:absolute;white-space:pre;color:transparent;font-family:Arial,sans-serif;line-height:1}::selection{background:#77aaff99}@media print{body{background:white}section{margin:0;max-width:100%}}</style><body>'];
    if (pages.some((page) => page.fields?.length)) {
      parts.push('<style>.field{display:none;position:absolute;box-sizing:border-box;margin:0;padding:0 2px;font-family:Arial,sans-serif;color:#111;background:white;border:1px solid #778;resize:none}.field:disabled{opacity:1}#edit-fields:checked~section .field{display:block}#edit-fields+label{font:14px system-ui;display:inline-block;margin:8px 4px}@media print{#edit-fields,#edit-fields+label{display:none}}</style><input id="edit-fields" type="checkbox"><label for="edit-fields">Điền biểu mẫu</label>');
    }
    for (const [index, page] of pages.entries()) {
      checkConversionAbort(options);
      const section = [`<section aria-label="Trang ${index + 1}" style="width:min(100%,${page.width}pt);aspect-ratio:${page.width}/${page.height}"><img alt="Trang ${index + 1}" src="${await blobDataUrl(page.image!)}">`];
      for (const line of page.lines) section.push(`<span style="left:${line.x / page.width * 100}%;top:${line.y / page.height * 100}%;font-size:${line.height / page.width * 100}cqw">${escapeHtml(line.text)}</span>`);
      for (const field of page.fields ?? []) section.push(htmlFormField(field, page));
      parts.push(new Blob([...section, '</section>']));
    }
    parts.push('</body></html>');
    return { files: [{ name: `${title}.html`, blob: new Blob(parts, { type: 'text/html;charset=utf-8' }) }], warnings: ['Ảnh từng trang được nhúng trong HTML. Có thể tìm và sao chép những phần có lớp chữ.'] };
  }
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  book.title = title;
  let hasData = false;
  const slots = pictureSlots();
  const pace = conversionPacer(options);
  for (const [index, page] of pages.entries()) {
    await pace();
    const sheet = book.addWorksheet(`Mẫu ${index + 1}`, { views: [{ showGridLines: false }], pageSetup: { orientation: page.width > page.height ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 1 } });
    const id = book.addImage({ extension: 'png', base64: slots.dataUrl(page.image!) });
    const width = page.width / IMAGE_POINTS_PER_PIXEL;
    const height = page.height / IMAGE_POINTS_PER_PIXEL;
    sheet.addImage(id, { tl: { col: 0, row: 0 }, ext: { width, height } });
    const rows = alignedTable(pageRows(page));
    if (rows.length) {
      hasData = true;
      const data = book.addWorksheet(`Dữ liệu ${index + 1}`);
      data.addRows(rows);
      data.columns.forEach((column) => {
        let widest = 0;
        column.eachCell?.((cell) => { widest = Math.max(widest, cell.text.length); });
        column.width = Math.max(12, Math.min(70, widest + 2));
        column.alignment = { wrapText: true, vertical: 'top' };
      });
    }
  }
  checkConversionAbort(options);
  const { writeImageWorkbook } = await import('./conversionImageWorkbook');
  const blob = await slots.fill(await writeImageWorkbook(book, options), options);
  return { files: [{ name: `${title}.xlsx`, blob }], warnings: [hasData ? 'Trang tính Mẫu giữ ảnh gốc. Trang tính Dữ liệu chứa chữ và giá trị có thể chỉnh sửa theo cột nhận dạng.' : 'Các trang tính Mẫu giữ ảnh gốc. Chưa có chữ để tạo trang tính Dữ liệu.'] };
}

async function shrunkCanvas(file: File, info: ImageInfo, flatten: boolean): Promise<HTMLCanvasElement> {
  checkSourceImageSize(info.width, info.height);
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('Không đọc được ảnh. Hãy kiểm tra định dạng và dữ liệu tệp.'); });
  try {
    const { width, height } = fittedImageSize(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Không khởi tạo được bộ xử lý ảnh.');
    if (flatten) { context.fillStyle = '#fff'; context.fillRect(0, 0, width, height); }
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    return canvas;
  } finally { bitmap.close(); }
}

function sourceCanvases(file: File, info: ImageInfo | null, options: ConversionOptions, flatten: boolean, warnings: string[], keepTiming?: (frame: FrameTiming) => void) {
  const scale = info ? fittedImageSize(info.width, info.height).scale : 1;
  const large = info && scale < 1 && ['jpg', 'png', 'webp', 'bmp', 'avif'].includes(imageSourceFormat(file.name));
  return sourceImages(file, options, flatten, warnings, keepTiming, large ? async () => ({ canvas: await shrunkCanvas(file, info, flatten), scale }) : undefined);
}

export function imagePageScale(width: number, height: number, scale: number, resolutions: (number | undefined)[] = [], index = 0) {
  const dpi = ((resolutions.length > 1 ? resolutions[index] : resolutions[0]) ?? DEFAULT_IMAGE_DPI) * scale;
  return { dpi, pointsPerPixel: Math.min(POINTS_PER_INCH / dpi, MAX_PAGE_POINTS / Math.max(width, height)) };
}

export async function convertMediaFile(file: File, target: string, options: ConversionOptions = {}): Promise<ConversionResult> {
  checkConversionAbort(options);
  if (!mediaConversionTargets(file.name).some((entry) => entry.id === target)) throw new Error('Không hỗ trợ phép chuyển đổi này.');
  if (!file.size || file.size > MAX_BYTES) throw new Error('Tệp phải có dữ liệu và không lớn hơn 100 MB.');
  const title = conversionBaseName(file.name);
  const pages: MediaPage[] = [];
  let originalPdf: ArrayBuffer | undefined;
  const ocrPages = new Set<number>();
  const warnings: string[] = [];
  const imageTarget = IMAGE_OUTPUT_EXTENSIONS.includes(target);
  const editableSlides = target === 'pptx' && options.fidelity === 'editable';
  const pageReference = (target === 'html' || target === 'xlsx') && options.fidelity !== 'editable';
  const layout = ((target === 'pptx' || target === 'docx') && options.fidelity !== 'editable') || pageReference;
  const textNeeded = !imageTarget && (!layout || pageReference) && !editableSlides;
  const slides: PictureSlide[] = [];
  let timing: FrameTiming | undefined;
  const maxBytes = BLOB_TARGETS.includes(target) ? MAX_BLOB_OUTPUT_BYTES : MAX_MEMORY_OUTPUT_BYTES;
  const pace = conversionPacer(options);
  if (/\.pdf$/i.test(file.name)) {
    await import('../editors/pdf/pdfRender');
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const { browserPdfjsAssetOptions } = await import('../editors/pdf/pdfjsAssets');
    const source = new Uint8Array(await file.arrayBuffer());
    if (target === 'pdf') originalPdf = source.slice().buffer;
    const task = getDocument({ data: source, fontExtraProperties: true, ...browserPdfjsAssetOptions() });
    const cancel = () => { void task.destroy(); };
    options.signal?.addEventListener('abort', cancel, { once: true });
    try {
      const doc = await task.promise;
      if (target === 'pdf') {
        const { info } = await doc.getMetadata() as { info: { IsAcroFormPresent?: boolean; IsXFAPresent?: boolean; IsSignaturesPresent?: boolean } };
        if (options.ocr === false || info.IsAcroFormPresent || info.IsXFAPresent || info.IsSignaturesPresent) {
          checkConversionAbort(options);
          return { files: [{ name: `${title}.pdf`, blob: file }], warnings: options.ocr !== false ? ['PDF có biểu mẫu hoặc chữ ký. Đã giữ nguyên tệp gốc cùng các trường, giá trị và chữ ký hiện có.'] : [] };
        }
      }
      let totalBytes = 0;
      for (let index = 1; index <= doc.numPages; index++) {
        await pace();
        if (index % PAGES_BETWEEN_CLEANUPS === 0) await doc.cleanup();
        options.onProgress?.(`Đang chuyển trang ${index}/${doc.numPages}…`);
        let page: MediaPage;
        if (!textNeeded && !editableSlides) {
          const { width, height } = (await doc.getPage(index)).getViewport({ scale: 1 });
          page = { width, height, lines: [] };
        } else {
          page = await readPdfLines(doc, index, textNeeded || editableSlides, options.ocr !== false || target === 'docx', { pictures: ['docx', 'html'].includes(target) && !pageReference, weights: editableSlides, options });
          totalBytes += (page.pictures ?? []).reduce((sum, picture) => sum + picture.blob.size, 0);
          checkOutputBytes(totalBytes, maxBytes);
        }
        const needsOcr = textNeeded && shouldOcrPdfPage(page) && options.ocr !== false;
        if (target === 'pdf' && page.hasAnnotations && needsOcr) {
          warnings.push(`Trang ${index} có chú thích hoặc liên kết. Đã giữ nguyên trang gốc khi tạo PDF.`);
          pages.push(page);
          continue;
        }
        if (editableSlides) {
          const slide = await editablePdfSlide(doc, index, page, options, warnings);
          totalBytes += slide.background.size;
          checkOutputBytes(totalBytes, maxBytes);
          slides.push(slide);
          continue;
        }
        if (imageTarget || layout || needsOcr || (target === 'docx' && shouldOcrPdfPage(page))) {
          page.image = await renderPdfPage(doc, index, imageTarget ? target : 'png', options, imageTarget ? Infinity : layout ? LAYOUT_MAX_EDGE : OCR_MAX_EDGE);
          totalBytes += page.image.size;
          checkOutputBytes(totalBytes, maxBytes);
        }
        if (needsOcr && page.image) {
          await mediaExportOcr(page, options, warnings, pageReference || target === 'docx');
          ocrPages.add(index - 1);
        }
        if (page.fields?.length) page.lines = includeWidgetValues(page.lines, page.fields.map((field) => field.line));
        pages.push(page);
      }
    } finally {
      options.signal?.removeEventListener('abort', cancel);
      await task.destroy();
    }
  } else {
    options.onProgress?.('Đang đọc ảnh…');
    const sourceFormat = imageSourceFormat(file.name);
    if (sourceFormat === target) {
      const copy = await validatedImageCopy(file, target, options);
      checkConversionAbort(options);
      return { files: [{ name: `${title}.${target}`, blob: copy }], warnings: [] };
    }
    if (['svg', 'svgz'].includes(sourceFormat) && ['svg', 'svgz'].includes(target)) {
      const svg = sourceFormat === 'svgz' ? await svgzImage(file, options) : file;
      const original = await validatedImageCopy(new File([svg], 'source.svg'), 'svg', options);
      const blob = target === 'svgz' ? await compressedSvg(original) : original;
      return { files: [{ name: `${title}.${target}`, blob }], warnings: [] };
    }
    if (sourceFormat === 'heic' && target === 'heif') {
      const original = await validatedImageCopy(file, sourceFormat, options);
      return { files: [{ name: `${title}.heif`, blob: original.slice(0, original.size, 'image/heif') }], warnings: [] };
    }
    if (sourceFormat === 'jpg' && target === 'jfif' && await hasJfifHeader(file)) {
      return { files: [{ name: `${title}.jfif`, blob: file.slice(0, file.size, 'image/jpeg') }], warnings: [] };
    }
    const info = readImageInfo(new Uint8Array(await file.arrayBuffer()));
    const signature = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    const embedded = target === 'pdf' && info && signature[0] === 0xff && signature[1] === 0xd8 && [1, 3].includes(info.components) ? { image: file.slice(0, file.size, 'image/jpeg'), orientation: info.orientation } : null;
    let totalBytes = 0;
    const shrunk: { width: number; height: number }[] = [];
    for await (const { canvas, scale } of sourceCanvases(file, info, options, target === 'jpg' || target === 'jfif' || editableSlides, warnings, target === 'gif' ? frame => { timing = frame; } : undefined)) {
      try {
        checkConversionAbort(options);
        options.onProgress?.(`Đang chuyển trang ${(editableSlides ? slides : pages).length + 1}…`);
        const { dpi, pointsPerPixel } = imagePageScale(canvas.width, canvas.height, scale, info?.resolutions, (editableSlides ? slides : pages).length);
        if (scale < 1 && !embedded) shrunk.push({ width: canvas.width, height: canvas.height });
        if (editableSlides) {
          const segments = options.ocr === false ? [] : await ocrSegments(await canvasBlob(canvas, 'png'), canvas, options, warnings);
          const slide = await finishEditableSlide(canvas, canvas.width * pointsPerPixel, canvas.height * pointsPerPixel, 1 / pointsPerPixel, segments);
          totalBytes += slide.background.size;
          slides.push(slide);
        } else {
          const image = embedded && options.ocr === false ? embedded.image : await canvasBlob(canvas, imageTarget ? target : 'png', options, timing, dpi);
          totalBytes += image.size;
          const page: MediaPage = { width: canvas.width * pointsPerPixel, height: canvas.height * pointsPerPixel, lines: [], image };
          if (textNeeded && options.ocr !== false) await mediaExportOcr(page, options, warnings, pageReference || target === 'pdf' || target === 'docx');
          if (embedded) Object.assign(page, embedded);
          pages.push(page);
        }
        checkOutputBytes(totalBytes, maxBytes);
      } finally { canvas.width = canvas.height = 0; }
    }
    if ((editableSlides ? slides : pages).length > 1 && shrunk.length) warnings.push(`Đã thu nhỏ ${shrunk.length} trang hoặc khung hình quá lớn trong ảnh.`);
    else if (shrunk.length) warnings.push(`Ảnh quá lớn đã được thu nhỏ còn ${shrunk[0].width} × ${shrunk[0].height} px.`);
  }
  checkConversionAbort(options);
  let result: ConversionResult;
  if (editableSlides) result = await buildEditableSlidesResult(slides, title, options);
  else if (target === 'tiff') result = { files: [{ name: `${title}.tiff`, blob: await joinEncodedTiffPages(pages.map((page) => page.image!), options) }], warnings: [] };
  else if (target === 'gif' && timing) result = { files: [{ name: `${title}.gif`, blob: new Blob(pages.map(page => page.image!), { type: 'image/gif' }) }], warnings: [] };
  else if (imageTarget) result = { files: pages.map((page, index) => ({ name: mediaPageName(title, target, index, pages.length), blob: page.image! })), warnings: [] };
  else if (layout) result = await buildMediaLayoutResult(pages, target, title, options);
  else if (target === 'pdf') result = await buildSearchableMediaPdf(pages, title, originalPdf, ocrPages, options);
  else result = await buildMediaTextResult(pages, target, title, options);
  checkConversionAbort(options);
  return { ...result, warnings: [...new Set([...warnings, ...result.warnings])] };
}

async function mediaExportOcr(page: MediaPage, options: ConversionOptions, warnings: string[], keepImage: boolean) {
  try { await applyOcr(page, options, warnings); }
  catch (error) {
    checkConversionAbort(options);
    if (!keepImage || (error instanceof Error && error.name === 'AbortError')) throw error;
    warnings.push('Chưa nhận dạng được chữ trên một số trang. Ảnh gốc của các trang này vẫn có trong kết quả.');
  }
}

export async function extractPdfPageText(doc: PDFDocumentProxy, number: number, options: ConversionOptions & { forceOcr?: boolean } = {}): Promise<{ text: string; warnings: string[]; usedOcr: boolean }> {
  checkConversionAbort(options);
  const page = await readPdfLines(doc, number);
  checkConversionAbort(options);
  const warnings: string[] = [];
  const usedOcr = options.ocr !== false && (options.forceOcr === true || shouldOcrPdfPage(page));
  if (usedOcr) {
    options.onProgress?.('Đang dựng ảnh trang để nhận dạng chữ…');
    page.image = await renderPdfPage(doc, number, 'png', options);
    await applyOcr(page, options, warnings);
  }
  checkConversionAbort(options);
  return { text: pageText(page), warnings, usedOcr };
}

export async function applyOcr(page: MediaPage, options: ConversionOptions & { forceOcr?: boolean }, warnings: string[]) {
  const { recognizeImage } = await import('./conversionOcr');
  const recognized = await recognizeImage(page.image!, { ...options, keepImage: true });
  const scaleX = page.width / recognized.width;
  const scaleY = page.height / recognized.height;
  const lines = recognized.lines.flatMap((line) => line.words?.length ? line.words : [line]).map((line) => ({ text: cleanPdfText(line.text), x: line.bbox.x0 * scaleX, y: line.bbox.y0 * scaleY, width: (line.bbox.x1 - line.bbox.x0) * scaleX, height: (line.bbox.y1 - line.bbox.y0) * scaleY, confidence: line.confidence })).filter((line) => line.text.trim());
  const native = options.forceOcr && lines.length ? [] : page.lines;
  page.ocrLines = lines.filter(line => !native.some(original => {
    const overlapX = Math.min(original.x + original.width, line.x + line.width) - Math.max(original.x, line.x);
    const overlapY = Math.min(original.y + original.height, line.y + line.height) - Math.max(original.y, line.y);
    return overlapX > Math.min(original.width, line.width) * 0.5 && overlapY > Math.min(original.height, line.height) * 0.4;
  }));
  page.lines = [...native, ...page.ocrLines];
  page.ocrAngle = recognized.angle;
  if (recognized.image) applyScannedRules(page, recognized.image);
  addOcrWarnings(recognized, warnings);
}

function addOcrWarnings(recognized: OcrPage, warnings: string[]) {
  warnings.push('Đã dùng OCR. Hãy đối chiếu chữ, dấu tiếng Việt và số liệu với bản gốc trước khi sử dụng.');
  if (recognized.fallbackReason) warnings.push(`Chưa dùng được bộ đọc chữ tiếng Việt (${recognized.fallbackReason}), đã chuyển sang bộ OCR cơ bản nên độ chính xác thấp hơn.`);
  const turn = Math.round((recognized.angle ?? 0) / 90) % 4;
  if (turn) warnings.push(`Trang ${turn === 2 ? 'bị lật ngược' : 'bị xoay ngang'} đã được tự xoay lại trước khi nhận dạng.`);
  if (recognized.confidence < 70) warnings.push(`Độ tin cậy OCR thấp (${Math.round(recognized.confidence)}%). Nên dùng ảnh rõ hơn và kiểm tra lại nội dung nhận dạng.`);
}

async function ocrSegments(image: Blob, canvas: HTMLCanvasElement, options: ConversionOptions, warnings: string[]): Promise<TextSegment[]> {
  const [{ recognizeImage }, { segmentsFromOcr }] = await Promise.all([import('./conversionOcr'), import('./slideTextPaint')]);
  const recognized = await recognizeImage(image, options);
  addOcrWarnings(recognized, warnings);
  const scaleX = canvas.width / recognized.width;
  const scaleY = canvas.height / recognized.height;
  const scaleBox = (box: OcrPage['lines'][number]['bbox']) => ({ x0: box.x0 * scaleX, y0: box.y0 * scaleY, x1: box.x1 * scaleX, y1: box.y1 * scaleY });
  return segmentsFromOcr(recognized.lines.map((line) => ({ ...line, bbox: scaleBox(line.bbox), words: line.words.map((word) => ({ ...word, bbox: scaleBox(word.bbox) })) })));
}

async function slideBackground(canvas: HTMLCanvasElement): Promise<Blob> {
  const png = await canvasBlob(canvas, 'png');
  const jpeg = await canvasBlob(canvas, 'jpg');
  return png.size <= jpeg.size * 1.5 ? png : jpeg;
}

async function finishEditableSlide(canvas: HTMLCanvasElement, width: number, height: number, scale: number, segments: TextSegment[]): Promise<PictureSlide> {
  const { paintAndErase } = await import('./slideTextPaint');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Không khởi tạo được bộ xử lý ảnh.');
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  const measure = (text: string, fontPx: number, bold: boolean) => {
    context.font = `${bold ? 'bold ' : ''}${fontPx}px Arial, Helvetica, sans-serif`;
    return context.measureText(text).width;
  };
  const extent = (text: string, bold: boolean) => {
    context.font = `${bold ? 'bold ' : ''}100px Arial, Helvetica, sans-serif`;
    const box = context.measureText(text);
    return Number.isFinite(box.actualBoundingBoxAscent) ? { ascent: box.actualBoundingBoxAscent / 100, descent: box.actualBoundingBoxDescent / 100 } : null;
  };
  const lines = paintAndErase({ data: pixels.data, width: pixels.width, height: pixels.height }, segments, measure, extent);
  context.putImageData(pixels, 0, 0);
  return { width, height, scale, background: await slideBackground(canvas), lines };
}

async function editablePdfSlide(doc: PDFDocumentProxy, number: number, page: MediaPage, options: ConversionOptions, warnings: string[]): Promise<PictureSlide> {
  const { canvas, scale } = await renderPdfCanvas(doc, number, OCR_MAX_EDGE, options);
  try {
    let segments: TextSegment[] = [];
    if (page.scanned && options.ocr !== false) {
      page.image = await canvasBlob(canvas, 'png');
      await mediaExportOcr(page, options, warnings, true);
    }
    if (page.lines.length) segments = (await import('./slideTextPaint')).segmentsFromTextItems(page.lines.filter((line) => !line.rotated), scale);
    else if (options.ocr !== false) {
      options.onProgress?.(`Đang nhận dạng chữ trang ${number}…`);
      segments = await ocrSegments(await canvasBlob(canvas, 'png'), canvas, options, warnings);
    }
    checkConversionAbort(options);
    return await finishEditableSlide(canvas, page.width, page.height, scale, segments);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function buildEditableSlidesResult(slides: PictureSlide[], title: string, options: ConversionOptions): Promise<ConversionResult> {
  if (!slides.length) throw new Error('Không có trang nào để dựng slide.');
  const [{ default: PptxGenJS }, { fillEditableDeck }] = await Promise.all([import('pptxgenjs'), import('./editableSlidesDeck')]);
  const slots = pictureSlots();
  const deck = fillEditableDeck(new PptxGenJS(), slides.map((slide) => ({ ...slide, background: slots.dataUrl(slide.background) })), title);
  const blob = await slots.fill(await deck.write({ outputType: 'blob' }) as Blob, options);
  const warnings = ['Chữ được đặt lại đúng vị trí trên nền trang gốc và sửa được trong PowerPoint. Phông chữ thay bằng Arial nên độ rộng chữ có thể lệch nhẹ so với bản gốc.'];
  if (slides.some((slide) => !slide.lines.length)) warnings.push('Một số trang không có chữ nhận dạng được nên giữ nguyên dạng ảnh.');
  return { files: [{ name: `${title}.pptx`, blob }], warnings };
}

async function buildSearchableMediaPdf(pages: MediaPage[], title: string, originalPdf: ArrayBuffer | undefined, ocrPages: Set<number>, options: ConversionOptions): Promise<ConversionResult> {
  const layerNote = 'Ảnh từng trang được giữ nguyên. Chữ nhận dạng nằm ở lớp ẩn để tìm kiếm và sao chép.';
  if (originalPdf) {
    const layers = [...ocrPages].filter((index) => pages[index].ocrLines?.length && pages[index].transform).map((index) => ({ pageIndex: index, transform: pages[index].transform!, lines: pages[index].ocrLines! }));
    if (!layers.length) return { files: [{ name: `${title}.pdf`, blob: new Blob([originalPdf], { type: 'application/pdf' }) }], warnings: [] };
    const bytes = await (await import('./pdfSearchableLayer')).addSearchableLayer(originalPdf, layers);
    checkConversionAbort(options);
    return { files: [{ name: `${title}.pdf`, blob: new Blob([bytes as BlobPart], { type: 'application/pdf' }) }], warnings: [layerNote] };
  }
  const { buildPdf } = await import('./docPageFormats');
  const { basePage } = await import('./storage');
  const blob = await buildPdf({
    title,
    page: basePage(),
    pages: pages.map((page) => ({ blob: page.image!, mime: page.image!.type, orientation: page.orientation, cssWidth: page.width / 0.75, cssHeight: page.height / 0.75, pixelWidth: page.width / 0.75, pixelHeight: page.height / 0.75 })),
    runs: pages.flatMap((page, index) => page.lines.map((line) => ({ page: index, text: line.text, x: line.x / 0.75, y: line.y / 0.75, w: line.width / 0.75, h: line.height / 0.75 }))),
    links: [],
  }, options);
  return { files: [{ name: `${title}.pdf`, blob }], warnings: [pages.some((page) => page.lines.length) ? layerNote : 'PDF chỉ chứa ảnh; không có lớp chữ tìm kiếm.'] };
}
