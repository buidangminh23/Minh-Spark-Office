import { PDFDocument, degrees, rgb, type PDFImage, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { normalizeAngle, rotateVector, uprightAnchor, viewRectToPdf, viewToPdf, type PdfBox, type ViewRect } from './pdfGeometry';

export const A4_SIZE: [number, number] = [595.28, 841.89];
const MM_TO_PT = 72 / 25.4;

export type DocumentInfo = { title: string; keep: boolean };
export type RasterPage = { bytes: Uint8Array; mime: 'image/png' | 'image/jpeg'; widthPt: number; heightPt: number };
export type ShapeKind = 'rect' | 'ellipse' | 'line' | 'highlight';
export type ShapeMark = { kind: ShapeKind; rect: ViewRect; color: string; width: number };
export type Margins = { top: number; right: number; bottom: number; left: number };
export type StampPlacement = { page: number; rect: ViewRect };

const load = (bytes: Uint8Array) => PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });

async function finish(doc: PDFDocument, info?: DocumentInfo): Promise<Uint8Array> {
  if (info) {
    if (info.keep) {
      doc.setTitle(info.title);
      doc.setProducer('Minh Spark Office');
    } else {
      doc.setTitle('');
      doc.setAuthor('');
      doc.setSubject('');
      doc.setKeywords([]);
      doc.setCreator('');
      doc.setProducer('');
    }
  }
  return doc.save({ useObjectStreams: true });
}

export function cropBoxOf(page: PDFPage): PdfBox {
  const box = page.getCropBox();
  return { x: box.x, y: box.y, width: box.width, height: box.height };
}

export async function createBlankPdf(pageCount = 1): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < Math.max(1, pageCount); i++) doc.addPage(A4_SIZE);
  return doc.save();
}

export async function pageCountOf(bytes: Uint8Array): Promise<number> {
  return (await load(bytes)).getPageCount();
}

export async function extractPages(bytes: Uint8Array, pages: number[], info?: DocumentInfo): Promise<Uint8Array> {
  const source = await load(bytes);
  const out = await PDFDocument.create();
  const copied = await out.copyPages(source, pages.map((n) => n - 1));
  copied.forEach((page) => out.addPage(page));
  return finish(out, info);
}

export async function insertPdfs(bytes: Uint8Array, others: Uint8Array[], afterPage: number, info?: DocumentInfo): Promise<Uint8Array> {
  const doc = await load(bytes);
  let at = Math.min(Math.max(0, afterPage), doc.getPageCount());
  for (const other of others) {
    const source = await load(other);
    const copied = await doc.copyPages(source, source.getPageIndices());
    for (const page of copied) doc.insertPage(at++, page);
  }
  return finish(doc, info);
}

export async function deletePages(bytes: Uint8Array, pages: number[], info?: DocumentInfo): Promise<Uint8Array> {
  const doc = await load(bytes);
  const drop = [...new Set(pages)].sort((a, b) => b - a);
  if (drop.length >= doc.getPageCount()) throw new Error('Không thể xoá hết mọi trang');
  for (const n of drop) doc.removePage(n - 1);
  return finish(doc, info);
}

export async function rotatePages(bytes: Uint8Array, pages: number[], delta: number, info?: DocumentInfo): Promise<Uint8Array> {
  const doc = await load(bytes);
  for (const n of pages) {
    const page = doc.getPage(n - 1);
    page.setRotation(degrees(normalizeAngle(page.getRotation().angle + delta)));
  }
  return finish(doc, info);
}

function applyBox(page: PDFPage, box: PdfBox) {
  page.setCropBox(box.x, box.y, box.width, box.height);
  page.setMediaBox(box.x, box.y, box.width, box.height);
}

export async function cropMargins(bytes: Uint8Array, pages: number[], marginsMm: Margins, info?: DocumentInfo): Promise<Uint8Array> {
  const doc = await load(bytes);
  for (const n of pages) {
    const page = doc.getPage(n - 1);
    const crop = cropBoxOf(page);
    const rect: ViewRect = {
      u: marginsMm.left * MM_TO_PT,
      v: marginsMm.top * MM_TO_PT,
      w: 0,
      h: 0,
    };
    const angle = page.getRotation().angle;
    const viewW = normalizeAngle(angle) % 180 ? crop.height : crop.width;
    const viewH = normalizeAngle(angle) % 180 ? crop.width : crop.height;
    rect.w = viewW - (marginsMm.left + marginsMm.right) * MM_TO_PT;
    rect.h = viewH - (marginsMm.top + marginsMm.bottom) * MM_TO_PT;
    if (rect.w < 36 || rect.h < 36) throw new Error(`Lề cắt quá lớn cho trang ${n}`);
    applyBox(page, viewRectToPdf(rect, crop, angle));
  }
  return finish(doc, info);
}

export async function cropToRects(bytes: Uint8Array, rects: Map<number, ViewRect>, info?: DocumentInfo): Promise<Uint8Array> {
  const doc = await load(bytes);
  for (const [n, rect] of rects) {
    const page = doc.getPage(n - 1);
    applyBox(page, viewRectToPdf(rect, cropBoxOf(page), page.getRotation().angle));
  }
  return finish(doc, info);
}

function hexColor(hex: string) {
  const value = /^#?([0-9a-f]{6})$/i.exec(hex)?.[1] ?? 'dc2626';
  const n = parseInt(value, 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

function drawShape(page: PDFPage, mark: ShapeMark) {
  const crop = cropBoxOf(page);
  const angle = page.getRotation().angle;
  const color = hexColor(mark.color);
  const box = viewRectToPdf(mark.rect, crop, angle);
  if (mark.kind === 'line') {
    const start = viewToPdf({ u: mark.rect.u, v: mark.rect.v }, crop, angle);
    const end = viewToPdf({ u: mark.rect.u + mark.rect.w, v: mark.rect.v + mark.rect.h }, crop, angle);
    page.drawLine({ start, end, thickness: mark.width, color });
  } else if (mark.kind === 'ellipse') {
    page.drawEllipse({ x: box.x + box.width / 2, y: box.y + box.height / 2, xScale: box.width / 2, yScale: box.height / 2, borderColor: color, borderWidth: mark.width });
  } else if (mark.kind === 'highlight') {
    page.drawRectangle({ ...box, color, opacity: 0.35 });
  } else {
    page.drawRectangle({ ...box, borderColor: color, borderWidth: mark.width });
  }
}

export async function drawShapes(bytes: Uint8Array, marks: Map<number, ShapeMark[]>, info?: DocumentInfo): Promise<Uint8Array> {
  const doc = await load(bytes);
  for (const [n, list] of marks) {
    const page = doc.getPage(n - 1);
    list.forEach((mark) => drawShape(page, mark));
  }
  return finish(doc, info);
}

function drawUprightImage(page: PDFPage, image: PDFImage, rect: ViewRect) {
  const angle = normalizeAngle(page.getRotation().angle);
  const anchor = uprightAnchor(rect, cropBoxOf(page), angle);
  page.drawImage(image, { x: anchor.x, y: anchor.y, width: rect.w, height: rect.h, rotate: degrees(angle) });
}

export async function stampImage(bytes: Uint8Array, png: Uint8Array, placements: StampPlacement[], info?: DocumentInfo): Promise<Uint8Array> {
  const doc = await load(bytes);
  const image = await doc.embedPng(png);
  for (const { page, rect } of placements) drawUprightImage(doc.getPage(page - 1), image, rect);
  return finish(doc, info);
}

export function pageViewSize(page: PDFPage) {
  const crop = cropBoxOf(page);
  return normalizeAngle(page.getRotation().angle) % 180 ? { width: crop.height, height: crop.width } : { width: crop.width, height: crop.height };
}

export async function pageViewSizes(bytes: Uint8Array) {
  return (await load(bytes)).getPages().map(pageViewSize);
}

export type WatermarkOptions = { text: string; fontBytes: Uint8Array; color: string; opacity: number; size: number; pages: number[] };

export async function addWatermark(bytes: Uint8Array, options: WatermarkOptions, info?: DocumentInfo): Promise<Uint8Array> {
  const doc = await load(bytes);
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(options.fontBytes, { subset: true });
  const textWidth = font.widthOfTextAtSize(options.text, options.size);
  const textHeight = font.heightAtSize(options.size);
  for (const n of options.pages) {
    const page = doc.getPage(n - 1);
    const crop = cropBoxOf(page);
    const angle = normalizeAngle(page.getRotation().angle);
    const tilt = 35 + angle;
    const center = { x: crop.x + crop.width / 2, y: crop.y + crop.height / 2 };
    const offset = rotateVector(textWidth / 2, textHeight / 3, tilt);
    page.drawText(options.text, {
      x: center.x - offset.dx,
      y: center.y - offset.dy,
      size: options.size,
      font,
      color: hexColor(options.color),
      opacity: options.opacity,
      rotate: degrees(tilt),
    });
  }
  return finish(doc, info);
}

export async function compactPdf(bytes: Uint8Array, info?: DocumentInfo): Promise<Uint8Array> {
  return finish(await load(bytes), info);
}

export async function rasterPagesToPdf(pages: RasterPage[], info?: DocumentInfo): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const item of pages) {
    const image = item.mime === 'image/png' ? await doc.embedPng(item.bytes) : await doc.embedJpg(item.bytes);
    const page = doc.addPage([item.widthPt, item.heightPt]);
    page.drawImage(image, { x: 0, y: 0, width: item.widthPt, height: item.heightPt });
  }
  return finish(doc, info);
}

export async function replacePagesWithImages(bytes: Uint8Array, replacements: Map<number, RasterPage>, info?: DocumentInfo): Promise<Uint8Array> {
  const doc = await load(bytes);
  const ordered = [...replacements.keys()].sort((a, b) => b - a);
  for (const n of ordered) {
    const item = replacements.get(n)!;
    const image = item.mime === 'image/png' ? await doc.embedPng(item.bytes) : await doc.embedJpg(item.bytes);
    doc.removePage(n - 1);
    const page = doc.insertPage(n - 1, [item.widthPt, item.heightPt]);
    page.drawImage(image, { x: 0, y: 0, width: item.widthPt, height: item.heightPt });
  }
  return finish(doc, info);
}
