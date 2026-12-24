import { IMAGE_EXTENSIONS_PATTERN } from '../../lib/imageFormatNames';

const TYPE_EXTENSIONS: Record<string, string[]> = {
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg', 'jfif', 'jpe'],
  'image/webp': ['webp'],
  'image/gif': ['gif'],
  'image/svg+xml': ['svg', 'svgz'],
  'image/bmp': ['bmp', 'dib'],
  'image/x-icon': ['ico'],
  'image/avif': ['avif'],
};
const DECODED_ON_OPEN = ['heic', 'heif', 'tif', 'tiff'];

const imageExtension = (title: string) => IMAGE_EXTENSIONS_PATTERN.exec(title)?.[1]?.toLowerCase() ?? '';

export function imageBaseName(title: string): string {
  return title.replace(IMAGE_EXTENSIONS_PATTERN, '').trim() || 'hinh-anh';
}

export function imageNameForType(title: string, mime: string): string {
  const extension = imageExtension(title);
  const allowed = TYPE_EXTENSIONS[mime];
  if (!extension || !allowed || allowed.includes(extension)) return title;
  return `${title.slice(0, -extension.length)}${allowed[0]}`;
}

export function imageTypeLabel(title: string, mime: string): string {
  const extension = imageExtension(title);
  const allowed = TYPE_EXTENSIONS[mime];
  if (extension && (!allowed || allowed.includes(extension) || DECODED_ON_OPEN.includes(extension))) return extension.toUpperCase();
  return allowed?.[0].toUpperCase() ?? 'IMG';
}

export function dataUrlMime(url: string, fallback: string): string {
  return /^data:([^;,]+)/.exec(url)?.[1] ?? fallback;
}

export function dataUrlBytes(url: string, fallback: number): number {
  const match = /^data:[^,]*;base64,/.exec(url.slice(0, 200));
  if (!match) return fallback;
  const padding = url.endsWith('==') ? 2 : url.endsWith('=') ? 1 : 0;
  return Math.floor(((url.length - match[0].length) * 3) / 4) - padding;
}
