export type CropPercents = { top: number; right: number; bottom: number; left: number };

const MAX_SIDE_PERCENT = 45;

export function cropPercentsForAspect(width: number, height: number, ratio: string): CropPercents {
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  const [rw, rh] = ratio.split(':').map(Number);
  if (!(width > 0) || !(height > 0) || !(rw > 0) || !(rh > 0)) return none;
  const target = rw / rh;
  let keepWidth = 1;
  let keepHeight = 1;
  if (width / height > target) keepWidth = (target * height) / width;
  else keepHeight = width / target / height;
  const side = (keep: number) => Math.min(MAX_SIDE_PERCENT, Math.round(((1 - keep) / 2) * 10000) / 100);
  const horizontal = side(keepWidth);
  const vertical = side(keepHeight);
  return { top: vertical, bottom: vertical, left: horizontal, right: horizontal };
}
