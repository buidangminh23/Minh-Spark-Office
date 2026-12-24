const NO_FILL_KEYWORDS = new Set(['', 'none', 'transparent']);
const CSS_COLOR_PATTERN = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi;
const NAMED_COLORS: Record<string, string> = {
  black: '000000',
  white: 'FFFFFF',
  red: 'FF0000',
  green: '008000',
  blue: '0000FF',
  yellow: 'FFFF00',
  gray: '808080',
  grey: '808080',
  orange: 'FFA500',
  purple: '800080',
};

const toHexByte = (value: number) =>
  Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0').toUpperCase();

function parseHexColor(value: string): string | null {
  const hex = value.slice(1);
  if (!/^[0-9a-f]+$/i.test(hex)) return null;
  if (hex.length === 3 || hex.length === 4) {
    if (hex.length === 4 && hex[3] === '0') return null;
    return hex.slice(0, 3).split('').map((c) => c + c).join('').toUpperCase();
  }
  if (hex.length === 6) return hex.toUpperCase();
  if (hex.length === 8) return hex.slice(6, 8) === '00' ? null : hex.slice(0, 6).toUpperCase();
  return null;
}

function parseRgbColor(value: string): string | null {
  const parts = value.match(/-?\d*\.?\d+%?/g);
  if (!parts || parts.length < 3) return null;
  const channel = (part: string) => (part.endsWith('%') ? (parseFloat(part) / 100) * 255 : parseFloat(part));
  if (parts.length >= 4) {
    const alpha = parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
    if (alpha <= 0) return null;
  }
  return parts.slice(0, 3).map((part) => toHexByte(channel(part))).join('');
}

export function parseCssColor(color: string | undefined | null): string | null {
  const value = (color ?? '').trim().toLowerCase();
  if (NO_FILL_KEYWORDS.has(value)) return null;
  if (value.startsWith('#')) return parseHexColor(value);
  if (value.startsWith('rgb')) return parseRgbColor(value);
  return NAMED_COLORS[value] ?? null;
}

export function cssAlpha(color: string | undefined | null): number {
  const alpha = /^rgba?\([^)]*[,/]\s*([\d.]+)(%?)\s*\)$/i.exec((color ?? '').trim());
  if (!alpha || (color!.match(/-?\d*\.?\d+%?/g)?.length ?? 0) < 4) return 1;
  return Math.min(1, Number(alpha[1]) / (alpha[2] ? 100 : 1));
}

export function approximateGradientColor(gradient: string | undefined | null): string | null {
  const stops = (gradient ?? '').match(CSS_COLOR_PATTERN) ?? [];
  const colors = stops.map((stop) => parseCssColor(stop)).filter((hex): hex is string => hex !== null);
  if (colors.length === 0) return null;
  const sum = [0, 0, 0];
  for (const hex of colors) {
    for (let i = 0; i < 3; i++) sum[i] += parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return sum.map((total) => toHexByte(total / colors.length)).join('');
}
