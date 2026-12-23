type Rgb = [number, number, number];
type Hsl = [number, number, number];
export type ColorModifier = { name: string; val?: string };

const clampByte = (value: number) => Math.max(0, Math.min(255, value));
const clampUnit = (value: number) => Math.max(0, Math.min(1, value));

export function rgbToHsl([r, g, b]: number[]): Hsl {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const light = (max + min) / 2;
  if (max === min) return [0, 0, light];
  const delta = max - min;
  const sat = light > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  const hue = max === rn ? (gn - bn) / delta + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / delta + 2 : (rn - gn) / delta + 4;
  return [hue / 6, sat, light];
}

export function hslToRgb([h, s, l]: number[]): Rgb {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number) => {
    const value = ((t % 1) + 1) % 1;
    if (value < 1 / 6) return p + (q - p) * 6 * value;
    if (value < 1 / 2) return q;
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
    return p;
  };
  return [channel(h + 1 / 3) * 255, channel(h) * 255, channel(h - 1 / 3) * 255];
}

const toLinear = (value: number) => {
  const unit = clampByte(value) / 255;
  return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
};

const fromLinear = (value: number) => {
  const unit = clampUnit(value);
  return 255 * (unit <= 0.0031308 ? unit * 12.92 : 1.055 * unit ** (1 / 2.4) - 0.055);
};

const linearly = (rgb: Rgb, change: (value: number, index: number) => number): Rgb => [0, 1, 2].map((index) => fromLinear(change(toLinear(rgb[index]), index))) as Rgb;

const HSL_PART: Record<string, number> = { hue: 0, sat: 1, lum: 2 };
const RGB_PART: Record<string, number> = { red: 0, green: 1, blue: 2 };

export const tintRgb = (rgb: Rgb, amount: number): Rgb => linearly(rgb, (value) => value * amount + 1 - amount);

export function applyColorModifier(rgb: Rgb, { name, val }: ColorModifier): Rgb {
  const raw = Number(val);
  const amount = val !== undefined && Number.isFinite(raw) ? raw / 100000 : 1;
  if (name === 'tint') return tintRgb(rgb, amount);
  if (name === 'shade') return linearly(rgb, (value) => value * amount);
  if (name === 'inv') return linearly(rgb, (value) => 1 - value);
  if (name === 'gamma') return rgb.map((value) => fromLinear(clampByte(value) / 255)) as Rgb;
  if (name === 'invGamma') return rgb.map((value) => 255 * toLinear(value)) as Rgb;
  if (name === 'gray') {
    const level = rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11;
    return [level, level, level];
  }
  if (name === 'comp') {
    const [h, s, l] = rgbToHsl(rgb);
    return hslToRgb([h + 0.5, s, l]);
  }
  const match = /^(hue|sat|lum|red|green|blue)(Mod|Off)?$/.exec(name);
  if (!match || val === undefined || !Number.isFinite(raw)) return rgb;
  const [, part, operation] = match;
  const adjust = (current: number, value: number) => (operation === 'Mod' ? current * value : operation === 'Off' ? current + value : value);
  if (part in RGB_PART) return linearly(rgb, (value, index) => (index === RGB_PART[part] ? adjust(value, amount) : value));
  const hsl = rgbToHsl(rgb);
  const index = HSL_PART[part];
  hsl[index] = adjust(hsl[index], part === 'hue' && operation !== 'Mod' ? raw / 21600000 : amount);
  hsl[1] = Math.max(0, hsl[1]);
  hsl[2] = clampUnit(hsl[2]);
  return hslToRgb(hsl).map(clampByte) as Rgb;
}
