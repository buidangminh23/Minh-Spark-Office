import type { ConversionOptions } from './conversionTypes';
import { checkConversionAbort } from './conversionTypes';

import { DEFAULT_IMAGE_DPI } from './imageResolution';

const MAX_IMAGE_PIXELS = 16_000_000;
const MAX_IMAGE_EDGE = 8192;
const MAX_SOURCE_PIXELS = 120_000_000;
const MAX_SOURCE_EDGE = 32_767;

export function checkImageSize(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > MAX_IMAGE_PIXELS || Math.max(width, height) > MAX_IMAGE_EDGE) {
    throw new Error('Ảnh vượt giới hạn 16 triệu điểm ảnh hoặc cạnh 8.192 px, hoặc có kích thước không hợp lệ.');
  }
}

export function checkSourceImageSize(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > MAX_SOURCE_PIXELS || Math.max(width, height) > MAX_SOURCE_EDGE) {
    throw new Error('Ảnh vượt giới hạn 120 triệu điểm ảnh hoặc cạnh 32.767 px, hoặc có kích thước không hợp lệ.');
  }
}

export function fittedImageSize(width: number, height: number) {
  const scale = Math.min(1, Math.sqrt(MAX_IMAGE_PIXELS / (width * height)), MAX_IMAGE_EDGE / Math.max(width, height));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)), scale };
}

export function shrinkPixels(source: Uint8ClampedArray, width: number, height: number, targetWidth: number, targetHeight: number): Uint8ClampedArray<ArrayBuffer> {
  const result = new Uint8ClampedArray(targetWidth * targetHeight * 4);
  for (let y = 0; y < targetHeight; y++) {
    const top = Math.floor(y * height / targetHeight);
    const bottom = Math.max(top + 1, Math.ceil((y + 1) * height / targetHeight));
    for (let x = 0; x < targetWidth; x++) {
      const left = Math.floor(x * width / targetWidth);
      const right = Math.max(left + 1, Math.ceil((x + 1) * width / targetWidth));
      let red = 0, green = 0, blue = 0, alpha = 0;
      for (let row = top; row < bottom; row++) for (let column = left; column < right; column++) {
        const offset = (row * width + column) * 4;
        const opacity = source[offset + 3];
        red += source[offset] * opacity;
        green += source[offset + 1] * opacity;
        blue += source[offset + 2] * opacity;
        alpha += opacity;
      }
      const target = (y * targetWidth + x) * 4;
      if (alpha) {
        result[target] = red / alpha;
        result[target + 1] = green / alpha;
        result[target + 2] = blue / alpha;
        result[target + 3] = alpha / ((bottom - top) * (right - left));
      }
    }
  }
  return result;
}

export function encodeBmp({ width, height, data }: ImageData, dpi = DEFAULT_IMAGE_DPI): Blob {
  const stride = Math.ceil(width * 3 / 4) * 4;
  const bytes = new Uint8Array(54 + height * stride);
  const header = new DataView(bytes.buffer);
  bytes.set([66, 77]);
  for (const [offset, value] of [[2, bytes.length], [10, 54], [14, 40], [18, width], [22, height], [34, height * stride], [38, Math.round(dpi / 0.0254)], [42, Math.round(dpi / 0.0254)]]) header.setUint32(offset, value, true);
  header.setUint16(26, 1, true);
  header.setUint16(28, 24, true);
  for (let y = 0; y < height; y++) {
    let dest = 54 + (height - y - 1) * stride;
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4;
      const alpha = data[src + 3] / 255;
      for (let channel = 2; channel >= 0; channel--) bytes[dest++] = Math.round(255 + (data[src + channel] - 255) * alpha);
    }
  }
  return new Blob([bytes], { type: 'image/bmp' });
}

export function dibAsBitmap(buffer: ArrayBuffer): Blob {
  const view = new DataView(buffer);
  if (view.byteLength >= 14 && view.getUint16(0) === 0x424d) return new Blob([buffer], { type: 'image/bmp' });
  const headerSize = view.byteLength < 16 ? 0 : view.getUint32(0, true);
  if (![12, 40, 52, 56, 108, 124].includes(headerSize) || headerSize > buffer.byteLength) throw new Error('Đầu tệp DIB không hợp lệ.');
  const core = headerSize === 12;
  const bits = view.getUint16(core ? 10 : 14, true);
  const colors = (!core && view.getUint32(32, true)) || (bits <= 8 ? 2 ** bits : 0);
  const compression = core ? 0 : view.getUint32(16, true);
  const masks = headerSize === 40 && (compression === 3 || compression === 6) ? (compression === 3 ? 12 : 16) : 0;
  const offset = headerSize + masks + colors * (core ? 3 : 4);
  if (offset >= buffer.byteLength) throw new Error('Tệp DIB thiếu dữ liệu ảnh.');
  const prefix = new DataView(new ArrayBuffer(14));
  prefix.setUint16(0, 0x424d);
  prefix.setUint32(2, 14 + buffer.byteLength, true);
  prefix.setUint32(10, 14 + offset, true);
  return new Blob([prefix.buffer, buffer], { type: 'image/bmp' });
}

type TiffStrip = { width: number; height: number; pixels: Blob; dpi: number };
const TAG_COUNT = 14;
const BITS_SIZE = 8;
const RATIONAL_SIZE = 8;
const DIRECTORY_SIZE = 2 + TAG_COUNT * 12 + 4 + BITS_SIZE + RATIONAL_SIZE;
const RESOLUTION_OFFSET = DIRECTORY_SIZE - RATIONAL_SIZE;
const RESOLUTION_PRECISION = 100;

function tiffFromStrips(frames: TiffStrip[]): Blob {
  const header = new DataView(new ArrayBuffer(8));
  header.setUint16(0, 0x4949);
  header.setUint16(2, 42, true);
  header.setUint32(4, 8, true);
  const parts: BlobPart[] = [header.buffer];
  let offset = 8;
  for (const [index, { width, height, pixels, dpi }] of frames.entries()) {
    const directory = new DataView(new ArrayBuffer(DIRECTORY_SIZE));
    directory.setUint16(0, TAG_COUNT, true);
    const resolutionOffset = offset + RESOLUTION_OFFSET;
    const bitsOffset = resolutionOffset - BITS_SIZE;
    const stripOffset = offset + DIRECTORY_SIZE;
    const tags = [[256, 4, 1, width], [257, 4, 1, height], [258, 3, 4, bitsOffset], [259, 3, 1, 8], [262, 3, 1, 2], [273, 4, 1, stripOffset], [277, 3, 1, 4], [278, 4, 1, height], [279, 4, 1, pixels.size], [282, 5, 1, resolutionOffset], [283, 5, 1, resolutionOffset], [284, 3, 1, 1], [296, 3, 1, 2], [338, 3, 1, 2]];
    for (const [i, [tag, type, count, value]] of tags.entries()) {
      const pos = 2 + i * 12;
      directory.setUint16(pos, tag, true);
      directory.setUint16(pos + 2, type, true);
      directory.setUint32(pos + 4, count, true);
      if (type === 3 && count === 1) directory.setUint16(pos + 8, value, true);
      else directory.setUint32(pos + 8, value, true);
    }
    for (let i = 0; i < 4; i++) directory.setUint16(RESOLUTION_OFFSET - BITS_SIZE + 2 * i, 8, true);
    directory.setUint32(RESOLUTION_OFFSET, Math.round(dpi * RESOLUTION_PRECISION), true);
    directory.setUint32(RESOLUTION_OFFSET + 4, RESOLUTION_PRECISION, true);
    offset = stripOffset + pixels.size + (pixels.size % 2);
    directory.setUint32(2 + TAG_COUNT * 12, index + 1 === frames.length ? 0 : offset, true);
    parts.push(directory.buffer, pixels);
    if (pixels.size % 2) parts.push(new Uint8Array(1));
  }
  return new Blob(parts, { type: 'image/tiff' });
}

export async function encodeTiff({ data, width, height }: ImageData, dpi = DEFAULT_IMAGE_DPI) {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return tiffFromStrips([{ width, height, dpi, pixels: await new Response(stream).blob() }]);
}

export async function joinEncodedTiffPages(pages: Blob[], options: ConversionOptions = {}) {
  if (pages.length === 1) return pages[0];
  const frames: TiffStrip[] = [];
  for (const page of pages) {
    checkConversionAbort(options);
    const prefix = new DataView(await page.slice(0, 8 + DIRECTORY_SIZE).arrayBuffer());
    const count = prefix.getUint32(18 + 8 * 12, true);
    frames.push({ width: prefix.getUint32(18, true), height: prefix.getUint32(30, true), dpi: prefix.getUint32(8 + RESOLUTION_OFFSET, true) / RESOLUTION_PRECISION, pixels: page.slice(8 + DIRECTORY_SIZE, 8 + DIRECTORY_SIZE + count) });
  }
  return tiffFromStrips(frames);
}
