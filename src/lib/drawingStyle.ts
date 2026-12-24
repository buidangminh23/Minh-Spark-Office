import { child, childrenOf, descendants, localName, path, type XmlNode } from './miniXml';
import { applyColorModifier, hslToRgb } from './ooxmlColor';

const EMU_PER_PT = 12700;

export interface Theme {
  colors: Record<string, string>;
  majorFont: string;
  minorFont: string;
  lineWidths: number[];
}

export interface ColorContext {
  theme: Theme;
  clrMap: Record<string, string>;
}

export const PRESET_COLORS: Record<string, string> = {
  aliceblue: 'F0F8FF',
  antiquewhite: 'FAEBD7',
  aqua: '00FFFF',
  aquamarine: '7FFFD4',
  azure: 'F0FFFF',
  beige: 'F5F5DC',
  bisque: 'FFE4C4',
  black: '000000',
  blanchedalmond: 'FFEBCD',
  blue: '0000FF',
  blueviolet: '8A2BE2',
  brown: 'A52A2A',
  burlywood: 'DEB887',
  cadetblue: '5F9EA0',
  chartreuse: '7FFF00',
  chocolate: 'D2691E',
  coral: 'FF7F50',
  cornflowerblue: '6495ED',
  cornsilk: 'FFF8DC',
  crimson: 'DC143C',
  cyan: '00FFFF',
  darkblue: '00008B',
  darkcyan: '008B8B',
  darkgoldenrod: 'B8860B',
  darkgray: 'A9A9A9',
  darkgreen: '006400',
  darkgrey: 'A9A9A9',
  darkkhaki: 'BDB76B',
  darkmagenta: '8B008B',
  darkolivegreen: '556B2F',
  darkorange: 'FF8C00',
  darkorchid: '9932CC',
  darkred: '8B0000',
  darksalmon: 'E9967A',
  darkseagreen: '8FBC8F',
  darkslateblue: '483D8B',
  darkslategray: '2F4F4F',
  darkslategrey: '2F4F4F',
  darkturquoise: '00CED1',
  darkviolet: '9400D3',
  deeppink: 'FF1493',
  deepskyblue: '00BFFF',
  dimgray: '696969',
  dimgrey: '696969',
  dodgerblue: '1E90FF',
  firebrick: 'B22222',
  floralwhite: 'FFFAF0',
  forestgreen: '228B22',
  fuchsia: 'FF00FF',
  gainsboro: 'DCDCDC',
  ghostwhite: 'F8F8FF',
  gold: 'FFD700',
  goldenrod: 'DAA520',
  gray: '808080',
  green: '008000',
  greenyellow: 'ADFF2F',
  grey: '808080',
  honeydew: 'F0FFF0',
  hotpink: 'FF69B4',
  indianred: 'CD5C5C',
  indigo: '4B0082',
  ivory: 'FFFFF0',
  khaki: 'F0E68C',
  lavender: 'E6E6FA',
  lavenderblush: 'FFF0F5',
  lawngreen: '7CFC00',
  lemonchiffon: 'FFFACD',
  lightblue: 'ADD8E6',
  lightcoral: 'F08080',
  lightcyan: 'E0FFFF',
  lightgoldenrodyellow: 'FAFAD2',
  lightgray: 'D3D3D3',
  lightgreen: '90EE90',
  lightgrey: 'D3D3D3',
  lightpink: 'FFB6C1',
  lightsalmon: 'FFA07A',
  lightseagreen: '20B2AA',
  lightskyblue: '87CEFA',
  lightslategray: '778899',
  lightslategrey: '778899',
  lightsteelblue: 'B0C4DE',
  lightyellow: 'FFFFE0',
  lime: '00FF00',
  limegreen: '32CD32',
  linen: 'FAF0E6',
  magenta: 'FF00FF',
  maroon: '800000',
  mediumaquamarine: '66CDAA',
  mediumblue: '0000CD',
  mediumorchid: 'BA55D3',
  mediumpurple: '9370DB',
  mediumseagreen: '3CB371',
  mediumslateblue: '7B68EE',
  mediumspringgreen: '00FA9A',
  mediumturquoise: '48D1CC',
  mediumvioletred: 'C71585',
  midnightblue: '191970',
  mintcream: 'F5FFFA',
  mistyrose: 'FFE4E1',
  moccasin: 'FFE4B5',
  navajowhite: 'FFDEAD',
  navy: '000080',
  oldlace: 'FDF5E6',
  olive: '808000',
  olivedrab: '6B8E23',
  orange: 'FFA500',
  orangered: 'FF4500',
  orchid: 'DA70D6',
  palegoldenrod: 'EEE8AA',
  palegreen: '98FB98',
  paleturquoise: 'AFEEEE',
  palevioletred: 'DB7093',
  papayawhip: 'FFEFD5',
  peachpuff: 'FFDAB9',
  peru: 'CD853F',
  pink: 'FFC0CB',
  plum: 'DDA0DD',
  powderblue: 'B0E0E6',
  purple: '800080',
  rebeccapurple: '663399',
  red: 'FF0000',
  rosybrown: 'BC8F8F',
  royalblue: '4169E1',
  saddlebrown: '8B4513',
  salmon: 'FA8072',
  sandybrown: 'F4A460',
  seagreen: '2E8B57',
  seashell: 'FFF5EE',
  sienna: 'A0522D',
  silver: 'C0C0C0',
  skyblue: '87CEEB',
  slateblue: '6A5ACD',
  slategray: '708090',
  slategrey: '708090',
  snow: 'FFFAFA',
  springgreen: '00FF7F',
  steelblue: '4682B4',
  tan: 'D2B48C',
  teal: '008080',
  thistle: 'D8BFD8',
  tomato: 'FF6347',
  turquoise: '40E0D0',
  violet: 'EE82EE',
  wheat: 'F5DEB3',
  white: 'FFFFFF',
  whitesmoke: 'F5F5F5',
  yellow: 'FFFF00',
  yellowgreen: '9ACD32',
};

const presetColor = (name: string) =>
  PRESET_COLORS[name.toLowerCase().replace(/^dk/, 'dark').replace(/^lt/, 'light').replace(/^med(?!ium)/, 'medium')] ?? '000000';

export const DEFAULT_THEME: Theme = {
  colors: {
    dk1: '000000',
    lt1: 'FFFFFF',
    dk2: '44546A',
    lt2: 'E7E6E6',
    accent1: '4472C4',
    accent2: 'ED7D31',
    accent3: 'A5A5A5',
    accent4: 'FFC000',
    accent5: '5B9BD5',
    accent6: '70AD47',
    hlink: '0563C1',
    folHlink: '954F72',
  },
  majorFont: 'Calibri Light',
  minorFont: 'Calibri',
  lineWidths: [0.5, 1, 1.5],
};
export const DEFAULT_CLR_MAP: Record<string, string> = {
  bg1: 'lt1',
  tx1: 'dk1',
  bg2: 'lt2',
  tx2: 'dk2',
};
export function hexToRgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}

export function rgbToHex(rgb: number[]): string {
  return rgb
    .map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

export interface Rgba {
  hex: string;
  alpha: number;
}

export function readColorNode(node: XmlNode | undefined, ctx: ColorContext, phColor?: Rgba): Rgba | undefined {
  if (!node) return undefined;
  let hex: string | undefined;
  let alpha = 1;
  const key = node.attrs.val ?? '';
  const kind = localName(node.name);
  if (kind === 'srgbClr') hex = node.attrs.val;
  else if (kind === 'sysClr') hex = node.attrs.lastClr ?? (node.attrs.val === 'window' ? 'FFFFFF' : '000000');
  else if (kind === 'prstClr') hex = presetColor(node.attrs.val ?? '');
  else if (kind === 'scrgbClr') {
    const part = (name: string) => (parseInt(node.attrs[name] ?? '0', 10) / 100000) * 255;
    hex = rgbToHex(applyColorModifier([part('r'), part('g'), part('b')], { name: 'gamma' }));
  } else if (kind === 'hslClr') {
    const part = (name: string, whole: number) => (parseInt(node.attrs[name] ?? '0', 10) || 0) / whole;
    hex = rgbToHex(hslToRgb([part('hue', 21600000), part('sat', 100000), part('lum', 100000)]));
  } else if (kind === 'schemeClr') {
    if (key === 'phClr') {
      if (!phColor) return undefined;
      hex = phColor.hex;
      alpha = phColor.alpha;
    } else {
      hex = ctx.theme.colors[ctx.clrMap[key] ?? key];
    }
  }
  if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return undefined;
  let rgb = hexToRgb(hex);
  for (const modifier of node.children) {
    const name = localName(modifier.name);
    const amount = parseInt(modifier.attrs.val ?? '100000', 10) / 100000;
    if (name === 'alpha' || name === 'alphaMod') alpha = name === 'alpha' && key !== 'phClr' ? amount : alpha * amount;
    else if (name === 'alphaOff') alpha = Math.max(0, Math.min(1, alpha + amount));
    else rgb = applyColorModifier(rgb, { name, val: modifier.attrs.val });
  }
  return { hex: rgbToHex(rgb), alpha };
}

export function readColor(parent: XmlNode | undefined, ctx: ColorContext, phColor?: Rgba): Rgba | undefined {
  if (!parent) return undefined;
  for (const node of parent.children) {
    if (/Clr$/.test(node.name)) return readColorNode(node, ctx, phColor);
  }
  return undefined;
}

export function css(color: Rgba): string {
  if (color.alpha >= 0.995) return `#${color.hex}`;
  const [r, g, b] = hexToRgb(color.hex);
  return `rgba(${r}, ${g}, ${b}, ${Math.round(color.alpha * 100) / 100})`;
}

export type Fill =
  | { kind: 'solid'; color: Rgba }
  | { kind: 'gradient'; css: string }
  | { kind: 'image'; relId: string }
  | { kind: 'none' };

export function readFill(container: XmlNode | undefined, ctx: ColorContext, phColor?: Rgba): Fill | undefined {
  if (!container) return undefined;
  for (const node of container.children) {
    const kind = localName(node.name);
    if (kind === 'noFill') return { kind: 'none' };
    if (kind === 'solidFill') {
      const color = readColor(node, ctx, phColor);
      return color ? { kind: 'solid', color } : undefined;
    }
    if (kind === 'gradFill') {
      const stops = childrenOf(child(node, 'a:gsLst'), 'a:gs')
        .map((stop) => ({ pos: parseInt(stop.attrs.pos ?? '0', 10) / 1000, color: readColor(stop, ctx, phColor) }))
        .filter((stop): stop is { pos: number; color: Rgba } => stop.color !== undefined)
        .sort((a, b) => a.pos - b.pos);
      if (stops.length === 0) return undefined;
      if (stops.length === 1) return { kind: 'solid', color: stops[0].color };
      const list = stops.map((stop) => `${css(stop.color)} ${Math.round(stop.pos)}%`).join(', ');
      if (child(node, 'a:path')) return { kind: 'gradient', css: `radial-gradient(circle, ${list})` };
      const angle = parseInt(child(node, 'a:lin')?.attrs.ang ?? '5400000', 10) / 60000;
      return { kind: 'gradient', css: `linear-gradient(${Math.round(angle + 90) % 360}deg, ${list})` };
    }
    if (kind === 'blipFill') {
      const relId = child(node, 'a:blip')?.attrs['r:embed'];
      return relId ? { kind: 'image', relId } : undefined;
    }
    if (kind === 'pattFill') {
      const color = readColor(child(node, 'a:fgClr'), ctx, phColor);
      return color ? { kind: 'solid', color } : undefined;
    }
  }
  return undefined;
}

export interface Line {
  color?: Rgba;
  width: number;
  dash?: 'dashed' | 'dotted';
  head: boolean;
  tail: boolean;
  none: boolean;
}

export function readLine(ln: XmlNode | undefined, ctx: ColorContext, phColor?: Rgba): Line | undefined {
  if (!ln) return undefined;
  const fill = readFill(ln, ctx, phColor);
  const dashName = child(ln, 'a:prstDash')?.attrs.val ?? '';
  const end = (name: string) => {
    const type = child(ln, name)?.attrs.type;
    return type !== undefined && type !== 'none';
  };
  return {
    color: fill?.kind === 'solid' ? fill.color : undefined,
    width: ln.attrs.w ? parseInt(ln.attrs.w, 10) / EMU_PER_PT : Number.NaN,
    dash: /dot/i.test(dashName) ? 'dotted' : /dash/i.test(dashName) ? 'dashed' : undefined,
    head: end('a:headEnd'),
    tail: end('a:tailEnd'),
    none: fill?.kind === 'none',
  };
}

export function parseTheme(doc: XmlNode | undefined): Theme {
  const scheme = descendants(doc, 'a:clrScheme')[0];
  if (!scheme) return DEFAULT_THEME;
  const colors: Record<string, string> = { ...DEFAULT_THEME.colors };
  for (const entry of scheme.children) {
    const value = entry.children[0];
    const hex = value?.attrs.val && /^[0-9a-f]{6}$/i.test(value.attrs.val) ? value.attrs.val : value?.attrs.lastClr;
    if (hex) colors[localName(entry.name)] = hex.toUpperCase();
  }
  const fonts = descendants(doc, 'a:fontScheme')[0];
  const lineWidths = childrenOf(descendants(doc, 'a:lnStyleLst')[0], 'a:ln').map(
    (node) => parseInt(node.attrs.w ?? '12700', 10) / EMU_PER_PT
  );
  return {
    colors,
    majorFont: path(fonts, 'a:majorFont', 'a:latin')?.attrs.typeface || DEFAULT_THEME.majorFont,
    minorFont: path(fonts, 'a:minorFont', 'a:latin')?.attrs.typeface || DEFAULT_THEME.minorFont,
    lineWidths: lineWidths.length > 0 ? lineWidths : DEFAULT_THEME.lineWidths,
  };
}
