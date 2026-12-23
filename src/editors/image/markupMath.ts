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

export function isMarkupBlank(pixels: ArrayLike<number>) {
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 0) return false;
  return true;
}

export function flattenEncoding(mimeType: string | undefined): { mime: string; quality?: number } {
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') return { mime: 'image/jpeg', quality: 0.95 };
  if (mimeType === 'image/webp') return { mime: 'image/webp', quality: 0.95 };
  return { mime: 'image/png' };
}

export type MarkupPoint = { x: number; y: number };
type MarkupContext = Pick<CanvasRenderingContext2D, 'beginPath' | 'moveTo' | 'lineTo' | 'stroke' | 'fillText'> & { fillStyle: unknown; font: string; globalAlpha: number };

export function drawMarkupText(ctx: MarkupContext, text: string, point: MarkupPoint, color: string, brushSize: number) {
  ctx.globalAlpha = 1;
  ctx.fillStyle = color;
  ctx.font = `bold ${Math.max(16, brushSize * 4)}px sans-serif`;
  ctx.fillText(text, point.x, point.y);
}

export function strokeMarkupPath(ctx: MarkupContext, points: MarkupPoint[]) {
  if (points.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.stroke();
}
