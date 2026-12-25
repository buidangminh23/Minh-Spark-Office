import type { JSONContent } from '@tiptap/react';
import { MAX_BLOB_OUTPUT_BYTES, checkOutputBytes, conversionPacer } from './conversionLimits';
import { checkConversionAbort, type ConversionFile, type ConversionOptions } from './conversionTypes';
import { readImageInfo, withImageResolution } from './imageResolution';
import { CONTENT_HEIGHT, PAGE_HEIGHT, PAGE_WIDTH, layoutConversionPages, type FontFamily, type LayoutOp, type TextStyle } from './officeConversionLayout';

const SCALE = 1.5;
const GLYPH_SCALE = 3;
const CSS_DPI = 96;
const MAX_IMAGE_PIXELS = 60_000_000;
const CSS_FAMILIES: Record<FontFamily, string> = { sans: 'Arial, sans-serif', serif: '"Times New Roman", Times, serif', mono: 'Consolas, "Courier New", monospace' };

export function wrapConversionText(text: string, maxWidth: number, measure: (value: string) => number): string[] {
  const lines: string[] = [];
  for (const source of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = '';
    for (const word of source.match(/\S+\s*|\s+/g) ?? ['']) {
      if (line && measure(line + word) > maxWidth) { lines.push(line.trimEnd()); line = ''; }
      if (measure(word) <= maxWidth) { line += word; continue; }
      for (const character of word) {
        if (line && measure(line + character) > maxWidth) { lines.push(line); line = ''; }
        line += character;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

function canvasBlob(canvas: HTMLCanvasElement, mime: string): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (!blob || blob.type !== mime) reject(new Error(`Trình duyệt không tạo được ảnh ${mime}.`));
    else resolve(blob);
  }, mime, 0.92));
}

async function loadImage(src: string, options: ConversionOptions): Promise<HTMLImageElement> {
  checkConversionAbort(options);
  return new Promise((resolve, reject) => {
    const image = new Image();
    const clear = () => { clearTimeout(timeout); options.signal?.removeEventListener('abort', abort); image.onload = null; image.onerror = null; };
    const abort = () => { clear(); image.src = ''; reject(new DOMException('Đã dừng chuyển đổi.', 'AbortError')); };
    const timeout = setTimeout(() => { clear(); image.src = ''; reject(new Error('Không đọc được ảnh nhúng trong thời gian cho phép.')); }, 15_000);
    image.onload = () => { clear(); resolve(image); };
    image.onerror = () => { clear(); reject(new Error('Ảnh nhúng bị hỏng hoặc không được trình duyệt hỗ trợ.')); };
    options.signal?.addEventListener('abort', abort, { once: true });
    image.src = src;
  });
}

type Picture = { image: HTMLImageElement; bytes: Uint8Array; width: number; height: number };

function imageSources(json: JSONContent): Set<string> {
  const sources = new Set<string>();
  const pending = [json];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === 'image') sources.add(String(node.attrs?.src ?? ''));
    for (const child of node.content ?? []) pending.push(child);
  }
  return sources;
}

async function loadPictures(json: JSONContent, options: ConversionOptions): Promise<Map<string, Picture>> {
  const pictures = new Map<string, Picture>();
  for (const src of imageSources(json)) {
    if (!src.startsWith('data:image/')) throw new Error('Ảnh chưa được nhúng trong tài liệu.');
    const image = await loadImage(src, options);
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height || width * height > MAX_IMAGE_PIXELS) throw new Error('Ảnh nhúng vượt giới hạn 60 triệu điểm ảnh hoặc không có kích thước hợp lệ.');
    const encoded = /^data:image\/(?:png|jpe?g);base64,/i.exec(src);
    pictures.set(src, { image, width, height, bytes: encoded ? Uint8Array.from(atob(src.slice(encoded[0].length)), (character) => character.charCodeAt(0)) : new Uint8Array() });
  }
  return pictures;
}

const cssFont = (style: TextStyle) => `${style.italic ? 'italic ' : ''}${style.bold ? '700' : '400'} ${style.size}px ${CSS_FAMILIES[style.family]}`;

function canvasContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Không tạo được vùng vẽ trang.');
  return context;
}

function textMeasurer(context: CanvasRenderingContext2D) {
  const widths = new Map<string, number>();
  return (text: string, style: TextStyle) => {
    const font = cssFont(style);
    const key = `${font}|${text}`;
    let width = widths.get(key);
    if (width === undefined) {
      context.font = font;
      context.fontKerning = 'none';
      width = context.measureText(text).width;
      if (widths.size > 50_000) widths.clear();
      widths.set(key, width);
    }
    return width;
  };
}

function paintPage(context: CanvasRenderingContext2D, ops: LayoutOp[], pictures: Map<string, Picture>) {
  context.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
  context.textBaseline = 'alphabetic';
  context.textAlign = 'left';
  context.fontKerning = 'none';
  context.imageSmoothingQuality = 'high';
  for (const op of ops) {
    if (op.kind === 'image') context.drawImage(pictures.get(op.src)!.image, op.x, op.y, op.width, op.height);
    else if (op.kind === 'rect') {
      if (op.fill) { context.fillStyle = op.fill; context.fillRect(op.x, op.y, op.width, op.height); }
      if (op.stroke) { context.strokeStyle = op.stroke; context.lineWidth = 0.75; context.strokeRect(op.x, op.y, op.width, op.height); }
    } else {
      const { style } = op;
      if (style.highlight) { context.fillStyle = style.highlight; context.fillRect(op.x, op.y - style.size * 0.95, op.width, style.size * 1.25); }
      context.font = cssFont(style);
      context.fillStyle = style.color;
      context.direction = style.rtl ? 'rtl' : 'ltr';
      context.fillText(op.text, op.x, op.y);
      const thickness = Math.max(0.5, style.size * 0.05);
      if (style.underline) context.fillRect(op.x, op.y + style.size * 0.12, op.width, thickness);
      if (style.strike) context.fillRect(op.x, op.y - style.size * 0.28, op.width, thickness);
    }
  }
}

async function pdfPicture({ image, bytes, width, height }: Picture): Promise<{ bytes: ArrayBuffer | Uint8Array; type: 'png' | 'jpg' }> {
  const info = bytes.length ? readImageInfo(bytes) : null;
  if (info && bytes[0] === 0xff && [1, 3].includes(info.components) && info.orientation === 1) return { bytes, type: 'jpg' };
  if (info && bytes[0] === 0x89) return { bytes, type: 'png' };
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvasContext(canvas);
    const jpeg = bytes[0] === 0xff;
    context.drawImage(image, 0, 0, width, height);
    return { bytes: await (await canvasBlob(canvas, jpeg ? 'image/jpeg' : 'image/png')).arrayBuffer(), type: jpeg ? 'jpg' : 'png' };
  } finally { canvas.width = 0; canvas.height = 0; }
}

async function glyphPicture(text: string, style: TextStyle, width: number) {
  const canvas = document.createElement('canvas');
  const prepare = (context: CanvasRenderingContext2D) => {
    context.font = cssFont(style);
    context.fontKerning = style.rtl ? 'auto' : 'none';
    context.textAlign = 'left';
    context.direction = style.rtl ? 'rtl' : 'ltr';
    context.fillStyle = style.color;
  };
  try {
    const context = canvasContext(canvas);
    prepare(context);
    const box = context.measureText(text);
    const pad = Math.max(1, Math.ceil(Math.max(box.actualBoundingBoxLeft, box.actualBoundingBoxRight - width)) + 1);
    const ascent = Math.max(style.size * 1.05, box.actualBoundingBoxAscent + 1);
    const height = ascent + Math.max(style.size * 0.35, box.actualBoundingBoxDescent + 1);
    canvas.width = Math.max(1, Math.ceil((width + pad * 2) * GLYPH_SCALE));
    canvas.height = Math.max(1, Math.ceil(height * GLYPH_SCALE));
    context.scale(canvas.width / (width + pad * 2), GLYPH_SCALE);
    prepare(context);
    context.fillText(text, pad, ascent);
    return { bytes: await (await canvasBlob(canvas, 'image/png')).arrayBuffer(), ascent, height: canvas.height / GLYPH_SCALE, pad };
  } finally { canvas.width = 0; canvas.height = 0; }
}

export async function renderConversionDocument(json: JSONContent, base: string, target: string, options: ConversionOptions): Promise<ConversionFile[]> {
  if (typeof document === 'undefined') throw new Error('Chức năng xuất trang cần trình duyệt.');
  const canvas = document.createElement('canvas');
  const context = canvasContext(canvas);
  const measure = textMeasurer(context);
  const pictures = await loadPictures(json, options);
  const layout = { imageSize: (src: string) => pictures.get(src)!, pageHeight: CONTENT_HEIGHT };
  const pace = conversionPacer(options);
  const eachPage = async (measureText: typeof measure, paint: (ops: LayoutOp[]) => Promise<void>) => {
    let count = 0;
    for (const ops of layoutConversionPages(json, { ...layout, measure: measureText })) {
      checkConversionAbort(options);
      options.onProgress?.(`Đang dựng trang ${++count}…`);
      await paint(ops);
      await pace();
    }
    checkConversionAbort(options);
  };
  try {
    if (target === 'pdf') {
      const [{ loadFaces, neededFaces, textSegments }, { createConversionPdf }] = await Promise.all([import('./officeConversionFonts'), import('./officeConversionPdf')]);
      const faces = await loadFaces(neededFaces(json), options.signal);
      const pdf = await createConversionPdf(base, faces, { image: (src) => pdfPicture(pictures.get(src)!), glyphs: glyphPicture, measure });
      await eachPage((text, style) => textSegments(text, style, faces, measure).reduce((sum, segment) => sum + segment.width, 0), pdf.addPage);
      const blob = await pdf.save();
      if (pdf.hasDrawnGlyphs()) options.onWarning?.('Một số ký tự không có trong phông chữ của PDF được vẽ dạng ảnh. Chữ vẫn chọn, tìm và sao chép được.');
      checkConversionAbort(options);
      return [{ name: `${base}.pdf`, blob }];
    }
    canvas.width = Math.round(PAGE_WIDTH * SCALE);
    canvas.height = Math.round(PAGE_HEIGHT * SCALE);
    const mime = target === 'png' ? 'image/png' : target === 'jpg' ? 'image/jpeg' : 'image/webp';
    const pages: Blob[] = [];
    let bytes = 0;
    await eachPage(measure, async (ops) => {
      paintPage(context, ops, pictures);
      const page = await canvasBlob(canvas, mime);
      pages.push(target === 'webp' ? page : await withImageResolution(page, CSS_DPI * SCALE));
      bytes += page.size;
      checkOutputBytes(bytes, MAX_BLOB_OUTPUT_BYTES);
    });
    return pages.map((blob, index) => ({ name: `${base}${pages.length > 1 ? ` - trang ${String(index + 1).padStart(3, '0')}` : ''}.${target}`, blob }));
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    for (const { image } of pictures.values()) image.src = '';
  }
}
