export type ImageInfo = { width: number; height: number; orientation: number; components: number; resolutions: (number | undefined)[] };

export const DEFAULT_IMAGE_DPI = 96;
const EXIF_PLACEHOLDER_DPI = 72;
const CM_PER_INCH = 2.54;
const INCHES_PER_METRE = 100 / CM_PER_INCH;

const usable = (dpi: number | undefined) => dpi !== undefined && Number.isFinite(dpi) && dpi >= 30 && dpi <= 4800 ? Math.round(dpi * 100) / 100 : undefined;
const same = (x: number | undefined, y: number | undefined) => x !== undefined && y !== undefined && Math.abs(x - y) <= 1;
const ascii = (bytes: Uint8Array, start: number, count: number) => String.fromCharCode(...bytes.subarray(start, start + count));

type Directory = Map<number, number[]>;

function tiffDirectories(bytes: Uint8Array): Directory[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 8) return [];
  const little = view.getUint16(0) === 0x4949;
  if (!little && view.getUint16(0) !== 0x4d4d) return [];
  const directories: Directory[] = [];
  const seen = new Set<number>();
  let offset = view.getUint32(4, little);
  let used = 0;
  while (offset >= 8 && offset + 2 <= bytes.length && !seen.has(offset)) {
    seen.add(offset);
    const count = view.getUint16(offset, little);
    used += 6 + count * 12;
    if (offset + 2 + count * 12 > bytes.length || used > bytes.length) break;
    const entries: Directory = new Map();
    for (let entry = offset + 2; entry < offset + 2 + count * 12; entry += 12) {
      const type = view.getUint16(entry + 2, little);
      if (type === 3) entries.set(view.getUint16(entry, little), [view.getUint16(entry + 8, little)]);
      else if (type === 4) entries.set(view.getUint16(entry, little), [view.getUint32(entry + 8, little)]);
      else if (type === 5) {
        const at = view.getUint32(entry + 8, little);
        if (at + 8 <= bytes.length) entries.set(view.getUint16(entry, little), [view.getUint32(at, little), view.getUint32(at + 4, little)]);
      }
    }
    directories.push(entries);
    const next = offset + 2 + count * 12;
    offset = next + 4 <= bytes.length ? view.getUint32(next, little) : 0;
  }
  return directories;
}

function directoryDpi(directory: Directory): number | undefined {
  const read = (tag: number) => { const value = directory.get(tag); return value?.[1] ? value[0] / value[1] : undefined; };
  const x = read(282);
  const unit = directory.get(296)?.[0] ?? 2;
  if (x === undefined || !same(x, read(283) ?? x) || unit === 1) return undefined;
  return usable(unit === 3 ? x * CM_PER_INCH : x);
}

function jpegInfo(bytes: Uint8Array): ImageInfo | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let orientation = 1;
  let density: number | undefined;
  let exif: number | undefined;
  for (let pos = 2; pos + 4 <= bytes.length;) {
    if (bytes[pos] !== 0xff) return null;
    const marker = bytes[pos + 1];
    if (marker === 0xff) { pos++; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { pos += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = view.getUint16(pos + 2);
    if (length < 2 || pos + 2 + length > bytes.length) return null;
    const start = pos + 4;
    if (marker === 0xe0 && length >= 14 && ascii(bytes, start, 5) === 'JFIF\0') {
      const unit = bytes[start + 7];
      const x = view.getUint16(start + 8);
      if (unit && same(x, view.getUint16(start + 10))) density = usable(unit === 2 ? x * CM_PER_INCH : x);
    } else if (marker === 0xe1 && length > 16 && ascii(bytes, start, 6) === 'Exif\0\0') {
      const directory = tiffDirectories(bytes.subarray(start + 6, pos + 2 + length))[0];
      const turn = directory?.get(274)?.[0] ?? 1;
      if (turn >= 1 && turn <= 8) orientation = turn;
      const dpi = directory && directoryDpi(directory);
      if (dpi !== EXIF_PLACEHOLDER_DPI) exif = dpi;
    } else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 8) {
      const width = view.getUint16(start + 3);
      const height = view.getUint16(start + 1);
      return width && height ? { width, height, orientation, components: bytes[start + 5], resolutions: [exif ?? density] } : null;
    }
    pos += 2 + length;
  }
  return null;
}

function pngInfo(bytes: Uint8Array): ImageInfo {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let dpi: number | undefined;
  for (let pos = 8; pos + 12 <= bytes.length; pos += 12 + view.getUint32(pos)) {
    const type = ascii(bytes, pos + 4, 4);
    if (type === 'IDAT') break;
    if (type === 'pHYs' && pos + 17 <= bytes.length && bytes[pos + 16] === 1 && view.getUint32(pos + 8) === view.getUint32(pos + 12)) dpi = usable(view.getUint32(pos + 8) / INCHES_PER_METRE);
  }
  return { width: view.getUint32(16), height: view.getUint32(20), orientation: 1, components: 4, resolutions: [dpi] };
}

function webpInfo(bytes: Uint8Array): ImageInfo | null {
  const kind = ascii(bytes, 12, 4);
  const at = (position: number) => bytes[position] ?? 0;
  let width = 0;
  let height = 0;
  if (kind === 'VP8X') {
    width = 1 + at(24) + at(25) * 256 + at(26) * 65536;
    height = 1 + at(27) + at(28) * 256 + at(29) * 65536;
  } else if (kind === 'VP8L') {
    width = 1 + at(21) + (at(22) & 63) * 256;
    height = 1 + (at(22) >> 6) + at(23) * 4 + (at(24) & 15) * 1024;
  } else if (kind === 'VP8 ') {
    width = at(26) + (at(27) & 63) * 256;
    height = at(28) + (at(29) & 63) * 256;
  }
  return width && height ? { width, height, orientation: 1, components: 4, resolutions: [undefined] } : null;
}

function heifInfo(bytes: Uint8Array): ImageInfo | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let best: ImageInfo | null = null;
  for (let pos = 8; pos + 16 <= Math.min(bytes.length, 1_000_000); pos++) {
    if (bytes[pos] !== 0x69 || ascii(bytes, pos, 4) !== 'ispe') continue;
    const width = view.getUint32(pos + 8);
    const height = view.getUint32(pos + 12);
    if (width && height && width < 65536 && height < 65536 && (!best || width * height > best.width * best.height)) best = { width, height, orientation: 1, components: 4, resolutions: [undefined] };
  }
  return best;
}

export function readImageInfo(bytes: Uint8Array): ImageInfo | null {
  if (bytes.length < 30) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegInfo(bytes);
  if (view.getUint32(0) === 0x89504e47) return pngInfo(bytes);
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return webpInfo(bytes);
  if (ascii(bytes, 4, 4) === 'ftyp') return heifInfo(bytes);
  if (ascii(bytes, 0, 2) === 'BM' && bytes.length >= 46 && view.getUint32(14, true) >= 40) {
    const x = view.getInt32(38, true) / INCHES_PER_METRE;
    return { width: Math.abs(view.getInt32(18, true)), height: Math.abs(view.getInt32(22, true)), orientation: 1, components: 3, resolutions: [same(x, view.getInt32(42, true) / INCHES_PER_METRE) ? usable(x) : undefined] };
  }
  const directories = tiffDirectories(bytes).filter((entry) => !((entry.get(254)?.[0] ?? 0) & 5) && entry.get(255)?.[0] !== 2);
  if (!directories.length) return null;
  const largest = directories.reduce((best, entry) => (entry.get(256)?.[0] ?? 0) * (entry.get(257)?.[0] ?? 0) > (best.get(256)?.[0] ?? 0) * (best.get(257)?.[0] ?? 0) ? entry : best);
  return { width: largest.get(256)?.[0] ?? 0, height: largest.get(257)?.[0] ?? 0, orientation: 1, components: 4, resolutions: directories.map(directoryDpi) };
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export async function withImageResolution(blob: Blob, dpi: number): Promise<Blob> {
  const head = new Uint8Array(await blob.slice(0, 33).arrayBuffer());
  if (blob.type === 'image/png' && head.length === 33 && ascii(head, 12, 4) === 'IHDR') {
    const chunk = new Uint8Array(21);
    const view = new DataView(chunk.buffer);
    const perMetre = Math.round(dpi * INCHES_PER_METRE);
    view.setUint32(0, 9);
    chunk.set([0x70, 0x48, 0x59, 0x73], 4);
    view.setUint32(8, perMetre);
    view.setUint32(12, perMetre);
    chunk[16] = 1;
    view.setUint32(17, crc32(chunk.subarray(4, 17)));
    return new Blob([head, chunk, blob.slice(33)], { type: blob.type });
  }
  if (blob.type === 'image/jpeg' && head[0] === 0xff && head[1] === 0xd8) {
    const header = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 1, 0, 0, 0, 0, 0, 0]);
    const view = new DataView(header.buffer);
    view.setUint16(14, Math.round(dpi));
    view.setUint16(16, Math.round(dpi));
    const existing = head[2] === 0xff && head[3] === 0xe0 && ascii(head, 6, 5) === 'JFIF\0' ? 4 + head[4] * 256 + head[5] : 2;
    return new Blob([header, blob.slice(existing)], { type: blob.type });
  }
  return blob;
}
