import type { MediaPage } from '../mediaConversion';
import { flattenBackground, rgbaToGray, uprightAngle, type OcrBox } from './pagePrep';

const MIN_ANGLE = 0.15;
const SAME_SIZE_SKEW = 3;
const EDGE_TRIM = 3;

export function signedAngle(angle: number): number {
  return ((angle % 360) + 540) % 360 - 180;
}

export function turnedSize(width: number, height: number, angle: number): { width: number; height: number } {
  const quarter = Math.round(angle / 90) * 90;
  const radians = (Math.abs(angle - quarter) <= SAME_SIZE_SKEW ? quarter : angle) * Math.PI / 180;
  const cos = Math.abs(Math.cos(radians)), sin = Math.abs(Math.sin(radians));
  return { width: width * cos + height * sin, height: width * sin + height * cos };
}

export function turnBox(box: OcrBox, width: number, height: number, angle: number): OcrBox {
  const size = turnedSize(width, height, angle);
  const radians = angle * Math.PI / 180;
  const cos = Math.cos(radians), sin = Math.sin(radians);
  const corners = [[box.x0, box.y0], [box.x1, box.y0], [box.x1, box.y1], [box.x0, box.y1]].map(([x, y]) => {
    const dx = x - width / 2, dy = y - height / 2;
    return [cos * dx - sin * dy + size.width / 2, sin * dx + cos * dy + size.height / 2];
  });
  const xs = corners.map(([x]) => x), ys = corners.map(([, y]) => y);
  return { x0: Math.max(0, Math.min(...xs)), y0: Math.max(0, Math.min(...ys)), x1: Math.min(size.width, Math.max(...xs)), y1: Math.min(size.height, Math.max(...ys)) };
}

function paperColor(data: Uint8ClampedArray, width: number, height: number): string {
  const samples: number[][] = [];
  const add = (x: number, y: number) => { const at = (y * width + x) * 4; samples.push([data[at], data[at + 1], data[at + 2]]); };
  for (let x = 0; x < width; x += 8) { add(x, Math.min(4, height - 1)); add(x, Math.max(0, height - 5)); }
  for (let y = 0; y < height; y += 8) { add(Math.min(4, width - 1), y); add(Math.max(0, width - 5), y); }
  return `rgb(${[0, 1, 2].map((channel) => samples.map((color) => color[channel]).sort((a, b) => a - b)[Math.floor(samples.length * 0.6)]).join(' ')})`;
}

async function withPageCanvas<T>(image: Blob, paint: (canvas: HTMLCanvasElement, context: CanvasRenderingContext2D) => Promise<T> | T): Promise<T> {
  const url = URL.createObjectURL(image);
  const picture = new Image();
  picture.src = url;
  const canvas = document.createElement('canvas');
  try {
    await picture.decode();
    canvas.width = picture.naturalWidth;
    canvas.height = picture.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Không khởi tạo được ảnh để nhận dạng chữ.');
    context.drawImage(picture, 0, 0);
    return await paint(canvas, context);
  } finally {
    picture.src = '';
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0;
  }
}

export async function findUprightAngle(image: Blob): Promise<number> {
  return withPageCanvas(image, (canvas, context) => {
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const angle = signedAngle(uprightAngle(flattenBackground(rgbaToGray(data, canvas.width, canvas.height))));
    return Math.abs(angle) < MIN_ANGLE ? 0 : angle;
  });
}

export async function turnPage(page: MediaPage, angle: number): Promise<void> {
  if (!page.image || !angle) return;
  page.image = await withPageCanvas(page.image, async (source, sourceContext) => {
    const size = turnedSize(source.width, source.height, angle);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(size.width);
    canvas.height = Math.round(size.height);
    try {
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Không tạo được nền trang PDF.');
      context.fillStyle = paperColor(sourceContext.getImageData(0, 0, source.width, source.height).data, source.width, source.height);
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.imageSmoothingQuality = 'high';
      context.translate(canvas.width / 2, canvas.height / 2);
      context.rotate(angle * Math.PI / 180);
      const trim = angle % 90 ? EDGE_TRIM : 0;
      context.drawImage(source, trim, trim, source.width - trim * 2, source.height - trim * 2, trim - source.width / 2, trim - source.height / 2, source.width - trim * 2, source.height - trim * 2);
      return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Không lưu được nền trang PDF.')), 'image/png'));
    } finally { canvas.width = canvas.height = 0; }
  });
  const { width, height } = page;
  const turned = <T extends { x: number; y: number; width: number; height: number }>(line: T): T => {
    const box = turnBox({ x0: line.x, y0: line.y, x1: line.x + line.width, y1: line.y + line.height }, width, height, angle);
    return { ...line, x: box.x0, y: box.y0, width: box.x1 - box.x0, height: box.y1 - box.y0 };
  };
  page.lines = page.lines.map(turned);
  page.ocrLines = page.ocrLines?.map(turned);
  Object.assign(page, turnedSize(width, height, angle));
}
