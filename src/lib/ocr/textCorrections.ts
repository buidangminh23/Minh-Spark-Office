import type { GrayImage, OcrBox } from './pagePrep';

type Reading = { text: string; confidence: number };

const AREA_UNIT = /(?<![\p{L}])([kcdm]?m)\?(?![\p{L}\p{N}])/gu;
const RESOLVED_CONFIDENCE = 0.9;
const UNRESOLVED_CONFIDENCE = 0.5;
const LONE_UNIT = /^[kcdm]?m\?$/;
const MEASURED_UNIT = /\d\s?[kcdm]?m\?(?![\p{L}\p{N}])/u;
const MIN_GLYPH_HEIGHT = 7;
const TWO_BALANCE = 0.08;
const THREE_BALANCE = 0.17;

export function correctOcrText(text: string): string {
  return text
    .replace(/^[dđ]vt$/iu, 'ĐVT')
    .replace(/(?<![\p{L}\p{N}])[Il]x(?=\d)/gu, '1x')
    .replace(/^(\P{L}*\d{1,3}(?:[.,]\d{3})+ )ạ(?=\P{L}*$)/u, '$1đ')
    .replace(/(\d{1,3}(?:[.,]\d{3})+ )a(?=$|[\s,;.)])/gu, '$1đ');
}

export function findSuperscripts(image: GrayImage, box: OcrBox, canTouch = false): OcrBox[] {
  const x0 = Math.max(0, Math.floor(box.x0)), x1 = Math.min(image.width, Math.ceil(box.x1));
  const y0 = Math.max(0, Math.floor(box.y0)), y1 = Math.min(image.height, Math.ceil(box.y1));
  const width = x1 - x0, height = y1 - y0;
  if (width <= 0 || height <= 0) return [];
  let darkest = 255, lightest = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const value = image.data[y * image.width + x];
    darkest = Math.min(darkest, value);
    lightest = Math.max(lightest, value);
  }
  if (lightest - darkest < 40) return [];
  const threshold = (darkest + lightest) / 2;
  const isInk = (x: number, y: number) => image.data[y * image.width + x] < threshold;
  const spans = Array.from({ length: width }, (_, column) => {
    let top = -1, bottom = -1;
    for (let y = y0; y < y1; y++) if (isInk(x0 + column, y)) { if (top < 0) top = y; bottom = y + 1; }
    return { top, bottom };
  });
  const inked = spans.filter(({ top }) => top >= 0);
  if (!inked.length) return [];
  const bottoms = inked.map(({ bottom }) => bottom).sort((left, right) => left - right), tops = inked.map(({ top }) => top).sort((left, right) => left - right);
  const baseline = bottoms[Math.floor(bottoms.length * 0.8)];
  const body = Math.max(1, baseline - tops[Math.floor(tops.length / 2)]);
  const isRaised = (bottom: number) => bottom <= baseline - body * 0.3;
  const isPart = ({ top, bottom }: { top: number; bottom: number }) => top >= 0 && (!canTouch || isRaised(bottom));
  const faint = lightest - (lightest - darkest) * 0.2;
  const isClearBelow = (from: number, to: number, bottom: number) => {
    for (let y = bottom + 2; y < baseline; y++) for (let x = from; x < to; x++) if (image.data[y * image.width + x] < faint) return false;
    return true;
  };
  const found: OcrBox[] = [];
  for (let column = 0; column < width; column++) {
    if (!isPart(spans[column])) continue;
    const start = column;
    let top = y1, bottom = y0;
    while (column < width && isPart(spans[column])) {
      top = Math.min(top, spans[column].top);
      bottom = Math.max(bottom, spans[column].bottom);
      column++;
    }
    const glyphHeight = bottom - top, glyphWidth = column - start;
    const isGlyph = glyphHeight >= Math.max(5, body * 0.4) && glyphWidth >= glyphHeight * 0.35 && glyphWidth <= glyphHeight * 1.3;
    if (isGlyph && isRaised(bottom) && isClearBelow(x0 + start, x0 + column, bottom)) found.push({ x0: x0 + start, y0: top, x1: x0 + column, y1: bottom });
  }
  return found;
}

export function classifySuperscript(image: GrayImage, glyph: OcrBox): '²' | '³' | null {
  const width = glyph.x1 - glyph.x0, height = glyph.y1 - glyph.y0;
  if (height < MIN_GLYPH_HEIGHT || width < 3) return null;
  let darkest = 255, lightest = 0;
  for (let y = glyph.y0; y < glyph.y1; y++) for (let x = glyph.x0; x < glyph.x1; x++) {
    const value = image.data[y * image.width + x];
    darkest = Math.min(darkest, value);
    lightest = Math.max(lightest, value);
  }
  if (lightest - darkest < 40) return null;
  const half = Math.floor(width / 2);
  let left = 0, right = 0;
  for (let y = glyph.y0 + Math.round(height * 0.6); y < glyph.y0 + Math.round(height * 0.85); y++) for (let x = 0; x < half; x++) {
    left += lightest - image.data[y * image.width + glyph.x0 + x];
    right += lightest - image.data[y * image.width + glyph.x1 - 1 - x];
  }
  if (!left && !right) return null;
  const balance = (right - left) / (right + left);
  return balance < TWO_BALANCE ? '²' : balance > THREE_BALANCE ? '³' : null;
}

export function restoreAreaUnits(reading: Reading, image: GrayImage, box: OcrBox): Reading {
  const units = [...reading.text.matchAll(AREA_UNIT)];
  if (!units.length) return reading;
  let glyphs = findSuperscripts(image, box);
  if (!glyphs.length && LONE_UNIT.test(reading.text.trim())) glyphs = findSuperscripts(image, box, true).slice(-1);
  if (!glyphs.length && !LONE_UNIT.test(reading.text.trim()) && !MEASURED_UNIT.test(reading.text)) return reading;
  const marks = glyphs.map((glyph) => classifySuperscript(image, glyph));
  if (marks.length !== units.length || marks.includes(null)) return { ...reading, confidence: Math.min(reading.confidence, UNRESOLVED_CONFIDENCE) };
  let index = 0;
  return { text: reading.text.replace(AREA_UNIT, (_, unit: string) => unit + marks[index++]), confidence: Math.max(reading.confidence, RESOLVED_CONFIDENCE) };
}
