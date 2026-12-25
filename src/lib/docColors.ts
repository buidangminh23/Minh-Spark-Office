import { PRESET_COLORS } from './drawingStyle';

const channel = (value: string) => Math.min(255, Math.max(0, Math.round(value.endsWith('%') ? parseFloat(value) * 2.55 : Number(value))));

export function colorHex(color: unknown): string | null {
  const value = String(color ?? '').trim().toLowerCase();
  const short = /^#([0-9a-f]{3})([0-9a-f])?$/.exec(value);
  if (short) return short[2] === '0' ? null : Array.from(short[1], (digit) => digit + digit).join('');
  const long = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(value);
  if (long) return long[2] === '00' ? null : long[1];
  const parts = /^rgba?\(([^)]+)\)$/.exec(value)?.[1].split(/[\s,/]+/).filter(Boolean);
  if (parts && parts.length >= 3) {
    if (parts[3] !== undefined && parseFloat(parts[3]) === 0) return null;
    const channels = parts.slice(0, 3).map(channel);
    return channels.every(Number.isFinite) ? channels.map((part) => part.toString(16).padStart(2, '0')).join('') : null;
  }
  return Object.hasOwn(PRESET_COLORS, value) ? PRESET_COLORS[value].toLowerCase() : null;
}
