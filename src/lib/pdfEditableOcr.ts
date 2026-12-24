import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { ConversionOptions } from './conversionTypes';
import { MAX_MEMORY_OUTPUT_BYTES } from './conversionLimits';
import { checkConversionAbort } from './conversionTypes';
import type { MediaPage } from './mediaConversion';
import type { EditablePdfPageInput } from './pdfOcrTypes';
import { prepareEditableBackground } from './ocr/editableBackground';

const MIN_EDITABLE_CONFIDENCE = 60;
const MIN_SHORT_CONFIDENCE = 85;

export function isReliableOcrLine(line: { text: string; confidence?: number }): boolean {
  if (line.confidence === undefined) return true;
  const characters = line.text.replace(/[^\p{L}\p{N}]/gu, '').length;
  if (!characters) return false;
  return line.confidence >= (characters < 3 ? MIN_SHORT_CONFIDENCE : MIN_EDITABLE_CONFIDENCE);
}

export async function prepareEditablePdfPage(page: MediaPage, pageIndex: number, options: ConversionOptions = {}): Promise<{ page: EditablePdfPageInput; warnings: string[] }> {
  checkConversionAbort(options);
  if (!page.image) throw new Error('Thiếu ảnh nền trang PDF để tạo chữ chỉnh sửa được.');
  const url = URL.createObjectURL(page.image);
  const image = new Image();
  image.src = url;
  const canvas = document.createElement('canvas');
  try {
    await image.decode();
    checkConversionAbort(options);
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Không tạo được nền trang PDF.');
    context.drawImage(image, 0, 0);
    const source = context.getImageData(0, 0, canvas.width, canvas.height);
    const scaleX = canvas.width / page.width;
    const scaleY = canvas.height / page.height;
    const reliable = page.lines.filter(isReliableOcrLine);
    const result = prepareEditableBackground(source, reliable.map((line) => ({
      text: line.text, confidence: 100,
      bbox: { x0: line.x * scaleX, y0: line.y * scaleY, x1: (line.x + line.width) * scaleX, y1: (line.y + line.height) * scaleY },
    })), page.width, page.height);
    const { matchOcrAppearance } = await import('./pdfOcrAppearance');
    await matchOcrAppearance(canvas, result.lines, page.width, page.height);
    checkConversionAbort(options);
    context.putImageData(new ImageData(new Uint8ClampedArray(result.pixels), canvas.width, canvas.height), 0, 0);
    const background = await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Không lưu được nền trang PDF.')), 'image/png'));
    checkConversionAbort(options);
    const warnings = reliable.length < page.lines.length ? [...result.warnings, 'Những vùng chữ nhận dạng chưa chắc chắn được giữ nguyên dạng ảnh.'] : result.warnings;
    return { page: { pageIndex, width: page.width, height: page.height, lines: result.lines, background: new Uint8Array(await background.arrayBuffer()) }, warnings };
  } finally {
    image.src = '';
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0;
  }
}

export async function createEditablePdfFromDocument(doc: PDFDocumentProxy, source: ArrayBuffer, options: ConversionOptions & { pageNumbers?: number[]; forceOcr?: boolean } = {}): Promise<{ bytes: Uint8Array; pages: number; warnings: string[] }> {
  const { readPdfLines, renderPdfPage, applyOcr, hasHiddenTextLayer, shouldOcrPdfPage } = await import('./mediaConversion');
  const { findUprightAngle, signedAngle, turnPage } = await import('./ocr/uprightPage');
  const { buildEditablePdf, readEditablePdfPages } = await import('./pdfOcrDocument');
  checkConversionAbort(options);
  const existing = new Set((await readEditablePdfPages(source)).map((page) => page.pageIndex));
  const numbers = options.pageNumbers ?? Array.from({ length: doc.numPages }, (_, index) => index + 1);
  if (!numbers.length || numbers.some((number) => !Number.isInteger(number) || number < 1 || number > doc.numPages)) throw new Error('Chọn ít nhất một trang hợp lệ để OCR.');
  const pages: EditablePdfPageInput[] = [];
  let backgroundBytes = 0;
  const warnings = new Set<string>();
  for (const number of [...new Set(numbers)]) {
    checkConversionAbort(options);
    if (existing.has(number - 1) && !options.forceOcr) continue;
    const onProgress = (message: string) => options.onProgress?.(`Trang ${number}/${doc.numPages} · ${message}`);
    const pageOptions = { ...options, onProgress };
    onProgress('Đang dựng ảnh trang để nhận dạng chữ…');
    const page = await readPdfLines(doc, number);
    page.image = await renderPdfPage(doc, number, 'png', pageOptions);
    const isHiddenText = page.lines.length > 0 && await hasHiddenTextLayer(doc, number);
    if (options.forceOcr || isHiddenText || shouldOcrPdfPage(page)) {
      const messages: string[] = [];
      try {
        const angle = await findUprightAngle(page.image);
        await turnPage(page, angle);
        await applyOcr(page, { ...pageOptions, forceOcr: options.forceOcr || isHiddenText || angle !== 0 }, messages);
        const turn = signedAngle(Math.round((page.ocrAngle ?? 0) / 90) * 90);
        if (page.ocrLines?.length) await turnPage(page, turn);
        if (angle) messages.push(`Trang ${number} bị nghiêng hoặc xoay đã được chỉnh thẳng để chữ khớp vị trí.`);
      } catch (error) {
        checkConversionAbort(options);
        if (error instanceof Error && error.name === 'AbortError') throw error;
        warnings.add(`Trang ${number}: ${error instanceof Error ? error.message : 'Không nhận dạng được chữ.'} Trang gốc được giữ nguyên.`);
        continue;
      }
      messages.forEach((message) => warnings.add(message));
      if (page.lines.length && !page.ocrLines?.length) {
        warnings.add(`Trang ${number}: không nhận dạng thêm được chữ trong ảnh. Trang gốc được giữ nguyên.`);
        continue;
      }
    }
    page.lines = page.lines.filter((line) => !line.rotated);
    if (!page.lines.length) {
      warnings.add(`Trang ${number}: không nhận dạng được chữ. Trang gốc được giữ nguyên.`);
      continue;
    }
    onProgress('Đang tạo chữ PDF chỉnh sửa được và giữ nền trang…');
    const prepared = await prepareEditablePdfPage(page, number - 1, pageOptions);
    prepared.warnings.forEach((message) => warnings.add(message));
    if (!prepared.page.lines.length) continue;
    backgroundBytes += prepared.page.background.byteLength;
    if (backgroundBytes > MAX_MEMORY_OUTPUT_BYTES) throw new Error('Kết quả OCR vượt 200 MB. Hãy nhận dạng từng phần nhỏ hơn.');
    pages.push(prepared.page);
    if ((await (await doc.getPage(number)).getAnnotations()).length) warnings.add(`Trang ${number}: liên kết, ghi chú và ô biểu mẫu đã thành ảnh nền nên không còn bấm hoặc điền được. Bấm Hoàn tác để lấy lại trang gốc.`);
  }
  checkConversionAbort(options);
  if (!pages.length) return { bytes: new Uint8Array(source), pages: 0, warnings: [...warnings] };
  options.onProgress?.('Đang lưu lớp chữ chỉnh sửa được vào PDF…');
  const bytes = await buildEditablePdf(source, pages);
  checkConversionAbort(options);
  return { bytes, pages: pages.length, warnings: [...warnings] };
}
