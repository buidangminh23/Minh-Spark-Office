import { DEFAULT_THEME_COLORS } from './xlsxExtras';
import { normalizeHexColor } from './xlsxShared';

export const INDEXED_PALETTE = [
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080',
  '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF',
  '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF',
  '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99',
  '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696',
  '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333',
];
export const SYSTEM_FOREGROUND_INDEX = 64;
export const SYSTEM_BACKGROUND_INDEX = 65;
const INDEXED_COLORS: Record<number, string> = { ...INDEXED_PALETTE, [SYSTEM_FOREGROUND_INDEX]: '000000', [SYSTEM_BACKGROUND_INDEX]: 'FFFFFF' };

export type FileColor = { argb?: string; theme?: number; indexed?: number; tint?: number };

export const BORDER_TO_UNIVER: Record<string, number> = {
  thin: 1, hair: 2, dotted: 3, dashed: 4, dashDot: 5, dashDotDot: 6, double: 7, medium: 8,
  mediumDashed: 9, mediumDashDot: 10, mediumDashDotDot: 11, slantDashDot: 12, thick: 13,
};
export const BORDER_FROM_UNIVER = Object.fromEntries(Object.entries(BORDER_TO_UNIVER).map(([key, value]) => [value, key])) as Record<number, string>;

export const applyTint = (hex: string, tint = 0) => {
  if (!tint) return hex;
  const [red, green, blue] = [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
  if ([red, green, blue].some(Number.isNaN)) return hex;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;
  let lightness = (max + min) / 2;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  let hue = 0;
  if (delta !== 0) {
    if (max === red) hue = ((green - blue) / delta + 6) % 6;
    else if (max === green) hue = (blue - red) / delta + 2;
    else hue = (red - green) / delta + 4;
  }
  lightness = tint < 0 ? lightness * (1 + tint) : lightness * (1 - tint) + tint;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const second = chroma * (1 - Math.abs((hue % 2) - 1));
  const base = lightness - chroma / 2;
  const sector = Math.floor(hue) % 6;
  const [r, g, b] = [[chroma, second, 0], [second, chroma, 0], [0, chroma, second], [0, second, chroma], [second, 0, chroma], [chroma, 0, second]][sector];
  return [r, g, b].map((channel) => Math.max(0, Math.min(255, Math.round((channel + base) * 255))).toString(16).padStart(2, '0')).join('').toUpperCase();
};

export const readColor = (color?: FileColor, theme: readonly string[] = DEFAULT_THEME_COLORS) => {
  if (!color) return undefined;
  if (color.argb) return normalizeHexColor(color.argb);
  if (color.theme !== undefined) return `#${applyTint(theme[color.theme] ?? '000000', color.tint)}`;
  if (color.indexed !== undefined && INDEXED_COLORS[color.indexed]) return `#${INDEXED_COLORS[color.indexed]}`;
  return undefined;
};

export const readFillColor = (color?: FileColor, theme?: readonly string[]) =>
  color?.indexed === SYSTEM_FOREGROUND_INDEX || color?.indexed === SYSTEM_BACKGROUND_INDEX ? undefined : readColor(color, theme);

const numeric = (value: string | undefined) => (value === undefined || !Number.isFinite(Number(value)) ? undefined : Number(value));

export const colorAttributes = (attrs: Record<string, string> | undefined): FileColor | undefined => attrs && ({
  ...(attrs.rgb && { argb: attrs.rgb }),
  ...(numeric(attrs.theme) !== undefined && { theme: numeric(attrs.theme) }),
  ...(numeric(attrs.indexed) !== undefined && { indexed: numeric(attrs.indexed) }),
  ...(numeric(attrs.tint) !== undefined && { tint: numeric(attrs.tint) }),
});

export const withoutThemeColors = (xml: string, theme: readonly string[]) => xml.replace(/<((?:x14:)?\w*[cC]olor)\b([^>]*?)\btheme="(\d+)"([^>]*?)(\/?)>/g, (_, name: string, before: string, index: string, after: string, close: string) => {
  const rest = `${before}${after}`;
  const tint = Number(/\btint="([^"]*)"/.exec(rest)?.[1] ?? 0);
  return `<${name} rgb="FF${(readColor({ theme: Number(index), tint }, theme) ?? '#000000').slice(1)}"${close}>`;
});

export const toArgb = (rgb?: string | null) => {
  if (!rgb) return undefined;
  const value = rgb.replace('#', '').trim();
  if (/^[0-9a-f]{6}$/i.test(value)) return `FF${value.toUpperCase()}`;
  if (/^[0-9a-f]{3}$/i.test(value)) return `FF${value.split('').map((char) => char + char).join('').toUpperCase()}`;
  const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(rgb);
  if (match) return `FF${match.slice(1, 4).map((part) => Math.min(255, Number(part)).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  return undefined;
};
