export type CropPercents = { top: number; right: number; bottom: number; left: number };

export type CropSide = keyof CropPercents;
export type ViewTransform = { rotation: number; flipX: boolean; flipY: boolean };

const MAX_SIDE_PERCENT = 45;
const SIDES: CropSide[] = ['top', 'right', 'bottom', 'left'];

export function imageSideForView(side: CropSide, { rotation, flipX, flipY }: ViewTransform): CropSide {
  const index = (((SIDES.indexOf(side) - Math.round(rotation / 90)) % 4) + 4) % 4;
  const flipped = index % 2 === 0 ? flipY : flipX;
  return SIDES[flipped ? (index + 2) % 4 : index];
}

export function flipForView(direction: 'horizontal' | 'vertical', rotation: number): 'flipX' | 'flipY' {
  const quarter = Math.round(rotation / 90) % 2 !== 0;
  return (direction === 'horizontal') !== quarter ? 'flipX' : 'flipY';
}

export function cropPercentsForView(width: number, height: number, ratio: string, view: ViewTransform): CropPercents {
  const quarter = Math.round(view.rotation / 90) % 2 !== 0;
  const visible = quarter ? cropPercentsForAspect(height, width, ratio) : cropPercentsForAspect(width, height, ratio);
  const result = { ...visible };
  for (const side of SIDES) result[imageSideForView(side, view)] = visible[side];
  return result;
}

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

export function cropRect(width: number, height: number, { top, right, bottom, left }: CropPercents) {
  const x = Math.min(width - 1, Math.round((width * left) / 100));
  const y = Math.min(height - 1, Math.round((height * top) / 100));
  return {
    x,
    y,
    width: Math.max(1, Math.round(width * (1 - right / 100)) - x),
    height: Math.max(1, Math.round(height * (1 - bottom / 100)) - y),
  };
}
