import type { PDFPageProxy } from 'pdfjs-dist/types/src/display/api';
import { checkOutputBytes, conversionPacer } from './conversionLimits';
import type { ConversionOptions } from './conversionTypes';
import type { MediaTextLine } from './mediaConversion';

type Matrix = [number, number, number, number, number, number];
export type PageBox = { x: number; y: number; width: number; height: number };
export type PageLink = PageBox & { href: string };
export type MediaPicture = PageBox & { blob: Blob };
export type ImagePlacement = PageBox & { source: unknown; matrix: Matrix };
type Bitmap = { width: number; height: number; bitmap?: CanvasImageSource; data?: Uint8Array | Uint8ClampedArray; kind?: number };

const MIN_PICTURE_POINTS = 6;
const BACKDROP_COVERAGE = 0.85;
const MAX_PICTURE_EDGE = 3200;
const OBJECT_TIMEOUT = 15_000;
const KIND_GRAY_1BPP = 1;
const KIND_RGB_24BPP = 2;

const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];

export function pageLinks(annotations: { subtype?: string; url?: string; rect?: number[] }[], toViewport: (x: number, y: number) => number[]): PageLink[] {
  return annotations.flatMap((annotation) => {
    if (annotation.subtype !== 'Link' || !annotation.url || annotation.rect?.length !== 4 || !/^(https?:|mailto:|tel:)/i.test(annotation.url)) return [];
    const [x0, y0] = toViewport(annotation.rect[0], annotation.rect[1]);
    const [x1, y1] = toViewport(annotation.rect[2], annotation.rect[3]);
    return [{ href: annotation.url, x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) }];
  });
}

export function linkLines(lines: MediaTextLine[], links: PageLink[]): MediaTextLine[] {
  if (!links.length) return lines;
  return lines.flatMap((line) => {
    const middle = line.y + line.height / 2;
    const near = links.filter((link) => middle >= link.y - 1 && middle <= link.y + link.height + 1 && link.x < line.x + line.width && link.x + link.width > line.x);
    if (!near.length || line.rotated) return near.length ? [{ ...line, link: near[0].href }] : [line];
    const unit = line.width / line.text.length;
    const parts: MediaTextLine[] = [];
    for (const match of line.text.matchAll(/\S+|\s+/g)) {
      const x = line.x + match.index * unit;
      const width = match[0].length * unit;
      const blank = !match[0].trim();
      const next = blank ? undefined : near.find((link) => Math.min(x + width, link.x + link.width) - Math.max(x, link.x) >= width / 2);
      const last = parts.at(-1);
      if (last && (blank || last.link === next?.href)) {
        last.text += match[0];
        last.width += width;
      } else parts.push({ ...line, text: match[0], x, width, link: next?.href });
    }
    return parts;
  });
}

type ImageOps = Record<'save' | 'restore' | 'transform' | 'paintFormXObjectBegin' | 'paintFormXObjectEnd' | 'beginGroup' | 'endGroup' | 'paintImageXObject' | 'paintInlineImageXObject' | 'paintImageXObjectRepeat', number>;

export function imagePlacements(operations: { fnArray: number[]; argsArray: unknown[] }, ops: ImageOps, viewport: number[]): ImagePlacement[] {
  const stack: Matrix[] = [];
  const placements: ImagePlacement[] = [];
  let matrix = [...viewport] as Matrix;
  const place = (source: unknown, m: Matrix) => {
    const x = Math.min(m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]);
    const y = Math.min(m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]);
    placements.push({ source, matrix: m, x, y, width: Math.abs(m[0]) + Math.abs(m[2]), height: Math.abs(m[1]) + Math.abs(m[3]) });
  };
  for (const [index, operation] of operations.fnArray.entries()) {
    const args = operations.argsArray[index] as unknown[] | null;
    switch (operation) {
      case ops.save: stack.push(matrix); break;
      case ops.restore: case ops.paintFormXObjectEnd: case ops.endGroup: matrix = stack.pop() ?? matrix; break;
      case ops.transform: matrix = multiply(matrix, args as unknown as Matrix); break;
      case ops.paintFormXObjectBegin:
        stack.push(matrix);
        if (args?.[0]) matrix = multiply(matrix, args[0] as Matrix);
        break;
      case ops.beginGroup: {
        stack.push(matrix);
        const group = args?.[0] as { matrix?: Matrix } | undefined;
        if (group?.matrix) matrix = multiply(matrix, group.matrix);
        break;
      }
      case ops.paintImageXObject: case ops.paintInlineImageXObject: place(args?.[0], matrix); break;
      case ops.paintImageXObjectRepeat: {
        const [source, scaleX, scaleY, positions] = args as [unknown, number, number, ArrayLike<number>];
        for (let i = 0; i + 1 < positions.length; i += 2) place(source, multiply(matrix, [scaleX, 0, 0, scaleY, positions[i], positions[i + 1]]));
        break;
      }
    }
  }
  return placements;
}

export function contentImages(placements: ImagePlacement[], page: { width: number; height: number }): ImagePlacement[] {
  return placements.filter((item) => item.width >= MIN_PICTURE_POINTS && item.height >= MIN_PICTURE_POINTS
    && item.x < page.width && item.y < page.height && item.x + item.width > 0 && item.y + item.height > 0
    && item.width * item.height < page.width * page.height * BACKDROP_COVERAGE);
}

export function isTextPicture(picture: PageBox, line: PageBox): boolean {
  return line.x >= picture.x - 2 && line.x + line.width <= picture.x + picture.width + 2 && line.width >= picture.width * 0.6 - 4
    && line.y >= picture.y - 2 && line.y + line.height <= picture.y + picture.height + 2 && line.height >= picture.height * 0.4;
}

type ObjectStore = { get(id: string, callback?: (value: unknown) => void): unknown };

function storedObject(objects: unknown, id: string): Promise<unknown> {
  const store = objects as ObjectStore;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), OBJECT_TIMEOUT);
    store.get(id, (value) => { clearTimeout(timer); resolve(value); });
  });
}

function pixels({ width, height, data, kind }: Bitmap): ImageData | null {
  if (!data) return null;
  const output = new ImageData(width, height);
  if (kind === KIND_GRAY_1BPP) {
    const stride = (width + 7) >> 3;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const value = data[y * stride + (x >> 3)] & (128 >> (x & 7)) ? 255 : 0;
      output.data.set([value, value, value, 255], (y * width + x) * 4);
    }
  } else if (kind === KIND_RGB_24BPP) {
    for (let source = 0, target = 0; target < output.data.length; source += 3, target += 4) output.data.set([data[source], data[source + 1], data[source + 2], 255], target);
  } else output.data.set(data.subarray(0, output.data.length));
  return output;
}

function drawable(image: Bitmap): { source: CanvasImageSource; release: () => void } | null {
  if (image.bitmap) return { source: image.bitmap, release: () => undefined };
  const data = pixels(image);
  if (!data) return null;
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext('2d')?.putImageData(data, 0, 0);
  return { source: canvas, release: () => { canvas.width = canvas.height = 0; } };
}

async function drawPicture(image: Bitmap, placement: ImagePlacement): Promise<Blob | null> {
  const painted = drawable(image);
  if (!painted) return null;
  const { matrix } = placement;
  const scale = Math.min(
    Math.max(image.width / Math.hypot(matrix[0], matrix[1]), image.height / Math.hypot(matrix[2], matrix[3])),
    MAX_PICTURE_EDGE / Math.max(placement.width, placement.height),
  );
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(placement.width * scale));
  canvas.height = Math.max(1, Math.round(placement.height * scale));
  try {
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.imageSmoothingQuality = 'high';
    context.setTransform(matrix[0] * scale, matrix[1] * scale, matrix[2] * scale, matrix[3] * scale, (matrix[4] - placement.x) * scale, (matrix[5] - placement.y) * scale);
    context.transform(1 / image.width, 0, 0, -1 / image.height, 0, 1);
    context.drawImage(painted.source, 0, 0, image.width, image.height);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let opaque = true;
    for (let i = 3; i < data.length && opaque; i += 4) opaque = data[i] === 255;
    const encode = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92));
    const png = await encode('image/png');
    const jpeg = opaque ? await encode('image/jpeg') : null;
    return jpeg && png && jpeg.size * 1.5 < png.size ? jpeg : png;
  } finally {
    canvas.width = canvas.height = 0;
    painted.release();
  }
}

export async function pagePictures(page: PDFPageProxy, viewport: number[], size: { width: number; height: number }, options: ConversionOptions = {}, lines: MediaTextLine[] = []): Promise<{ pictures: MediaPicture[]; skipped: number }> {
  const [operations, { OPS }] = await Promise.all([page.getOperatorList(), import('pdfjs-dist/legacy/build/pdf.mjs')]);
  const placements = contentImages(imagePlacements(operations, OPS as unknown as ImageOps, viewport), size).filter((picture) => !lines.some((line) => isTextPicture(picture, line)));
  const pictures: MediaPicture[] = [];
  const drawn = new Map<unknown, Map<string, Blob | null>>();
  const pace = conversionPacer(options);
  let bytes = 0;
  for (const placement of placements) {
    await pace();
    const { source, matrix, x, y } = placement;
    const shapes = drawn.get(source) ?? new Map<string, Blob | null>();
    drawn.set(source, shapes);
    const shape = [...matrix.slice(0, 4), matrix[4] - x, matrix[5] - y].map((value) => value.toFixed(2)).join(' ');
    let blob = shapes.get(shape) ?? shapes.get('') ?? null;
    if (!blob && !shapes.has(shape) && !shapes.has('')) {
      const image = (typeof source === 'string' ? await storedObject(source.startsWith('g_') ? page.commonObjs : page.objs, source) : source) as Bitmap | null;
      const readable = !!image?.width && !!image.height;
      blob = readable ? await drawPicture(image, placement) : null;
      shapes.set(readable ? shape : '', blob);
      bytes += blob?.size ?? 0;
      checkOutputBytes(bytes);
    }
    if (blob) pictures.push({ x: placement.x, y: placement.y, width: placement.width, height: placement.height, blob });
  }
  return { pictures, skipped: placements.length - pictures.length };
}

const ANONYMOUS_FONT = /^(?:CIDFont\+?)?[A-Z]{0,3}[\d_]*$/i;

export function fontIsBold(font: { name?: string; bold?: boolean; black?: boolean } | null): boolean | undefined {
  if (!font) return undefined;
  const name = (font.name ?? '').replace(/^[A-Z]{6}\+/, '');
  if (font.bold || font.black || /bold|black|heavy|demi/i.test(name)) return true;
  return !name || ANONYMOUS_FONT.test(name) ? undefined : false;
}

export async function boldFonts(page: PDFPageProxy, names: Iterable<string>): Promise<Map<string, boolean | undefined>> {
  await page.getOperatorList();
  const entries = await Promise.all([...new Set(names)].map(async (name) => [name, fontIsBold(await storedObject(page.commonObjs, name) as { name?: string } | null)] as const));
  return new Map(entries);
}
