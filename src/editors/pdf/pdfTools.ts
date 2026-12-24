import * as pdfLib from 'pdf-lib';
import { PDFDict, PDFDocument, PDFHexString, PDFImage, PDFName, PDFNumber, PDFObject, PDFObjectCopier, PDFPage, PDFPageLeaf, PDFString, StandardFonts, degrees, rgb } from 'pdf-lib';
import JSZip from 'jszip';
import { jpegOrientation } from './jpegOrientation';
import { copyOutline } from './pdfOutline';
import {
  PdfToolError, appendForm, appendTags, copyDestinations, dropStructureDestinations, hasFormFields, hasPageLabels, hideDroppedLinks, isSigned, pointsToDroppedPage, pruneForm,
  readDestinations, readPageLabels, reversibleEdits, separateDestinations, separateForm, shiftPageLabels, unsupportedStructure, resolveDestinationPages, writePageLabels,
} from './pdfStructure';
import { writeXmp, type XmpChanges } from './pdfXmp';
import { isEncryptedPdfError, isolatePageContent, ENCRYPTED_PDF_MESSAGE } from '../../lib/pdfLibPages';

export { PdfToolError };

export const isPdfToolError = (error: unknown): error is PdfToolError =>
  error instanceof Error && error.name === 'PdfToolError';

export type PdfToolOptions = { keepAttributes?: boolean };
export type Box = { x: number; y: number; width: number; height: number };
export type Margins = { top: number; right: number; bottom: number; left: number };
export type PageRange = { label: string; pages: number[] };
export type SignatureAnchor = 'bottom-right' | 'bottom-center' | 'bottom-left' | 'top-right' | 'top-left' | 'center';
export type DrawPlacement = { x: number; y: number; width: number; height: number; rotate: number };
export type RasterPage = { bytes: Uint8Array; format: 'png' | 'jpeg'; width: number; height: number };

const MIN_PAGE_SIZE_PT = 36;
const SIGNATURE_MARGIN_RATIO = 0.05;
const SIGNATURE_MAX_HEIGHT_RATIO = 0.4;

export const MM_TO_PT = 72 / 25.4;

export async function loadPdf(bytes: Uint8Array, options: PdfToolOptions = {}): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: !options.keepAttributes });
  } catch (error) {
    if (isEncryptedPdfError(error)) throw new PdfToolError(ENCRYPTED_PDF_MESSAGE);
    throw new PdfToolError('Không đọc được cấu trúc tệp PDF này.');
  }
}

function infoText(doc: PDFDocument, key: string): string {
  const info = doc.context.lookup(doc.context.trailerInfo.Info);
  const value = info instanceof PDFDict ? info.lookup(PDFName.of(key)) : undefined;
  if (!(value instanceof PDFString) && !(value instanceof PDFHexString)) return '';
  const bytes = value.asBytes();
  return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? new TextDecoder().decode(bytes) : value.decodeText();
}

function normalizedBox({ x, y, width, height }: Box): Box {
  return { x: Math.min(x, x + width), y: Math.min(y, y + height), width: Math.abs(width), height: Math.abs(height) };
}

export function visibleBox(page: PDFPage): Box {
  const media = normalizedBox(page.getMediaBox());
  const crop = normalizedBox(page.getCropBox());
  const x = Math.max(media.x, crop.x);
  const y = Math.max(media.y, crop.y);
  const width = Math.min(media.x + media.width, crop.x + crop.width) - x;
  const height = Math.min(media.y + media.height, crop.y + crop.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : media;
}

function pageUnit(page: PDFPage | undefined): number {
  const unit = page?.node.lookup(PDFName.of('UserUnit'));
  return unit instanceof PDFNumber && unit.asNumber() > 0 ? unit.asNumber() : 1;
}

function copyAttributes(source: PDFDocument, target: PDFDocument) {
  const title = infoText(source, 'Title');
  const author = infoText(source, 'Author');
  const subject = infoText(source, 'Subject');
  const keywords = infoText(source, 'Keywords');
  const creator = infoText(source, 'Creator');
  if (title) target.setTitle(title);
  if (author) target.setAuthor(author);
  if (subject) target.setSubject(subject);
  if (keywords) target.setKeywords(keywords.split(/\s+/).filter(Boolean));
  if (creator) target.setCreator(creator);
}

async function createDerived(source: PDFDocument | null, options: PdfToolOptions) {
  const target = await PDFDocument.create({ updateMetadata: !options.keepAttributes });
  if (source && options.keepAttributes) copyAttributes(source, target);
  return target;
}

export function normalizeRotation(angle: number): 0 | 90 | 180 | 270 {
  const value = (((Math.round(angle / 90) * 90) % 360) + 360) % 360;
  return value as 0 | 90 | 180 | 270;
}

export function parsePageRanges(input: string, pageCount: number): PageRange[] {
  const parts = input.split(/[,;]/).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) throw new PdfToolError('Nhập ít nhất một trang hoặc dải trang, ví dụ 1-2, 3.');
  return parts.map((part) => {
    const match = /^(\d+)\s*(?:[-–—]\s*(\d+))?$/.exec(part);
    const start = match ? Number(match[1]) : NaN;
    const end = match?.[2] ? Number(match[2]) : start;
    if (!match || start < 1 || end < start || end > pageCount) {
      throw new PdfToolError(`Dải trang "${part}" không hợp lệ (tệp có ${pageCount} trang).`);
    }
    const pages = Array.from({ length: end - start + 1 }, (_, i) => start - 1 + i);
    return { label: start === end ? `${start}` : `${start}-${end}`, pages };
  });
}

function appendPdfPages(source: PDFDocument, target: PDFDocument, indices: number[], copier = PDFObjectCopier.for(source.context, target.context)) {
  for (const index of indices) {
    const page = source.getPage(index);
    const ref = copier.copy(page.ref);
    const leaf = target.context.lookup(ref);
    if (!(leaf instanceof PDFPageLeaf)) throw new PdfToolError('Không đọc được cấu trúc trang PDF.');
    const added = target.addPage(PDFPage.of(leaf, ref, target));
    added.setRotation(page.getRotation());
    const crop = page.getCropBox();
    added.setCropBox(crop.x, crop.y, crop.width, crop.height);
  }
}

const portablePdfKeys = new Set(['Type', 'Pages', 'Info', 'Lang', 'Version', 'Metadata', 'ViewerPreferences', 'PageMode', 'PageLayout', 'OutputIntents']);

const pageBoundKeys = new Set(['StructTreeRoot', 'MarkInfo', 'Outlines', 'AcroForm', 'Names', 'Dests', 'PageLabels', 'OpenAction']);

function checkPdfStructure(doc: PDFDocument, merging: boolean) {
  const names = doc.catalog.keys().map((key) => key.decodeText());
  const unsupported = names.find((name) => !pageBoundKeys.has(name) && (!portablePdfKeys.has(name) || (merging && ['OutputIntents', 'Version'].includes(name)))) ?? unsupportedStructure(doc);
  if (unsupported) throw new PdfToolError(`Chưa thể giữ nguyên thành phần PDF /${unsupported} khi gộp hoặc tách.`);
  if (isSigned(doc)) throw new PdfToolError('Tệp PDF có chữ ký số. Gộp, tách hoặc xoá trang sẽ làm chữ ký mất hiệu lực nên tệp được giữ nguyên.');
}

export async function splitPdf(bytes: Uint8Array, ranges: PageRange[], options: PdfToolOptions = {}): Promise<Uint8Array[]> {
  const source = await loadPdf(bytes, options);
  const outputs: Uint8Array[] = [];
  const isWhole = (range: PageRange) => range.pages.length === source.getPageCount() && range.pages.every((n, i) => n === i);
  const destinations = readDestinations(source);
  const labels = hasPageLabels(source) ? readPageLabels(source) : null;
  if (!ranges.every(isWhole)) {
    checkPdfStructure(source, false);
    dropStructureDestinations(source);
    resolveDestinationPages(source, destinations);
  }
  for (const range of ranges) {
    if (isWhole(range)) {
      outputs.push(bytes);
      continue;
    }
    const target = await PDFDocument.create({ updateMetadata: false });
    const copier = PDFObjectCopier.for(source.context, target.context);
    for (const [key, value] of source.catalog.entries()) {
      const name = key.decodeText();
      if (name !== 'Type' && name !== 'Pages' && !pageBoundKeys.has(name) && (name !== 'Metadata' || options.keepAttributes)) target.catalog.set(key, copier.copy(value));
    }
    if (options.keepAttributes && source.context.trailerInfo.Info) target.context.trailerInfo.Info = copier.copy(source.context.trailerInfo.Info);
    const kept = new Set(range.pages.map((index) => source.getPage(index).ref));
    const isKept = (object: PDFObject) => !pointsToDroppedPage(source, object, kept, destinations);
    const edits = reversibleEdits();
    try {
      hideDroppedLinks(source, range.pages, isKept, edits);
      pruneForm(source, range.pages, edits);
      appendPdfPages(source, target, range.pages, copier);
      copyOutline(source, target, copier, isKept);
      copyDestinations(source, target, copier, destinations, isKept);
      if (hasFormFields(source)) target.catalog.set(PDFName.of('AcroForm'), copier.copy(source.catalog.get(PDFName.of('AcroForm'))!));
      const opening = source.catalog.get(PDFName.of('OpenAction'));
      if (opening && isKept(opening)) target.catalog.set(PDFName.of('OpenAction'), copier.copy(opening));
    } finally {
      edits.undo();
    }
    if (labels) writePageLabels(target, range.pages.map((index) => labels[index]));
    const retained = new Set(target.getPages().map(page => page.ref));
    if (target.context.enumerateIndirectObjects().some(([ref, object]) => object instanceof PDFPageLeaf && !retained.has(ref))) {
      throw new PdfToolError('Trang PDF có liên kết đến trang bị bỏ. Hãy tách các trang liên quan vào cùng một tệp.');
    }
    outputs.push(await target.save({ updateFieldAppearances: false }));
  }
  return outputs;
}

export async function mergePdfs(sources: Uint8Array[], options: PdfToolOptions = {}): Promise<{ bytes: Uint8Array; pageCount: number }> {
  if (sources.length === 0) throw new PdfToolError('Chọn ít nhất một tệp PDF để ghép.');
  const [first, ...rest] = sources;
  const target = await loadPdf(first, options);
  if (!rest.length) return { bytes: first, pageCount: target.getPageCount() };
  checkPdfStructure(target, true);
  const labels = readPageLabels(target);
  let isLabelled = hasPageLabels(target);
  for (const [index, source] of rest.entries()) {
    try {
      const doc = await loadPdf(source, { keepAttributes: true });
      checkPdfStructure(doc, true);
      const destinations = readDestinations(doc);
      resolveDestinationPages(doc, destinations);
      separateDestinations(doc, target, destinations);
      separateForm(doc, target);
      const copier = PDFObjectCopier.for(doc.context, target.context);
      const existing = target.context.largestObjectNumber;
      appendPdfPages(doc, target, doc.getPageIndices(), copier);
      appendTags(doc, target, copier, existing);
      copyOutline(doc, target, copier, () => true);
      copyDestinations(doc, target, copier, destinations, () => true);
      appendForm(doc, target, copier);
      isLabelled ||= hasPageLabels(doc);
      labels.push(...readPageLabels(doc));
    } catch (error) {
      if (isPdfToolError(error)) throw new PdfToolError(`Tệp thứ ${index + 2}: ${error.message}`);
      throw error;
    }
  }
  if (isLabelled) writePageLabels(target, labels);
  return { bytes: await target.save({ updateFieldAppearances: false }), pageCount: target.getPageCount() };
}

export async function compressPdf(bytes: Uint8Array, options: PdfToolOptions = {}) {
  const doc = await loadPdf(bytes, options);
  const saved = await doc.save({ useObjectStreams: true });
  const reduced = saved.byteLength < bytes.byteLength;
  return { bytes: reduced ? saved : bytes, before: bytes.byteLength, after: reduced ? saved.byteLength : bytes.byteLength, reduced };
}

export function marginsForRotation(margins: Margins, rotation: number): Margins {
  const { top, right, bottom, left } = margins;
  switch (normalizeRotation(rotation)) {
    case 90:
      return { left: top, right: bottom, bottom: left, top: right };
    case 180:
      return { left: right, right: left, top: bottom, bottom: top };
    case 270:
      return { right: top, left: bottom, top: left, bottom: right };
    default:
      return margins;
  }
}

export function croppedBox(box: Box, margins: Margins, rotation: number): Box {
  const m = marginsForRotation(margins, rotation);
  return { x: box.x + m.left, y: box.y + m.bottom, width: box.width - m.left - m.right, height: box.height - m.top - m.bottom };
}

export async function cropPdf(bytes: Uint8Array, margins: Margins, pageIndexes: number[] | null, options: PdfToolOptions = {}) {
  if (Object.values(margins).some((value) => !Number.isFinite(value) || value < 0)) {
    throw new PdfToolError('Lề cắt phải là số không âm.');
  }
  if (Object.values(margins).every((value) => value === 0)) throw new PdfToolError('Nhập ít nhất một lề cần cắt.');
  const doc = await loadPdf(bytes, options);
  const pages = doc.getPages();
  const targets = pageIndexes ?? pages.map((_, index) => index);
  for (const index of targets) {
    const page = pages[index];
    if (!page) throw new PdfToolError(`Không có trang ${index + 1}.`);
    const unit = pageUnit(page);
    const scaled = { top: margins.top / unit, right: margins.right / unit, bottom: margins.bottom / unit, left: margins.left / unit };
    const box = croppedBox(visibleBox(page), scaled, page.getRotation().angle);
    if (box.width * unit < MIN_PAGE_SIZE_PT || box.height * unit < MIN_PAGE_SIZE_PT) {
      throw new PdfToolError(`Lề quá lớn: trang ${index + 1} sẽ không còn nội dung.`);
    }
    page.setCropBox(box.x, box.y, box.width, box.height);
  }
  return { bytes: await doc.save(), pageCount: targets.length };
}

export function visualSize(box: Box, rotation: number) {
  return normalizeRotation(rotation) % 180 === 0
    ? { width: box.width, height: box.height }
    : { width: box.height, height: box.width };
}

export function placeSignature(visualWidth: number, visualHeight: number, imageWidth: number, imageHeight: number, anchor: SignatureAnchor, widthFraction: number) {
  let width = visualWidth * Math.min(0.9, Math.max(0.05, widthFraction));
  let height = width * (imageHeight / imageWidth);
  const maxHeight = visualHeight * SIGNATURE_MAX_HEIGHT_RATIO;
  if (height > maxHeight) {
    width *= maxHeight / height;
    height = maxHeight;
  }
  const margin = Math.min(visualWidth, visualHeight) * SIGNATURE_MARGIN_RATIO;
  const horizontal = anchor.endsWith('right') ? 'right' : anchor.endsWith('left') ? 'left' : 'center';
  const vertical = anchor.startsWith('top') ? 'top' : anchor.startsWith('bottom') ? 'bottom' : 'center';
  const u = horizontal === 'left' ? margin : horizontal === 'right' ? visualWidth - margin - width : (visualWidth - width) / 2;
  const v = vertical === 'bottom' ? margin : vertical === 'top' ? visualHeight - margin - height : (visualHeight - height) / 2;
  return { u, v, width, height };
}

export function visualRectToDraw(rect: { u: number; v: number; width: number; height: number }, box: Box, rotation: number): DrawPlacement {
  const { u, v, width, height } = rect;
  const W = box.width;
  const H = box.height;
  switch (normalizeRotation(rotation)) {
    case 90:
      return { x: box.x + W - v, y: box.y + u, width, height, rotate: 90 };
    case 180:
      return { x: box.x + W - u, y: box.y + H - v, width, height, rotate: 180 };
    case 270:
      return { x: box.x + v, y: box.y + H - u, width, height, rotate: 270 };
    default:
      return { x: box.x + u, y: box.y + v, width, height, rotate: 0 };
  }
}

export type SignatureRequest = { pageIndex: number; anchor: SignatureAnchor; widthFraction: number };

export async function stampSignature(bytes: Uint8Array, png: Uint8Array, request: SignatureRequest, options: PdfToolOptions = {}) {
  const doc = await loadPdf(bytes, options);
  const page = doc.getPages()[request.pageIndex];
  if (!page) throw new PdfToolError(`Tài liệu không có trang ${request.pageIndex + 1}.`);
  isolatePageContent(pdfLib, page);
  let image;
  try {
    image = await doc.embedPng(png);
  } catch {
    throw new PdfToolError('Không đọc được ảnh chữ ký.');
  }
  const box = visibleBox(page);
  const rotation = page.getRotation().angle;
  const visual = visualSize(box, rotation);
  const rect = placeSignature(visual.width, visual.height, image.width, image.height, request.anchor, request.widthFraction);
  const draw = visualRectToDraw(rect, box, rotation);
  page.drawImage(image, { x: draw.x, y: draw.y, width: draw.width, height: draw.height, rotate: degrees(draw.rotate) });
  return doc.save();
}

export async function imagesToPdf(pages: RasterPage[], source: Uint8Array | null, options: PdfToolOptions = {}) {
  if (pages.length === 0) throw new PdfToolError('Không có trang nào để dựng tệp PDF.');
  const origin = source && options.keepAttributes ? await loadPdf(source, options) : null;
  const target = await createDerived(origin, options);
  for (const raster of pages) {
    const image = raster.format === 'png' ? await target.embedPng(raster.bytes) : await target.embedJpg(raster.bytes);
    const page = target.addPage([raster.width, raster.height]);
    page.drawImage(image, { x: 0, y: 0, width: raster.width, height: raster.height });
  }
  return target.save();
}

export async function zipFiles(files: { name: string; bytes: Uint8Array | string }[]): Promise<Uint8Array> {
  const zip = new JSZip();
  const used = new Set<string>();
  for (const file of files) {
    const dot = file.name.lastIndexOf('.');
    const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
    const extension = dot > 0 ? file.name.slice(dot) : '';
    let name = file.name;
    for (let copy = 2; used.has(name.toLowerCase()); copy += 1) name = `${stem} (${copy})${extension}`;
    used.add(name.toLowerCase());
    zip.file(name, file.bytes);
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

function requirePages(doc: PDFDocument, pageIndexes: number[] | null) {
  const count = doc.getPageCount();
  const targets = pageIndexes ?? doc.getPageIndices();
  for (const index of targets) {
    if (!Number.isInteger(index) || index < 0 || index >= count) throw new PdfToolError(`Không có trang ${index + 1}.`);
  }
  return targets;
}

export async function rotatePages(bytes: Uint8Array, angle: number, pageIndexes: number[] | null, options: PdfToolOptions = {}) {
  const doc = await loadPdf(bytes, options);
  const targets = requirePages(doc, pageIndexes);
  const pages = doc.getPages();
  for (const index of targets) {
    const page = pages[index];
    page.setRotation(degrees(normalizeRotation(page.getRotation().angle + angle)));
  }
  return { bytes: await doc.save(), pageCount: targets.length };
}

export async function deletePages(bytes: Uint8Array, pageIndexes: number[], options: PdfToolOptions = {}) {
  const doc = await loadPdf(bytes, options);
  const removed = new Set(requirePages(doc, pageIndexes));
  if (removed.size === 0) throw new PdfToolError('Chọn ít nhất một trang cần xoá.');
  const kept = doc.getPageIndices().filter((index) => !removed.has(index));
  if (kept.length === 0) throw new PdfToolError('Không thể xoá hết các trang. Tài liệu cần giữ lại ít nhất một trang.');
  const [result] = await splitPdf(bytes, [{ label: 'kept', pages: kept }], options);
  return { bytes: result, removed: removed.size, pageCount: kept.length };
}

function referenceSize(doc: PDFDocument, index: number) {
  const pages = doc.getPages();
  const page = pages[Math.min(Math.max(index, 0), pages.length - 1)];
  if (!page) return { width: 595.28, height: 841.89, unit: 1 };
  return { ...visualSize(visibleBox(page), page.getRotation().angle), unit: pageUnit(page) };
}

function insertMatchingPage(doc: PDFDocument, insertAt: number, size: ReturnType<typeof referenceSize>) {
  shiftPageLabels(doc, insertAt);
  const page = doc.insertPage(insertAt, [size.width, size.height]);
  page.setRotation(degrees(0));
  page.setCropBox(0, 0, size.width, size.height);
  if (size.unit !== 1) page.node.set(PDFName.of('UserUnit'), PDFNumber.of(size.unit));
  return page;
}

const A4_PAGE_PT: [number, number] = [595.28, 841.89];

export async function createBlankPdf() {
  const doc = await PDFDocument.create();
  doc.addPage(A4_PAGE_PT);
  return { bytes: await doc.save(), pageCount: doc.getPageCount() };
}

export async function insertBlankPage(bytes: Uint8Array, afterIndex: number, options: PdfToolOptions = {}) {
  const doc = await loadPdf(bytes, options);
  const insertAt = Math.min(Math.max(afterIndex + 1, 0), doc.getPageCount());
  const size = referenceSize(doc, afterIndex);
  insertMatchingPage(doc, insertAt, size);
  return { bytes: await doc.save(), pageNumber: insertAt + 1, pageCount: doc.getPageCount() };
}

export type ImagePageInput = { bytes: Uint8Array; format: 'png' | 'jpeg' };

const IMAGE_PAGE_MARGIN_PT = 36;
const IMAGE_PAGE_MARGIN_RATIO = 0.1;

type UprightImage = { image: PDFImage; orientation: number; width: number; height: number };

async function embedUpright(doc: PDFDocument, input: ImagePageInput): Promise<UprightImage> {
  const image = input.format === 'png' ? await doc.embedPng(input.bytes) : await doc.embedJpg(input.bytes);
  const orientation = input.format === 'jpeg' ? jpegOrientation(input.bytes) : 1;
  return orientation >= 5 ? { image, orientation, width: image.height, height: image.width } : { image, orientation, width: image.width, height: image.height };
}

function orientedPlacement(orientation: number, width: number, height: number): DrawPlacement {
  switch (orientation) {
    case 2: return { x: width, y: 0, width: -width, height, rotate: 0 };
    case 3: return { x: width, y: height, width, height, rotate: 180 };
    case 4: return { x: 0, y: height, width, height: -height, rotate: 0 };
    case 5: return { x: width, y: height, width: height, height: -width, rotate: -90 };
    case 6: return { x: 0, y: height, width: height, height: width, rotate: -90 };
    case 7: return { x: 0, y: 0, width: height, height: -width, rotate: 90 };
    case 8: return { x: width, y: 0, width: height, height: width, rotate: 90 };
    default: return { x: 0, y: 0, width, height, rotate: 0 };
  }
}

function drawUpright(page: PDFPage, { image, orientation }: UprightImage, rect: DrawPlacement, opacity?: number) {
  const place = orientedPlacement(orientation, rect.width, rect.height);
  const offset = rotatePoint(place.x, place.y, rect.rotate);
  page.drawImage(image, { x: rect.x + offset.x, y: rect.y + offset.y, width: place.width, height: place.height, rotate: degrees(rect.rotate + place.rotate), opacity });
}

export async function insertImagePage(bytes: Uint8Array, image: ImagePageInput, afterIndex: number, options: PdfToolOptions = {}) {
  const doc = await loadPdf(bytes, options);
  let embedded: UprightImage;
  try {
    embedded = await embedUpright(doc, image);
  } catch {
    throw new PdfToolError('Không đọc được ảnh. Chọn ảnh PNG hoặc JPG.');
  }
  const insertAt = Math.min(Math.max(afterIndex + 1, 0), doc.getPageCount());
  const size = referenceSize(doc, afterIndex);
  const page = insertMatchingPage(doc, insertAt, size);
  const margin = Math.min(IMAGE_PAGE_MARGIN_PT / size.unit, Math.min(size.width, size.height) * IMAGE_PAGE_MARGIN_RATIO);
  const scale = Math.min((size.width - margin * 2) / embedded.width, (size.height - margin * 2) / embedded.height, 1 / size.unit);
  const width = embedded.width * scale;
  const height = embedded.height * scale;
  drawUpright(page, embedded, { x: (size.width - width) / 2, y: (size.height - height) / 2, width, height, rotate: 0 });
  return { bytes: await doc.save(), pageNumber: insertAt + 1, pageCount: doc.getPageCount() };
}

export type PageNumberPosition = 'bottom-center' | 'bottom-right' | 'top-right';
export type PageNumberFormat = 'number' | 'of-total';

export function pageNumberLabel(pageNumber: number, total: number, format: PageNumberFormat) {
  return format === 'of-total' ? `${pageNumber} / ${total}` : String(pageNumber);
}

const PAGE_NUMBER_SIZE = 10;
const PAGE_NUMBER_MARGIN_PT = 24;

export async function addPageNumbers(bytes: Uint8Array, position: PageNumberPosition, format: PageNumberFormat, options: PdfToolOptions = {}) {
  const doc = await loadPdf(bytes, options);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  pages.forEach((page, index) => {
    isolatePageContent(pdfLib, page);
    const text = pageNumberLabel(index + 1, pages.length, format);
    const box = visibleBox(page);
    const rotation = page.getRotation().angle;
    const visual = visualSize(box, rotation);
    const size = PAGE_NUMBER_SIZE / pageUnit(page);
    const margin = PAGE_NUMBER_MARGIN_PT / pageUnit(page);
    const width = font.widthOfTextAtSize(text, size);
    const u = position === 'bottom-center' ? (visual.width - width) / 2 : visual.width - margin - width;
    const v = position === 'top-right' ? visual.height - margin - size : margin;
    const draw = visualRectToDraw({ u, v, width, height: size }, box, rotation);
    page.drawText(text, { x: draw.x, y: draw.y, size, font, color: rgb(0.2, 0.2, 0.2), rotate: degrees(draw.rotate) });
  });
  return { bytes: await doc.save(), pageCount: pages.length };
}

export type PdfProperties = { title: string; author: string; subject: string; keywords: string };

export async function readProperties(bytes: Uint8Array): Promise<PdfProperties> {
  const doc = await loadPdf(bytes, { keepAttributes: true });
  return {
    title: infoText(doc, 'Title'),
    author: infoText(doc, 'Author'),
    subject: infoText(doc, 'Subject'),
    keywords: infoText(doc, 'Keywords'),
  };
}

export async function writeProperties(bytes: Uint8Array, properties: PdfProperties) {
  const doc = await loadPdf(bytes, { keepAttributes: true });
  const modified = new Date();
  doc.setModificationDate(modified);
  const info = doc.context.lookup(doc.context.trailerInfo.Info, PDFDict);
  const changes: XmpChanges = {};
  for (const [key, property] of [['Title', 'title'], ['Author', 'author'], ['Subject', 'subject'], ['Keywords', 'keywords']] as const) {
    const value = properties[property].trim();
    if (value === infoText(doc, key).trim()) continue;
    info.set(PDFName.of(key), PDFHexString.fromText(value));
    changes[property] = value;
  }
  writeXmp(doc, changes, modified);
  return doc.save();
}

export type PdfWatermark = {
  kind: 'text' | 'image';
  text?: string;
  image?: { bytes: Uint8Array; format: 'png' | 'jpeg' };
  color?: string;
  size?: number;
  layout?: 'diagonal' | 'horizontal';
  opacity?: number;
};

const WATERMARK_ANGLE_DEG = 35;
const WATERMARK_PX_TO_PT = 0.75;
const WATERMARK_MAX_WIDTH = 0.85;
const WATERMARK_IMAGE_WIDTH = 0.6;

const watermarkRgb = (color: string | undefined) => {
  const hex = /^#?([0-9a-f]{6})$/i.exec(color ?? '')?.[1] ?? 'c0c0c0';
  return rgb(parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255);
};

const rotatePoint = (x: number, y: number, degreesValue: number) => {
  const radians = (degreesValue * Math.PI) / 180;
  return { x: x * Math.cos(radians) - y * Math.sin(radians), y: x * Math.sin(radians) + y * Math.cos(radians) };
};

function placeAtCenter(page: PDFPage, width: number, height: number, angle: number) {
  const box = visibleBox(page);
  const rotation = page.getRotation().angle;
  const visual = visualSize(box, rotation);
  const offset = rotatePoint(-width / 2, -height / 2, angle);
  const anchor = visualRectToDraw({ u: visual.width / 2 + offset.x, v: visual.height / 2 + offset.y, width, height }, box, rotation);
  return { ...anchor, visual, rotate: anchor.rotate + angle };
}

export async function addWatermark(bytes: Uint8Array, mark: PdfWatermark, options: PdfToolOptions & { fontBytes?: Uint8Array; pageIndexes?: number[] | null } = {}) {
  const doc = await loadPdf(bytes, options);
  const angle = mark.layout === 'horizontal' ? 0 : WATERMARK_ANGLE_DEG;
  const opacity = Math.min(1, Math.max(0.02, mark.opacity ?? 0.2));
  const pages = doc.getPages();
  const targets = options.pageIndexes?.length ? options.pageIndexes.filter((index) => index >= 0 && index < pages.length) : pages.map((_, index) => index);
  if (mark.kind === 'image') {
    if (!mark.image) throw new PdfToolError('Chưa chọn ảnh hình mờ.');
    const image = await embedUpright(doc, mark.image);
    for (const index of targets) {
      const page = pages[index];
      isolatePageContent(pdfLib, page);
      const visual = visualSize(visibleBox(page), page.getRotation().angle);
      const width = Math.min(visual.width, visual.height) * WATERMARK_IMAGE_WIDTH;
      const height = width * (image.height / image.width);
      const place = placeAtCenter(page, width, height, angle);
      drawUpright(page, image, { x: place.x, y: place.y, width, height, rotate: place.rotate }, opacity);
    }
  } else {
    const text = (mark.text ?? '').trim();
    if (!text) throw new PdfToolError('Chưa nhập nội dung hình mờ.');
    let font;
    if (options.fontBytes) {
      const fontkit = (await import('@pdf-lib/fontkit')).default;
      doc.registerFontkit(fontkit);
      font = await doc.embedFont(options.fontBytes, { subset: true });
    } else font = await doc.embedFont(StandardFonts.HelveticaBold);
    const color = watermarkRgb(mark.color);
    for (const index of targets) {
      const page = pages[index];
      isolatePageContent(pdfLib, page);
      const visual = visualSize(visibleBox(page), page.getRotation().angle);
      let size = ((mark.size ?? 64) * WATERMARK_PX_TO_PT) / pageUnit(page);
      const span = angle ? Math.hypot(visual.width, visual.height) : visual.width;
      const width = font.widthOfTextAtSize(text, size);
      if (width > span * WATERMARK_MAX_WIDTH) size *= (span * WATERMARK_MAX_WIDTH) / width;
      const textWidth = font.widthOfTextAtSize(text, size);
      const textHeight = font.heightAtSize(size, { descender: false });
      const place = placeAtCenter(page, textWidth, textHeight * 0.75, angle);
      page.drawText(text, { x: place.x, y: place.y, size, font, color, opacity, rotate: degrees(place.rotate) });
    }
  }
  return { bytes: await doc.save(), pageCount: targets.length };
}
