import { child, childrenOf, localName, type XmlNode } from './miniXml';
import presetData from './presetShapes.json';
import { parseSimplePath } from './slideShapes';
import type { ShapeGeometry, ShapeGeometryPath, ShapeGeometryTone } from './slideTypes';

interface RawPath {
  d: string;
  w?: number;
  h?: number;
  f?: string;
  s?: number;
}

export interface RawGeometry {
  a?: string[];
  g?: string[];
  r?: string;
  p: RawPath[];
}

const PRESETS = presetData as Record<string, RawGeometry>;
const RADIAN = Math.PI / (180 * 60000);
const FULL_TURN = 21600000;
const MAX_GUIDES = 4000;

const TONES: Record<string, ShapeGeometryTone> = {
  none: 'none',
  lighten: 'lighten',
  lightenLess: 'lightenLess',
  darken: 'darken',
  darkenLess: 'darkenLess',
};

const COMMANDS: Record<string, { code: string; points: number }> = {
  moveTo: { code: 'M', points: 1 },
  lnTo: { code: 'L', points: 1 },
  cubicBezTo: { code: 'C', points: 3 },
  quadBezTo: { code: 'Q', points: 2 },
};

export const hasPresetGeometry = (name: string | undefined): name is string => name !== undefined && Object.hasOwn(PRESETS, name);

export const presetNames = (): string[] => Object.keys(PRESETS);

function formula(operator: string, x: number, y: number, z: number): number {
  switch (operator) {
    case '*/': return z === 0 ? 0 : (x * y) / z;
    case '+-': return x + y - z;
    case '+/': return z === 0 ? 0 : (x + y) / z;
    case '?:': return x > 0 ? y : z;
    case 'abs': return Math.abs(x);
    case 'at2': return Math.atan2(y, x) / RADIAN;
    case 'cat2': return x * Math.cos(Math.atan2(z, y));
    case 'cos': return x * Math.cos(y * RADIAN);
    case 'max': return Math.max(x, y);
    case 'min': return Math.min(x, y);
    case 'mod': return Math.hypot(x, y, z);
    case 'pin': return y < x ? x : y > z ? z : y;
    case 'sat2': return x * Math.sin(Math.atan2(z, y));
    case 'sin': return x * Math.sin(y * RADIAN);
    case 'sqrt': return Math.sqrt(Math.max(0, x));
    case 'tan': return x * Math.tan(y * RADIAN);
    case 'val': return x;
    default: return 0;
  }
}

function builtInGuides(w: number, h: number): Map<string, number> {
  const ss = Math.min(w, h);
  const guides = new Map<string, number>([
    ['l', 0], ['t', 0], ['r', w], ['b', h], ['w', w], ['h', h], ['hc', w / 2], ['vc', h / 2], ['ss', ss], ['ls', Math.max(w, h)],
    ['cd2', 10800000], ['cd4', 5400000], ['cd8', 2700000], ['3cd4', 16200000], ['3cd8', 8100000], ['5cd8', 13500000], ['7cd8', 18900000],
  ]);
  for (const part of [2, 3, 4, 5, 6, 8, 10, 12, 16, 32]) {
    guides.set(`wd${part}`, w / part);
    guides.set(`hd${part}`, h / part);
    guides.set(`ssd${part}`, ss / part);
  }
  return guides;
}

function ellipseParameter(angle: number, rx: number, ry: number): number {
  const turns = Math.round(angle / (Math.PI * 2));
  const local = angle - turns * Math.PI * 2;
  return Math.atan2(rx * Math.sin(local), ry * Math.cos(local)) + turns * Math.PI * 2;
}

function arcCurves(x: number, y: number, rx: number, ry: number, start: number, sweep: number): number[][] {
  const first = ellipseParameter(start * RADIAN, rx, ry);
  const span = Math.max(-FULL_TURN, Math.min(FULL_TURN, sweep));
  const total = Math.abs(span) === FULL_TURN ? span * RADIAN : ellipseParameter((start + span) * RADIAN, rx, ry) - first;
  if (total === 0) return [];
  const cx = x - rx * Math.cos(first);
  const cy = y - ry * Math.sin(first);
  const pieces = Math.max(1, Math.ceil(Math.abs(total) / (Math.PI / 2) - 1e-9));
  const step = total / pieces;
  const k = (4 / 3) * Math.tan(step / 4);
  return Array.from({ length: pieces }, (_, index) => {
    const a0 = first + step * index;
    const a1 = a0 + step;
    return [
      cx + rx * (Math.cos(a0) - k * Math.sin(a0)),
      cy + ry * (Math.sin(a0) + k * Math.cos(a0)),
      cx + rx * (Math.cos(a1) + k * Math.sin(a1)),
      cy + ry * (Math.sin(a1) - k * Math.cos(a1)),
      cx + rx * Math.cos(a1),
      cy + ry * Math.sin(a1),
    ];
  });
}

export function evaluateGeometry(raw: RawGeometry, width: number, height: number, adjustments: Record<string, number> = {}): { paths: ShapeGeometryPath[]; text?: ShapeGeometry['text'] } {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const guides = builtInGuides(w, h);
  const value = (token: string | undefined): number => {
    if (token === undefined) return 0;
    const number = Number(token);
    return Number.isFinite(number) ? number : guides.get(token) ?? 0;
  };
  const define = (line: string) => {
    const [name, operator, x, y, z] = line.split(' ');
    const result = formula(operator, value(x), value(y), value(z));
    guides.set(name, Number.isFinite(result) ? result : 0);
  };
  for (const line of (raw.a ?? []).slice(0, MAX_GUIDES)) {
    define(line);
    const name = line.slice(0, line.indexOf(' '));
    if (Number.isFinite(adjustments[name])) guides.set(name, adjustments[name]);
  }
  (raw.g ?? []).slice(0, MAX_GUIDES).forEach(define);

  const round = (number: number) => Math.round(number * 1000) / 1000 || 0;
  const paths: ShapeGeometryPath[] = [];
  for (const path of raw.p) {
    const spanX = path.w || w;
    const spanY = path.h || h;
    const pair = (x: number, y: number) => `${round((x / spanX) * 100)} ${round((y / spanY) * 100)}`;
    let cursor = [0, 0];
    let origin = [0, 0];
    let started = false;
    const parts: string[] = [];
    for (const command of path.d.split('|')) {
      const [code, ...tokens] = command.split(' ');
      const numbers = tokens.map(value);
      if (code === 'Z') {
        if (started) parts.push('Z');
        cursor = origin;
        continue;
      }
      if (code === 'A') {
        const [rx, ry, start, sweep] = numbers;
        if (!(rx > 0) || !(ry > 0) || !started) continue;
        for (const curve of arcCurves(cursor[0], cursor[1], rx, ry, start, sweep)) {
          parts.push(`C${pair(curve[0], curve[1])} ${pair(curve[2], curve[3])} ${pair(curve[4], curve[5])}`);
          cursor = [curve[4], curve[5]];
        }
        continue;
      }
      if (numbers.length < 2) continue;
      const pairs: string[] = [];
      for (let index = 0; index + 1 < numbers.length; index += 2) pairs.push(pair(numbers[index], numbers[index + 1]));
      cursor = numbers.slice(-2);
      if (code === 'M') origin = cursor;
      parts.push(`${started ? code : 'M'}${started ? pairs.join(' ') : pairs[pairs.length - 1]}`);
      started = true;
    }
    const tone = TONES[path.f ?? ''];
    if (parts.length > 1) paths.push({ d: parts.join(''), ...(tone ? { tone } : {}), ...(path.s === 0 ? { outline: false } : {}) });
  }
  if (!raw.r) return { paths };
  const [left, top, right, bottom] = raw.r.split(' ').map(value);
  const text = { top: round((top / h) * 100), right: round(100 - (right / w) * 100), bottom: round(100 - (bottom / h) * 100), left: round((left / w) * 100) };
  const usable = text.left + text.right < 95 && text.top + text.bottom < 95 && Object.values(text).some(Boolean);
  return usable ? { paths, text } : { paths };
}

export function presetGeometry(name: string | undefined, width: number, height: number, adjustments: Record<string, number> = {}): ShapeGeometry | undefined {
  if (!hasPresetGeometry(name)) return undefined;
  const result = evaluateGeometry(PRESETS[name], width, height, adjustments);
  if (!result.paths.length) return undefined;
  const known = new Set((PRESETS[name].a ?? []).map((line) => line.slice(0, line.indexOf(' '))));
  const adjust = Object.fromEntries(Object.entries(adjustments).filter(([key, amount]) => known.has(key) && Number.isFinite(amount)));
  return { ...result, prst: name, ...(Object.keys(adjust).length ? { adjust } : {}) };
}

export function readAdjustments(prstGeom: XmlNode | undefined): Record<string, number> {
  const result: Record<string, number> = {};
  for (const guide of childrenOf(child(prstGeom, 'a:avLst'), 'a:gd')) {
    const match = /^val\s+(-?\d+(?:\.\d+)?)$/.exec(guide.attrs.fmla?.trim() ?? '');
    if (match && /^\w+$/.test(guide.attrs.name ?? '')) result[guide.attrs.name] = Number(match[1]);
  }
  return result;
}

const guideLines = (list: XmlNode | undefined) =>
  childrenOf(list, 'a:gd').map((guide) => `${guide.attrs.name ?? ''} ${(guide.attrs.fmla ?? '').trim().replace(/\s+/g, ' ')}`);

export function customGeometry(custGeom: XmlNode | undefined, width: number, height: number): ShapeGeometry | undefined {
  const list = child(custGeom, 'a:pathLst');
  if (!list) return undefined;
  const paths = childrenOf(list, 'a:path').map((path): RawPath => {
    const commands: string[] = [];
    for (const node of path.children) {
      const name = localName(node.name);
      if (name === 'close') commands.push('Z');
      else if (name === 'arcTo') commands.push(`A ${['wR', 'hR', 'stAng', 'swAng'].map((key) => node.attrs[key] ?? '0').join(' ')}`);
      else if (COMMANDS[name]) {
        const points = childrenOf(node, 'a:pt');
        if (points.length === COMMANDS[name].points) commands.push(`${COMMANDS[name].code} ${points.map((pt) => `${pt.attrs.x ?? '0'} ${pt.attrs.y ?? '0'}`).join(' ')}`);
      }
    }
    return {
      d: commands.join('|'),
      w: Number(path.attrs.w) || undefined,
      h: Number(path.attrs.h) || undefined,
      f: path.attrs.fill,
      s: ['0', 'false'].includes(path.attrs.stroke ?? '') ? 0 : undefined,
    };
  });
  const rect = child(custGeom, 'a:rect');
  const result = evaluateGeometry({
    a: guideLines(child(custGeom, 'a:avLst')),
    g: guideLines(child(custGeom, 'a:gdLst')),
    p: paths,
    r: rect ? ['l', 't', 'r', 'b'].map((side) => rect.attrs[side] ?? side).join(' ') : undefined,
  }, width, height);
  return result.paths.length ? result : undefined;
}

export function arrowHead(d: string, atEnd: boolean, width: number, height: number, size: number): string | undefined {
  const points = parseSimplePath(d).flatMap(({ points: values }) => {
    const pairs: number[][] = [];
    for (let index = 0; index + 1 < values.length; index += 2) pairs.push([(values[index] / 100) * width, (values[index + 1] / 100) * height]);
    return pairs;
  });
  if (atEnd) points.reverse();
  const tip = points[0];
  const from = points.find((point) => Math.hypot(point[0] - tip[0], point[1] - tip[1]) > 0.5);
  if (!from) return undefined;
  const length = Math.hypot(tip[0] - from[0], tip[1] - from[1]);
  const [ux, uy] = [(tip[0] - from[0]) / length, (tip[1] - from[1]) / length];
  const write = (x: number, y: number) => `${Math.round((x / width) * 1e5) / 1000} ${Math.round((y / height) * 1e5) / 1000}`;
  const base = [tip[0] - ux * size, tip[1] - uy * size];
  return `M${write(tip[0], tip[1])}L${write(base[0] - (uy * size) / 2, base[1] + (ux * size) / 2)}L${write(base[0] + (uy * size) / 2, base[1] - (ux * size) / 2)}Z`;
}
