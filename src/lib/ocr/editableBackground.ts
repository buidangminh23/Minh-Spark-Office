import type { EditablePdfLine } from '../pdfOcrTypes';

type Raster = { width: number; height: number; data: Uint8ClampedArray };
type Box = { x0: number; y0: number; x1: number; y1: number };
type InputLine = { text: string; bbox: Box; confidence: number };
type Color = [number, number, number];

const luminance = (color: Color) => color[0] * 0.299 + color[1] * 0.587 + color[2] * 0.114;
const pixelColor = (data: Uint8ClampedArray, index: number): Color => [data[index * 4], data[index * 4 + 1], data[index * 4 + 2]];

function sampleBackground(source: Raster, x: number, from: number, to: number, fallbackY: number): Color {
  const colors: Color[] = [];
  for (let y = Math.max(0, from); y < Math.min(source.height, to); y++) {
    for (let sx = Math.max(0, x - 3); sx <= Math.min(source.width - 1, x + 3); sx++) colors.push(pixelColor(source.data, y * source.width + sx));
  }
  if (!colors.length) {
    for (let sx = Math.max(0, x - 3); sx <= Math.min(source.width - 1, x + 3); sx++) colors.push(pixelColor(source.data, fallbackY * source.width + sx));
  }
  colors.sort((left, right) => luminance(left) - luminance(right));
  return colors[Math.min(colors.length - 1, Math.floor(colors.length * 0.75))];
}

function interpolate(top: Color, bottom: Color, ratio: number): Color {
  return [top[0] + (bottom[0] - top[0]) * ratio, top[1] + (bottom[1] - top[1]) * ratio, top[2] + (bottom[2] - top[2]) * ratio];
}

function protectRules(source: Raster, box: Box, background: number): Uint8Array {
  const width = box.x1 - box.x0;
  const height = box.y1 - box.y0;
  const protectedPixels = new Uint8Array(width * height);
  const margin = Math.max(8, Math.ceil(height));
  const horizontalMinimum = Math.max(24, Math.ceil(height * 2.5));
  const x0 = Math.max(0, box.x0 - horizontalMinimum);
  const x1 = Math.min(source.width, box.x1 + horizontalMinimum);
  const y0 = Math.max(0, box.y0 - margin);
  const y1 = Math.min(source.height, box.y1 + margin);
  const dark = (x: number, y: number) => luminance(pixelColor(source.data, y * source.width + x)) < background - 32;
  const protect = (x: number, y: number) => {
    for (let py = Math.max(box.y0, y - 1); py < Math.min(box.y1, y + 2); py++) {
      for (let px = Math.max(box.x0, x - 1); px < Math.min(box.x1, x + 2); px++) protectedPixels[(py - box.y0) * width + px - box.x0] = 1;
    }
  };
  for (let y = box.y0; y < box.y1; y++) {
    let start = x0;
    for (let x = x0; x <= x1; x++) {
      if (x < x1 && dark(x, y)) continue;
      if (x - start >= horizontalMinimum) for (let px = Math.max(start, box.x0); px < Math.min(x, box.x1); px++) protect(px, y);
      start = x + 1;
    }
  }
  const verticalMinimum = Math.max(20, Math.ceil(height * 1.3));
  for (let x = box.x0; x < box.x1; x++) {
    let start = y0;
    for (let y = y0; y <= y1; y++) {
      if (y < y1 && dark(x, y)) continue;
      if (y - start >= verticalMinimum && (start < box.y0 || y > box.y1)) {
        for (let py = Math.max(start, box.y0); py < Math.min(y, box.y1); py++) protect(x, py);
      }
      start = y + 1;
    }
  }
  return protectedPixels;
}

function matchingInk(color: Color, reference: Color): boolean {
  const spread = Math.max(...color) - Math.min(...color);
  const referenceSpread = Math.max(...reference) - Math.min(...reference);
  if (referenceSpread < 35) return spread < 50;
  if (spread < 25) return luminance(color) < 55;
  const chroma = color.map((value) => (value - Math.min(...color)) / spread);
  const referenceChroma = reference.map((value) => (value - Math.min(...reference)) / referenceSpread);
  return chroma.reduce((sum, value, index) => sum + Math.abs(value - referenceChroma[index]), 0) < 0.8;
}

function isInkBlend(color: Color, paper: Color, ink: Color): boolean {
  const axis = [0, 1, 2].map((channel) => ink[channel] - paper[channel]);
  const offset = [0, 1, 2].map((channel) => color[channel] - paper[channel]);
  const length = axis.reduce((sum, value) => sum + value * value, 0);
  if (length < 900) return false;
  const ratio = Math.min(1, Math.max(0, axis.reduce((sum, value, channel) => sum + value * offset[channel], 0) / length));
  return Math.hypot(...offset.map((value, channel) => value - axis[channel] * ratio)) < BLEND_DISTANCE;
}

type InkSample = { color: Color; column: number };
const COVERAGE_COLUMNS = 24;
const BLEND_DISTANCE = 28;
const EDGE_REACH = 2;
const RULE_REACH = 5;
const RULE_INK = 1;
const NEIGHBOR_INK = 2;

function textInk(samples: InkSample[], width: number, background: number): Color {
  if (!samples.length) return [0, 0, 0];
  const bins = new Map<string, Color[]>();
  const covered = new Set<number>(), neutralCovered = new Set<number>();
  const neutral: Color[] = [];
  for (const { color, column } of samples) {
    const slot = Math.floor(column / width * COVERAGE_COLUMNS);
    covered.add(slot);
    if (Math.max(...color) - Math.min(...color) < Math.min(50, (background - luminance(color)) * 0.35)) { neutral.push(color); neutralCovered.add(slot); }
    const key = color.map((value) => Math.floor(value / 32)).join(':');
    const list = bins.get(key) ?? [];
    list.push(color);
    bins.set(key, list);
  }
  const common = [...bins.values()].sort((left, right) => right.length - left.length)[0];
  const isNeutral = neutral.length >= samples.length * 0.25 && neutralCovered.size >= covered.size * 0.6;
  const matching = isNeutral ? neutral : samples.map(({ color }) => color).filter((color) => matchingInk(color, common[0]));
  const core = (matching.length ? matching : common).sort((left, right) => luminance(left) - luminance(right));
  const darkest = core.slice(0, Math.max(1, Math.ceil(core.length * 0.3)));
  return [0, 1, 2].map((channel) => darkest.reduce((sum, color) => sum + color[channel], 0) / darkest.length) as Color;
}

function separateLines(source: Raster, boxes: (Box | null)[]): Set<Box> {
  const separated = new Set<Box>();
  for (const [index, first] of boxes.entries()) for (const second of boxes.slice(index + 1)) {
    if (!first || !second) continue;
    const [upper, lower] = first.y0 + first.y1 <= second.y0 + second.y1 ? [first, second] : [second, first];
    const x0 = Math.max(upper.x0, lower.x0), x1 = Math.min(upper.x1, lower.x1);
    const overlap = upper.y1 - lower.y0;
    if (x1 <= x0 || overlap <= 0 || upper.y0 >= lower.y0 || upper.y1 >= lower.y1 || overlap > Math.min(upper.y1 - upper.y0, lower.y1 - lower.y0) * 0.7) continue;
    const middle = (lower.y0 + upper.y1) / 2;
    let cut = Math.round(middle), least = Infinity;
    for (let y = lower.y0; y <= Math.min(upper.y1, source.height - 1); y++) {
      let ink = 0;
      for (let x = x0; x < x1; x++) ink += 255 - luminance(pixelColor(source.data, y * source.width + x));
      const score = ink / (x1 - x0) + Math.abs(y - middle) / overlap * 2;
      if (score < least) { least = score; cut = y; }
    }
    upper.y1 = cut;
    lower.y0 = cut;
    separated.add(upper).add(lower);
  }
  return separated;
}

function paperLuminance(source: Raster): number {
  const step = Math.max(1, Math.floor(source.width * source.height / 20_000));
  const samples: number[] = [];
  for (let index = 0; index < source.width * source.height; index += step) samples.push(luminance(pixelColor(source.data, index)));
  return samples.sort((left, right) => left - right)[Math.floor(samples.length * 0.75)];
}

function trimTableRules(source: Raster, box: Box, background: number): Box {
  const height = box.y1 - box.y0;
  const reach = Math.floor(Math.min(height * 0.6, (box.x1 - box.x0) * 0.5));
  const isRule = (x: number) => {
    if (x < 0 || x >= source.width) return false;
    const isDark = (y: number) => y >= 0 && y < source.height && luminance(pixelColor(source.data, y * source.width + x)) < background - 30;
    let down = box.y0 - RULE_REACH, up = box.y1 + RULE_REACH - 1;
    while (down < box.y1 && isDark(down)) down++;
    while (up >= box.y0 && isDark(up)) up--;
    return Math.max(down - box.y0, box.y1 - 1 - up) >= height * 0.5;
  };
  let { x0, x1 } = box;
  for (let x = box.x0 - 2; x < box.x0 + reach; x++) if (isRule(x)) x0 = Math.max(box.x0, x + 2);
  for (let x = box.x1 + 1; x >= box.x1 - reach; x--) if (isRule(x)) x1 = Math.min(box.x1, x - 1);
  return x1 - x0 > 2 ? { ...box, x0, x1 } : box;
}

function foreignInk(source: Raster, box: Box, inkMask: Uint8Array, protectedPixels: Uint8Array, background: number): Uint8Array {
  const width = box.x1 - box.x0, height = box.y1 - box.y0;
  const foreign = new Uint8Array(inkMask.length), seen = new Uint8Array(inkMask.length);
  const isDark = (x: number, y: number) => y >= 0 && y < source.height && luminance(pixelColor(source.data, y * source.width + x)) < background - 30;
  for (let start = 0; start < inkMask.length; start++) {
    if (!inkMask[start] || seen[start]) continue;
    const part = [start];
    seen[start] = 1;
    let left = width, right = 0, top = height, bottom = 0, continues = false, besideRule = false;
    for (let cursor = 0; cursor < part.length; cursor++) {
      const x = part[cursor] % width, y = (part[cursor] - x) / width;
      left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
      if ((y === 0 && isDark(box.x0 + x, box.y0 - 1)) || (y === height - 1 && isDark(box.x0 + x, box.y1))) continues = true;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (protectedPixels[next]) besideRule = true;
        if (inkMask[next] && !seen[next]) { seen[next] = 1; part.push(next); }
      }
    }
    const partWidth = right - left, partHeight = bottom - top;
    const isThin = Math.min(partWidth, partHeight) <= 3 && Math.max(partWidth, partHeight) >= Math.min(partWidth, partHeight) * 4;
    const kind = besideRule && isThin ? RULE_INK : continues && partHeight <= height * 0.25 ? NEIGHBOR_INK : 0;
    if (kind) for (const index of part) foreign[index] = kind;
  }
  return foreign;
}

function inverted(source: Raster): Raster {
  const data = source.data.slice();
  for (let index = 0; index < data.length; index++) if (index % 4 !== 3) data[index] = 255 - data[index];
  return { width: source.width, height: source.height, data };
}

function isLightOnDark(source: Raster, box: Box): boolean {
  const width = box.x1 - box.x0, height = box.y1 - box.y0;
  const step = Math.max(1, Math.floor(Math.sqrt(width * height / 10_000)));
  const samples: number[] = [];
  for (let y = box.y0; y < box.y1; y += step) for (let x = box.x0; x < box.x1; x += step) samples.push(luminance(pixelColor(source.data, y * source.width + x)));
  samples.sort((left, right) => left - right);
  const paper = samples[Math.floor(samples.length * 0.35)];
  return paper < 160 && samples[Math.floor(samples.length * 0.95)] - paper >= 60 && paper - samples[Math.floor(samples.length * 0.05)] < 30;
}

type Prepared = { pixels: Uint8ClampedArray; lines: EditablePdfLine[]; warnings: string[] };

export function prepareEditableBackground(source: Raster, inputLines: InputLine[], pageWidth: number, pageHeight: number): Prepared {
  checkRaster(source, pageWidth, pageHeight);
  const boxOf = ({ bbox }: InputLine): Box => ({ x0: Math.max(0, Math.floor(bbox.x0)), y0: Math.max(0, Math.floor(bbox.y0)), x1: Math.min(source.width, Math.ceil(bbox.x1)), y1: Math.min(source.height, Math.ceil(bbox.y1)) });
  const isLight = inputLines.map((line) => {
    const box = boxOf(line);
    return Object.values(box).every(Number.isFinite) && box.x1 > box.x0 && box.y1 > box.y0 && isLightOnDark(source, box);
  });
  const entries = inputLines.map((line, index) => ({ line, index }));
  const dark = eraseLines(source, entries.filter(({ index }) => !isLight[index]), pageWidth, pageHeight);
  if (!isLight.includes(true)) return dark;
  const light = eraseLines(inverted({ width: source.width, height: source.height, data: dark.pixels }), entries.filter(({ index }) => isLight[index]), pageWidth, pageHeight);
  const order = new Map(inputLines.map((_, index) => [`line-${index + 1}`, index]));
  return {
    pixels: inverted({ width: source.width, height: source.height, data: light.pixels }).data,
    lines: [...dark.lines, ...light.lines.map((line) => ({ ...line, color: line.color.map((value) => 1 - value) as Color }))]
      .sort((left, right) => order.get(left.id)! - order.get(right.id)!),
    warnings: [...new Set([...dark.warnings, ...light.warnings])],
  };
}

function checkRaster(source: Raster, pageWidth: number, pageHeight: number): void {
  if (!Number.isInteger(source.width) || !Number.isInteger(source.height) || source.width < 1 || source.height < 1 || source.width * source.height > 25_000_000 || source.data.length !== source.width * source.height * 4) throw new Error('Ảnh OCR không hợp lệ.');
  if (![pageWidth, pageHeight].every((value) => Number.isFinite(value) && value > 0)) throw new Error('Kích thước trang OCR không hợp lệ.');
}

function eraseLines(source: Raster, entries: { line: InputLine; index: number }[], pageWidth: number, pageHeight: number): Prepared {
  const pixels = source.data.slice();
  const lines: EditablePdfLine[] = [];
  const warnings = new Set<string>();
  const boxes = entries.map(({ line: input }): Box | null => !input.text.trim() || !Object.values(input.bbox).every(Number.isFinite) ? null
    : { x0: Math.max(0, Math.floor(input.bbox.x0)), y0: Math.max(0, Math.floor(input.bbox.y0)), x1: Math.min(source.width, Math.ceil(input.bbox.x1)), y1: Math.min(source.height, Math.ceil(input.bbox.y1)) });
  const pageBackground = paperLuminance(source);
  const separated = separateLines(source, boxes);
  for (const [position, { line: input, index }] of entries.entries()) {
    const found = boxes[position];
    if (!found || found.x1 <= found.x0 || found.y1 <= found.y0) continue;
    const box = trimTableRules(source, found, pageBackground);
    const width = box.x1 - box.x0;
    const height = box.y1 - box.y0;
    const radius = Math.max(2, Math.min(10, Math.ceil(height * 0.25)));
    const top: Color[] = [], bottom: Color[] = [];
    for (let x = box.x0; x < box.x1; x++) {
      top.push(sampleBackground(source, x, box.y0 - radius, box.y0, box.y0));
      bottom.push(sampleBackground(source, x, box.y1, box.y1 + radius, box.y1 - 1));
    }
    const background = [...top, ...bottom].reduce((sum, color) => sum + luminance(color), 0) / (width * 2);
    const protectedPixels = protectRules(source, box, background);
    const candidates: InkSample[] = [];
    const sampleStride = Math.max(1, Math.ceil(width * height / 50_000));
    let candidateCount = 0;
    const inkMask = new Uint8Array(width * height);
    for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) {
      const offset = (y - box.y0) * width + x - box.x0;
      if (protectedPixels[offset]) continue;
      const color = pixelColor(source.data, y * source.width + x);
      const paper = interpolate(top[x - box.x0], bottom[x - box.x0], (y - box.y0 + radius / 2) / (height + radius));
      if (luminance(paper) - luminance(color) >= 30) {
        inkMask[offset] = 1;
        if (candidateCount++ % sampleStride === 0) candidates.push({ color, column: x - box.x0 });
      }
    }
    const ink = textInk(candidates, width, background);
    const foreign = foreignInk(source, box, inkMask, protectedPixels, background);
    let left = box.x1, right = box.x0, upper = box.y1, lower = box.y0;
    let retainedColored = 0;
    for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) {
      const offset = (y - box.y0) * width + x - box.x0;
      if (protectedPixels[offset] || (foreign[offset] && !(foreign[offset] === NEIGHBOR_INK && separated.has(found)))) continue;
      const color = pixelColor(source.data, y * source.width + x);
      const paper = interpolate(top[x - box.x0], bottom[x - box.x0], (y - box.y0 + radius / 2) / (height + radius));
      if (!matchingInk(color, ink) && !isInkBlend(color, paper, ink)) { if (inkMask[offset]) retainedColored++; continue; }
      if (luminance(paper) - luminance(color) < 5) continue;
      let nearInk = false;
      for (let dy = -EDGE_REACH; dy <= EDGE_REACH && !nearInk; dy++) for (let dx = -EDGE_REACH; dx <= EDGE_REACH; dx++) {
        const sx = x - box.x0 + dx, sy = y - box.y0 + dy;
        if (sx >= 0 && sx < width && sy >= 0 && sy < height && inkMask[sy * width + sx] && foreign[sy * width + sx] !== RULE_INK) { nearInk = true; break; }
      }
      if (!nearInk) continue;
      const target = (y * source.width + x) * 4;
      pixels[target] = paper[0]; pixels[target + 1] = paper[1]; pixels[target + 2] = paper[2];
      if (!inkMask[offset] || foreign[offset]) continue;
      left = Math.min(left, x); right = Math.max(right, x + 1); upper = Math.min(upper, y); lower = Math.max(lower, y + 1);
    }
    if (right <= left || lower <= upper) {
      warnings.add('Có vùng chữ chưa tách được khỏi nền. Hãy kiểm tra hình ảnh và chữ sau OCR.');
      continue;
    }
    if (retainedColored > Math.max(20, candidateCount * 0.1)) warnings.add('Đã giữ vùng màu chồng lên chữ. Hãy kiểm tra các dòng gần dấu hoặc hình vẽ.');
    const scaleX = pageWidth / source.width, scaleY = pageHeight / source.height;
    const lineHeight = (lower - upper) * scaleY;
    lines.push({ id: `line-${index + 1}`, text: input.text.trim(), x: left * scaleX, y: upper * scaleY, width: (right - left) * scaleX, height: lineHeight, fontSize: Math.max(1, lineHeight / 0.88), fontFamily: 'sans', bold: false, color: ink.map((value) => value / 255) as Color });
  }
  return { pixels, lines, warnings: [...warnings] };
}
