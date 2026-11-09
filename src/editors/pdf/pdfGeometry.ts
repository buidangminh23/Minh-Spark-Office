export type PdfBox = { x: number; y: number; width: number; height: number };
export type ViewPoint = { u: number; v: number };
export type ViewRect = { u: number; v: number; w: number; h: number };
export type PdfPoint = { x: number; y: number };

export function normalizeAngle(angle: number): 0 | 90 | 180 | 270 {
  const value = ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
  return value as 0 | 90 | 180 | 270;
}

export function viewSize(crop: PdfBox, angle: number): { width: number; height: number } {
  const rot = normalizeAngle(angle);
  return rot === 90 || rot === 270 ? { width: crop.height, height: crop.width } : { width: crop.width, height: crop.height };
}

export function viewToPdf(point: ViewPoint, crop: PdfBox, angle: number): PdfPoint {
  const { u, v } = point;
  const { x: x0, y: y0, width: cw, height: ch } = crop;
  switch (normalizeAngle(angle)) {
    case 90:
      return { x: x0 + v, y: y0 + u };
    case 180:
      return { x: x0 + cw - u, y: y0 + v };
    case 270:
      return { x: x0 + cw - v, y: y0 + ch - u };
    default:
      return { x: x0 + u, y: y0 + ch - v };
  }
}

export function viewRectToPdf(rect: ViewRect, crop: PdfBox, angle: number): PdfBox {
  const a = viewToPdf({ u: rect.u, v: rect.v }, crop, angle);
  const b = viewToPdf({ u: rect.u + rect.w, v: rect.v + rect.h }, crop, angle);
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

export function uprightAnchor(rect: ViewRect, crop: PdfBox, angle: number): PdfPoint {
  return viewToPdf({ u: rect.u, v: rect.v + rect.h }, crop, angle);
}

export function rotateVector(dx: number, dy: number, degrees: number): { dx: number; dy: number } {
  const rad = (degrees * Math.PI) / 180;
  return { dx: dx * Math.cos(rad) - dy * Math.sin(rad), dy: dx * Math.sin(rad) + dy * Math.cos(rad) };
}

export function parsePageGroups(text: string, pageCount: number): number[][] | null {
  const groups: number[][] = [];
  for (const raw of text.split(/[,;]/)) {
    const part = raw.trim();
    if (!part) continue;
    const match = /^(\d+)\s*(?:[-–]\s*(\d+))?$/.exec(part);
    if (!match) return null;
    const start = Number(match[1]);
    const end = match[2] === undefined ? start : Number(match[2]);
    if (start < 1 || end < 1 || start > pageCount || end > pageCount) return null;
    const step = start <= end ? 1 : -1;
    const pages: number[] = [];
    for (let n = start; step > 0 ? n <= end : n >= end; n += step) pages.push(n);
    groups.push(pages);
  }
  return groups.length ? groups : null;
}

export function contentBounds(data: Uint8ClampedArray, width: number, height: number, threshold = 245): { left: number; top: number; right: number; bottom: number } | null {
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i + 3] < 8) continue;
      if (data[i] >= threshold && data[i + 1] >= threshold && data[i + 2] >= threshold) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  return right < 0 ? null : { left, top, right: right + 1, bottom: bottom + 1 };
}
