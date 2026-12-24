import type { MediaPage, MediaTextLine } from './mediaConversion';
import { ruledTables, type PageRule } from './mediaConversionTables';
import { darkTextOnly, type GrayImage } from './ocr/pagePrep';

type Point = [number, number];
type Run = { at: number; from: number; to: number };
type Chain = { runs: Run[]; from: number; to: number; last: number };

const CONTRAST = 40;
const MIN_INK = 0.8;
const MAX_RUNS = 20_000;
const NARROW = /[iljtfrI1.,:;'!|()[\]/-]/;
const BORDER_TEXT = /^[\s|¦]+|[\s|¦]+$/gu;

export function uprightFrame(width: number, height: number, angle: number) {
  const radians = angle * Math.PI / 180;
  const quarter = Number.isInteger(angle / 90);
  const cos = quarter ? Math.round(Math.cos(radians)) : Math.cos(radians);
  const sin = quarter ? Math.round(Math.sin(radians)) : Math.sin(radians);
  const upright = { width: Math.abs(width * cos) + Math.abs(height * sin), height: Math.abs(width * sin) + Math.abs(height * cos) };
  const toUpright = (x: number, y: number): Point => {
    const [dx, dy] = [x - width / 2, y - height / 2];
    return [upright.width / 2 + cos * dx - sin * dy, upright.height / 2 + sin * dx + cos * dy];
  };
  const toSource = (x: number, y: number): Point => {
    const [dx, dy] = [x - upright.width / 2, y - upright.height / 2];
    return [width / 2 + cos * dx + sin * dy, height / 2 - sin * dx + cos * dy];
  };
  const spread = cos * cos - sin * sin;
  const uprightLine = <T extends MediaTextLine>(line: T): T => {
    const [x, y] = toUpright(line.x + line.width / 2, line.y + line.height / 2);
    const solved = Math.abs(spread) > 0.5;
    const w = solved ? Math.max(1, (line.width * Math.abs(cos) - line.height * Math.abs(sin)) / spread) : line.width;
    const h = solved ? Math.max(1, (line.height * Math.abs(cos) - line.width * Math.abs(sin)) / spread) : line.height;
    return { ...line, width: w, height: h, x: x - w / 2, y: y - h / 2 };
  };
  const sourceLine = <T extends MediaTextLine>(line: T): T => {
    const [x, y] = toSource(line.x + line.width / 2, line.y + line.height / 2);
    const w = line.width * Math.abs(cos) + line.height * Math.abs(sin);
    const h = line.width * Math.abs(sin) + line.height * Math.abs(cos);
    return { ...line, width: w, height: h, x: x - w / 2, y: y - h / 2 };
  };
  return { cos, sin, toUpright, toSource, uprightLine, sourceLine };
}

function thinRuns(image: GrayImage, slope: number, alongX: boolean, thickness: number, minRun: number): Run[] {
  const { data, width, height } = image;
  const length = alongX ? width : height;
  const depth = alongX ? height : width;
  const major = alongX ? 1 : width;
  const minor = alongX ? width : 1;
  const far = thickness * minor;
  const near = Math.ceil(thickness / 2) * minor;
  const shifts = Int32Array.from({ length }, (_, t) => Math.round((t - length / 2) * slope));
  const reach = Math.ceil(Math.abs(slope) * length / 2);
  const maxGap = Math.max(2, Math.round(minRun / 5));
  const runs: Run[] = [];
  const isThin = (offset: number) => {
    const limit = data[offset] + CONTRAST;
    return limit <= 255 && (data[offset - near] >= limit || data[offset - far] >= limit) && (data[offset + near] >= limit || data[offset + far] >= limit);
  };
  for (let start = -reach; start < depth + reach; start += 1) {
    let from = -1;
    let ink = 0;
    let last = 0;
    const close = () => {
      if (from >= 0 && last - from + 1 >= minRun && ink >= (last - from + 1) * MIN_INK) runs.push({ at: start, from, to: last + 1 });
      from = -1;
      ink = 0;
    };
    for (let t = 0; t < length; t += 1) {
      const m = start + shifts[t];
      const offset = t * major + m * minor;
      if (m >= thickness && m < depth - thickness - 1 && (isThin(offset) || isThin(offset + minor))) {
        if (from < 0) from = t;
        ink += 1;
        last = t;
      } else if (from >= 0 && t - last > maxGap) close();
    }
    close();
    if (runs.length > MAX_RUNS) return [];
  }
  return runs;
}

function coverage(runs: Run[]): number {
  let covered = 0;
  let right = -Infinity;
  for (const { from, to } of [...runs].sort((a, b) => a.from - b.from)) {
    covered += Math.max(0, to - Math.max(from, right));
    right = Math.max(right, to);
  }
  return covered / (right - runs.reduce((least, run) => Math.min(least, run.from), Infinity));
}

function joinedRuns(runs: Run[], tolerance: number, gap: number, minLength: number): Run[] {
  const chains: Chain[] = [];
  let active: Chain[] = [];
  for (const run of runs) {
    active = active.filter((chain) => chain.last >= run.at - 2);
    const chain = active.find((other) => run.from <= other.to + gap && run.to >= other.from - gap);
    if (chain) {
      chain.runs.push(run);
      Object.assign(chain, { from: Math.min(chain.from, run.from), to: Math.max(chain.to, run.to), last: run.at });
      continue;
    }
    const added = { runs: [run], from: run.from, to: run.to, last: run.at };
    chains.push(added);
    active.push(added);
  }
  const lines = chains.map(({ runs: own, from, to }) => {
    const ink = own.reduce((sum, run) => sum + run.to - run.from, 0);
    return { at: own.reduce((sum, run) => sum + run.at * (run.to - run.from), 0) / ink, from, to, runs: own };
  }).sort((a, b) => a.from - b.from);
  const joined: typeof lines = [];
  for (const line of lines) {
    const other = joined.findLast((entry) => Math.abs(entry.at - line.at) <= tolerance && line.from <= entry.to + gap);
    if (!other) { joined.push(line); continue; }
    other.to = Math.max(other.to, line.to);
    other.runs.push(...line.runs);
  }
  return joined.filter((line) => line.to - line.from >= minLength && coverage(line.runs) >= MIN_INK);
}

function aligned(lines: Run[], tolerance: number): Run[] {
  const groups: Run[][] = [];
  for (const line of [...lines].sort((a, b) => a.at - b.at)) {
    const last = groups.at(-1);
    if (last && line.at - last.at(-1)!.at <= tolerance) last.push(line);
    else groups.push([line]);
  }
  return groups.flatMap((group) => {
    const total = group.reduce((sum, line) => sum + line.to - line.from, 0);
    const at = group.reduce((sum, line) => sum + line.at * (line.to - line.from), 0) / total;
    return group.map((line) => ({ ...line, at }));
  });
}

function snapped(lines: Run[], others: Run[], tolerance: number): Run[] {
  const near = (value: number, at: number) => others.find((other) => Math.abs(other.at - value) <= tolerance && other.from - tolerance <= at && other.to + tolerance >= at)?.at ?? value;
  return lines.map((line) => ({ at: line.at, from: near(line.from, line.at), to: near(line.to, line.at) }));
}

export function scannedRules(image: GrayImage, angle: number, textHeight: number): PageRule[] {
  const { cos, sin, toUpright } = uprightFrame(image.width, image.height, angle);
  const thickness = Math.max(3, Math.round(textHeight * 0.2));
  const minRun = Math.max(12, Math.round(textHeight * 0.6));
  const tolerance = Math.max(3, textHeight * 0.2);
  const find = (dx: number, dy: number, minLength: number, vertical: boolean) => {
    const alongX = Math.abs(dx) > Math.abs(dy);
    const slope = alongX ? dy / dx : dx / dy;
    const length = alongX ? image.width : image.height;
    const joined = joinedRuns(thinRuns(image, slope, alongX, thickness, minRun), tolerance, Math.max(tolerance, textHeight * 0.5), minLength);
    return joined.map(({ at, from, to }): Run => {
      const [start, end] = [from, to].map((t) => {
        const m = at + 1 + (t - length / 2) * slope;
        const point = alongX ? toUpright(t, m) : toUpright(m, t);
        return vertical ? [point[1], point[0]] : point;
      });
      return { at: (start[1] + end[1]) / 2, from: Math.min(start[0], end[0]), to: Math.max(start[0], end[0]) };
    });
  };
  const horizontal = aligned(find(cos, -sin, textHeight * 2.5, false), tolerance);
  if (horizontal.length < 2) return [];
  const vertical = aligned(find(sin, cos, textHeight * 1.2, true), tolerance);
  if (!vertical.length) return [];
  return [
    ...snapped(horizontal, vertical, tolerance * 1.5).map(({ at, from, to }) => ({ x0: from, x1: to, y0: at, y1: at })),
    ...snapped(vertical, horizontal, tolerance * 1.5).map(({ at, from, to }) => ({ x0: at, x1: at, y0: from, y1: to })),
  ];
}

function textWidth(text: string): number {
  let width = 0;
  for (const character of text.normalize('NFD').replace(/\p{M}/gu, '')) {
    width += /\s/.test(character) ? 0.25 : NARROW.test(character) ? 0.32 : /[mwMW]/.test(character) ? 0.85 : /\p{Lu}/u.test(character) ? 0.7 : 0.48;
  }
  return width;
}

function breakPoints(text: string): { index: number; cost: number }[] {
  return Array.from({ length: Math.max(0, text.length - 1) }, (_, offset) => offset + 1).flatMap((index) => {
    const [before, after] = [text[index - 1], text[index]];
    if (/[\s|¦]/.test(before) || /[\s|¦]/.test(after)) return [{ index, cost: 0 }];
    const changes = (/\p{Ll}/u.test(before) && /\p{Lu}/u.test(after)) || (/\p{N}/u.test(before) && /\p{L}/u.test(after)) || (/\p{L}/u.test(before) && /\p{N}/u.test(after));
    return changes ? [{ index, cost: 0.6 }] : [];
  });
}

export function splitAtInk(text: string, inks: number[], height: number): string[] | null {
  const total = inks.reduce((sum, width) => sum + width, 0);
  const points = breakPoints(text);
  const pieces: string[] = [];
  let start = 0;
  let ink = 0;
  for (const width of inks.slice(0, -1)) {
    ink += width;
    let best = { index: -1, error: Infinity };
    for (const { index, cost } of points) {
      if (index <= start) continue;
      const before = textWidth(text.slice(0, index).trim());
      const after = textWidth(text.slice(index).trim());
      if (!before || !after) continue;
      const error = Math.abs(before / (before + after) * total - ink) + cost * height;
      if (error < best.error) best = { index, error };
    }
    if (best.error > height * 1.5) return null;
    pieces.push(text.slice(start, best.index));
    start = best.index;
  }
  const cleaned = [...pieces, text.slice(start)].map((piece) => piece.replace(BORDER_TEXT, ''));
  return cleaned.every(Boolean) ? cleaned : null;
}

function inkRange(image: GrayImage, toSource: (x: number, y: number) => Point, from: number, to: number, top: number, bottom: number): [number, number] | null {
  const columns: number[] = [];
  let light = 0;
  let dark = 255;
  for (let x = Math.ceil(from); x < to; x += 1) {
    let darkest = 255;
    for (let y = top; y < bottom; y += 1) {
      const [sx, sy] = toSource(x + 0.5, y);
      if (sx < 0 || sy < 0 || sx >= image.width || sy >= image.height) continue;
      const value = image.data[Math.floor(sy) * image.width + Math.floor(sx)];
      if (value < darkest) darkest = value;
      if (value > light) light = value;
    }
    if (darkest < dark) dark = darkest;
    columns.push(darkest);
  }
  if (light - dark < CONTRAST) return null;
  const limit = light - (light - dark) * 0.45;
  const first = columns.findIndex((value) => value <= limit);
  const last = columns.findLastIndex((value) => value <= limit);
  return last - first < 2 ? null : [Math.ceil(from) + first, Math.ceil(from) + last + 1];
}

export function applyScannedRules(page: MediaPage, source: GrayImage): void {
  const lines = page.ocrLines ?? [];
  if (lines.length < 2 || !page.width) return;
  const image = darkTextOnly(source);
  const scale = image.width / page.width;
  const frame = uprightFrame(image.width, image.height, page.ocrAngle ?? 0);
  const upright = lines.map((line) => frame.uprightLine({ ...line, x: line.x * scale, y: line.y * scale, width: line.width * scale, height: line.height * scale }));
  const textHeight = upright.map((line) => line.height).sort((a, b) => a - b)[Math.floor(lines.length / 2)];
  const rules = scannedRules(image, page.ocrAngle ?? 0, textHeight);
  const tables = ruledTables(rules).filter((table) => upright.filter((line) => table.contains(line)).length > 1);
  if (!tables.length) return;
  const vertical = rules.filter((rule) => rule.x0 === rule.x1);
  const split = new Map<MediaTextLine, MediaTextLine[]>();
  for (const [index, line] of upright.entries()) {
    if (!tables.some((table) => table.contains(line))) continue;
    const middle = line.y + line.height / 2;
    const edges = vertical.filter((rule) => rule.y0 <= middle && rule.y1 >= middle && rule.x0 > line.x && rule.x0 < line.x + line.width).map((rule) => rule.x0).sort((a, b) => a - b);
    if (!edges.length) continue;
    const clear = Math.max(2, line.height * 0.12);
    const limits = [line.x - clear, ...edges, line.x + line.width + clear];
    const inks = limits.slice(1).map((limit, part) => inkRange(image, frame.toSource, limits[part] + clear, limit - clear, line.y + line.height * 0.2, line.y + line.height * 0.8)).filter((range) => range !== null);
    const texts = inks.length > 1 ? splitAtInk(line.text, inks.map(([from, to]) => to - from), line.height) : inks.length ? [line.text] : null;
    if (!texts) continue;
    split.set(lines[index], texts.map((text, part) => {
      const [from, to] = inks[part];
      const piece = frame.sourceLine({ ...line, text, x: from, width: to - from });
      return { ...piece, x: piece.x / scale, y: piece.y / scale, width: piece.width / scale, height: piece.height / scale };
    }));
  }
  const parts = (line: MediaTextLine) => split.get(line) ?? [line];
  page.ocrRules = rules.map(({ x0, y0, x1, y1 }) => ({ x0: x0 / scale, y0: y0 / scale, x1: x1 / scale, y1: y1 / scale }));
  page.lines = page.lines.flatMap(parts);
  page.ocrLines = lines.flatMap(parts);
}
