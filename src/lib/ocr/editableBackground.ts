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
  const x0 = Math.max(0, box.x0 - margin);
  const x1 = Math.min(source.width, box.x1 + margin);
  const y0 = Math.max(0, box.y0 - margin);
  const y1 = Math.min(source.height, box.y1 + margin);
  const dark = (x: number, y: number) => luminance(pixelColor(source.data, y * source.width + x)) < background - 32;
  const protect = (x: number, y: number) => {
    for (let py = Math.max(box.y0, y - 1); py < Math.min(box.y1, y + 2); py++) {
      for (let px = Math.max(box.x0, x - 1); px < Math.min(box.x1, x + 2); px++) protectedPixels[(py - box.y0) * width + px - box.x0] = 1;
    }
  };
  const horizontalMinimum = Math.max(24, Math.ceil(height * 2.5));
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

function dominantInk(colors: Color[]): Color {
  const darkest = [...colors].sort((a, b) => luminance(a) - luminance(b)).slice(0, Math.max(1, Math.ceil(colors.length * INK_CORE_SHARE)));
  return [0, 1, 2].map((channel) => darkest.reduce((sum, color) => sum + color[channel], 0) / darkest.length) as Color;
}

const INK_CORE_SHARE = 0.3;
const RULE_COVERAGE = 0.9;
const RULE_MAX_ROWS = 3;
const CORE_ROW_SHARE = 0.35;
const MARK_GAP_RATIO = 0.45;
const ATTACH_PASSES = 4;
const HALO_RADIUS = 2;
const MAX_RISE_RATIO = 1.3;
const MAX_DROP_RATIO = 0.7;
const LINE_ASPECT = 4;
const OUTSIDE_DEPTH_RATIO = 0.3;

type Component = { top: number; bottom: number; left: number; right: number; pixels: number[] };

function inkComponents(inkMask: Uint8Array, width: number, height: number): Component[] {
  const seen = new Uint8Array(width * height);
  const components: Component[] = [];
  for (let start = 0; start < inkMask.length; start++) {
    if (!inkMask[start] || seen[start]) continue;
    const component: Component = { top: height, bottom: -1, left: width, right: -1, pixels: [] };
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const index = stack.pop()!;
      const x = index % width, y = (index - x) / width;
      component.pixels.push(index);
      component.top = Math.min(component.top, y); component.bottom = Math.max(component.bottom, y);
      component.left = Math.min(component.left, x); component.right = Math.max(component.right, x);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const next = ny * width + nx;
        if (inkMask[next] && !seen[next]) { seen[next] = 1; stack.push(next); }
      }
    }
    components.push(component);
  }
  return components;
}

function coreRows(inkMask: Uint8Array, width: number, height: number): [number, number] | null {
  const counts = new Array<number>(height).fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) counts[y] += inkMask[y * width + x];
    if (counts[y] >= width * RULE_COVERAGE) counts[y] = 0;
  }
  const peak = Math.max(...counts);
  if (!peak) return null;
  let best: [number, number] | null = null, bestRank = -Infinity;
  for (let y = 0; y < height;) {
    if (counts[y] < peak * CORE_ROW_SHARE) { y++; continue; }
    let end = y;
    while (end < height && counts[end] >= peak * CORE_ROW_SHARE) end++;
    const rank = end - y - Math.abs((y + end - height) / 2) / height;
    if (rank > bestRank) { bestRank = rank; best = [y, end]; }
    y = end;
  }
  return best;
}

export function ownInk(inkMask: Uint8Array, width: number, height: number, darkOutside: (x: number, outsideRow: number) => boolean): { own: Uint8Array; core: [number, number] | null } {
  const own = new Uint8Array(width * height);
  const core = coreRows(inkMask, width, height);
  if (!core) return { own, core };
  const claim = (component: Component) => { for (const index of component.pixels) own[index] = 1; };
  const depth = Math.max(3, Math.round((core[1] - core[0]) * OUTSIDE_DEPTH_RATIO));
  const leavesBox = (component: Component, row: number, step: number) => component.pixels.some((index) => {
    if (index < row * width || index >= (row + 1) * width) return false;
    for (let distance = 1; distance <= depth; distance++) if (!darkOutside(index % width, row + step * distance)) return false;
    return true;
  });
  const pending: Component[] = [];
  for (const component of inkComponents(inkMask, width, height)) {
    if (component.bottom >= core[0] && component.top < core[1]) { claim(component); continue; }
    const ruleLike = component.right - component.left + 1 >= width * RULE_COVERAGE && component.bottom - component.top < RULE_MAX_ROWS;
    const foreign = ruleLike || (component.top === 0 && leavesBox(component, 0, -1)) || (component.bottom === height - 1 && leavesBox(component, height - 1, 1));
    if (!foreign) pending.push(component);
  }
  let ownTop = height, ownBottom = -1;
  for (let index = 0; index < own.length; index++) if (own[index]) { const y = Math.floor(index / width); ownTop = Math.min(ownTop, y); ownBottom = Math.max(ownBottom, y); }
  for (let index = pending.length - 1; index >= 0; index--) {
    if (pending[index].bottom < ownTop || pending[index].top > ownBottom) continue;
    claim(pending[index]);
    pending.splice(index, 1);
  }
  const maxGap = Math.max(2, Math.round((core[1] - core[0]) * MARK_GAP_RATIO));
  for (let pass = 0; pass < ATTACH_PASSES && pending.length; pass++) {
    let attached = false;
    for (let index = pending.length - 1; index >= 0; index--) {
      const component = pending[index];
      const above = component.bottom < core[0];
      let gap = Infinity;
      for (let x = Math.max(0, component.left - 1); x <= Math.min(width - 1, component.right + 1); x++) {
        for (let distance = 0; distance <= maxGap && distance < gap; distance++) {
          const y = above ? component.bottom + 1 + distance : component.top - 1 - distance;
          if (y < 0 || y >= height) break;
          if (own[y * width + x]) { gap = distance; break; }
        }
      }
      if (gap > maxGap) continue;
      claim(component);
      pending.splice(index, 1);
      attached = true;
    }
    if (!attached) break;
  }
  return { own, core };
}

export function prepareEditableBackground(source: Raster, inputLines: InputLine[], pageWidth: number, pageHeight: number): { pixels: Uint8ClampedArray; lines: EditablePdfLine[]; warnings: string[] } {
  if (!Number.isInteger(source.width) || !Number.isInteger(source.height) || source.width < 1 || source.height < 1 || source.width * source.height > 25_000_000 || source.data.length !== source.width * source.height * 4) throw new Error('Ảnh OCR không hợp lệ.');
  if (![pageWidth, pageHeight].every((value) => Number.isFinite(value) && value > 0)) throw new Error('Kích thước trang OCR không hợp lệ.');
  const pixels = source.data.slice();
  const lines: EditablePdfLine[] = [];
  const warnings = new Set<string>();
  for (const [index, input] of inputLines.entries()) {
    if (!input.text.trim() || !Object.values(input.bbox).every(Number.isFinite)) continue;
    const box = { x0: Math.max(0, Math.floor(input.bbox.x0)), y0: Math.max(0, Math.floor(input.bbox.y0)), x1: Math.min(source.width, Math.ceil(input.bbox.x1)), y1: Math.min(source.height, Math.ceil(input.bbox.y1)) };
    const width = box.x1 - box.x0;
    const height = box.y1 - box.y0;
    if (width <= 0 || height <= 0) continue;
    const radius = Math.max(2, Math.min(10, Math.ceil(height * 0.25)));
    const top: Color[] = [], bottom: Color[] = [];
    for (let x = box.x0; x < box.x1; x++) {
      top.push(sampleBackground(source, x, box.y0 - radius, box.y0, box.y0));
      bottom.push(sampleBackground(source, x, box.y1, box.y1 + radius, box.y1 - 1));
    }
    const ranked = [...top, ...bottom].sort((a, b) => luminance(a) - luminance(b));
    const paperReference = ranked[Math.floor(ranked.length * 0.75)];
    const isPaper = (color: Color) => luminance(paperReference) - luminance(color) < 30;
    for (let x = 0; x < width; x++) {
      const upperSample = top[x], lowerSample = bottom[x];
      if (!isPaper(upperSample)) top[x] = isPaper(lowerSample) ? lowerSample : paperReference;
      if (!isPaper(lowerSample)) bottom[x] = isPaper(upperSample) ? upperSample : paperReference;
    }
    const background = [...top, ...bottom].reduce((sum, color) => sum + luminance(color), 0) / (width * 2);
    const protectedPixels = protectRules(source, box, background);
    const candidates: Color[] = [];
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
        if (candidateCount++ % sampleStride === 0) candidates.push(color);
      }
    }
    const ink = candidates.length ? dominantInk(candidates) : [0, 0, 0] as Color;
    const darkOutside = (x: number, outsideRow: number) => {
      const y = box.y0 + outsideRow;
      if (y < 0 || y >= source.height) return false;
      for (let sx = Math.max(0, box.x0 + x - 1); sx <= Math.min(source.width - 1, box.x0 + x + 1); sx++) {
        if (background - luminance(pixelColor(source.data, y * source.width + sx)) >= 30) return true;
      }
      return false;
    };
    const { own, core } = ownInk(inkMask, width, height, darkOutside);
    const coreHeight = core ? core[1] - core[0] : height;
    const clampRows = core && width >= height * LINE_ASPECT;
    const highest = clampRows ? box.y0 + Math.max(0, Math.floor(core[0] - coreHeight * MAX_RISE_RATIO)) : box.y0;
    const lowest = clampRows ? box.y0 + Math.min(height, Math.ceil(core[1] + coreHeight * MAX_DROP_RATIO)) : box.y1;
    let left = box.x1, right = box.x0, upper = box.y1, lower = box.y0;
    let retainedColored = 0;
    for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) {
      const offset = (y - box.y0) * width + x - box.x0;
      if (protectedPixels[offset] || (inkMask[offset] && !own[offset])) continue;
      const color = pixelColor(source.data, y * source.width + x);
      if (!matchingInk(color, ink)) { if (own[offset]) retainedColored++; continue; }
      const paper = interpolate(top[x - box.x0], bottom[x - box.x0], (y - box.y0 + radius / 2) / (height + radius));
      if (luminance(paper) - luminance(color) < 5) continue;
      let nearInk = false;
      for (let dy = -HALO_RADIUS; dy <= HALO_RADIUS && !nearInk; dy++) for (let dx = -HALO_RADIUS; dx <= HALO_RADIUS; dx++) {
        const sx = x - box.x0 + dx, sy = y - box.y0 + dy;
        if (sx >= 0 && sx < width && sy >= 0 && sy < height && own[sy * width + sx]) { nearInk = true; break; }
      }
      if (!nearInk) continue;
      const target = (y * source.width + x) * 4;
      pixels[target] = paper[0]; pixels[target + 1] = paper[1]; pixels[target + 2] = paper[2];
      left = Math.min(left, x); right = Math.max(right, x + 1); upper = Math.min(upper, Math.max(y, highest)); lower = Math.max(lower, Math.min(y + 1, lowest));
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
