export type ImageView = {
  scale: number;
  rotation: number;
  flipX: boolean;
  flipY: boolean;
  width: number;
  height: number;
};

export function screenOffsetToImagePoint(offsetX: number, offsetY: number, view: ImageView) {
  const radians = (view.rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const x = (offsetX * cos + offsetY * sin) / view.scale;
  const y = (-offsetX * sin + offsetY * cos) / view.scale;
  return {
    x: (view.flipX ? -x : x) + view.width / 2,
    y: (view.flipY ? -y : y) + view.height / 2,
  };
}

export function flattenEncoding(mimeType: string | undefined): { mime: string; quality?: number } {
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') return { mime: 'image/jpeg', quality: 0.95 };
  if (mimeType === 'image/webp') return { mime: 'image/webp', quality: 0.95 };
  return { mime: 'image/png' };
}

export type MarkupPoint = { x: number; y: number };
export type MarkupTool = 'pen' | 'highlighter' | 'rect' | 'circle' | 'arrow' | 'censor' | 'text';
export type MarkupShape = { tool: MarkupTool; color: string; size: number; points: MarkupPoint[]; text?: string };
type MarkupContext = Pick<CanvasRenderingContext2D, 'beginPath' | 'moveTo' | 'lineTo' | 'stroke' | 'fillText' | 'strokeRect' | 'fillRect' | 'ellipse' | 'closePath' | 'fill'> & {
  fillStyle: unknown; strokeStyle: unknown; font: string; globalAlpha: number; lineWidth: number; lineCap: string; lineJoin: string;
};
type PathContext = Pick<MarkupContext, 'beginPath' | 'moveTo' | 'lineTo' | 'stroke'>;
type TextContext = Pick<MarkupContext, 'fillText' | 'fillStyle' | 'font' | 'globalAlpha'>;

const CENSOR_FILL = '#0f172a';
const CENSOR_EDGE = '#475569';
const HIGHLIGHTER_ALPHA = 0.35;
const HIGHLIGHTER_WIDTH = 3;
const markupTextSize = (brushSize: number) => Math.max(16, brushSize * 4);
const arrowHeadLength = (brushSize: number) => Math.max(12, brushSize * 3);

export function drawMarkupText(ctx: TextContext, text: string, point: MarkupPoint, color: string, brushSize: number) {
  ctx.globalAlpha = 1;
  ctx.fillStyle = color;
  ctx.font = `bold ${markupTextSize(brushSize)}px sans-serif`;
  ctx.fillText(text, point.x, point.y);
}

export function strokeMarkupPath(ctx: PathContext, points: MarkupPoint[]) {
  if (points.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.stroke();
}

function drawArrow(ctx: MarkupContext, from: MarkupPoint, to: MarkupPoint, size: number) {
  strokeMarkupPath(ctx, [from, to]);
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const head = arrowHeadLength(size);
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - head * Math.cos(angle - Math.PI / 6), to.y - head * Math.sin(angle - Math.PI / 6));
  ctx.lineTo(to.x - head * Math.cos(angle + Math.PI / 6), to.y - head * Math.sin(angle + Math.PI / 6));
  ctx.closePath();
  ctx.fill();
}

export function drawMarkup(ctx: MarkupContext, shapes: MarkupShape[]) {
  for (const { tool, color, size, points, text } of shapes) {
    const from = points[0];
    const to = points[points.length - 1];
    if (!from) continue;
    const x = Math.min(from.x, to.x);
    const y = Math.min(from.y, to.y);
    const width = Math.abs(to.x - from.x);
    const height = Math.abs(to.y - from.y);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = tool === 'highlighter' ? size * HIGHLIGHTER_WIDTH : size;
    ctx.globalAlpha = tool === 'highlighter' ? HIGHLIGHTER_ALPHA : 1;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    if (tool === 'pen' || tool === 'highlighter') strokeMarkupPath(ctx, points.length > 1 ? points : [from, from]);
    else if (tool === 'rect') ctx.strokeRect(x, y, width, height);
    else if (tool === 'circle') {
      ctx.beginPath();
      ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (tool === 'arrow') drawArrow(ctx, from, to, size);
    else if (tool === 'censor') {
      ctx.fillStyle = CENSOR_FILL;
      ctx.fillRect(x, y, width, height);
      ctx.strokeStyle = CENSOR_EDGE;
      ctx.lineWidth = 1;
      ctx.strokeRect(x, y, width, height);
    } else if (text) drawMarkupText(ctx, text, from, color, size);
  }
  ctx.globalAlpha = 1;
}

export function markupTouchesImage({ tool, size, points, text }: MarkupShape, width: number, height: number) {
  const from = points[0];
  const to = points[points.length - 1];
  if (!from) return false;
  if (tool === 'text') {
    const high = markupTextSize(size);
    return Boolean(text) && from.x < width && from.x + high * (text ?? '').length > 0 && from.y > 0 && from.y - high < height;
  }
  if (tool !== 'pen' && tool !== 'highlighter' && from.x === to.x && from.y === to.y) return false;
  const reach = tool === 'arrow' ? arrowHeadLength(size) : size * HIGHLIGHTER_WIDTH;
  let left = from.x;
  let right = from.x;
  let top = from.y;
  let bottom = from.y;
  for (const point of points) {
    left = Math.min(left, point.x);
    right = Math.max(right, point.x);
    top = Math.min(top, point.y);
    bottom = Math.max(bottom, point.y);
  }
  return right + reach > 0 && left - reach < width && bottom + reach > 0 && top - reach < height;
}
