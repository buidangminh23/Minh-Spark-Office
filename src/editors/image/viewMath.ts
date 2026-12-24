const MIN_ZOOM = 10;
const STAGE_CONTROLS = '.image-floating-hud, .image-comments-drawer, .image-info-pill';

export function fitImageZoom(stage: { width: number; height: number }, image: { width: number; height: number }, rotation: number) {
  const margin = stage.width < 600 ? 32 : 80;
  const quarter = Math.round(rotation / 90) % 2 !== 0;
  const width = quarter ? image.height : image.width;
  const height = quarter ? image.width : image.height;
  const percent = Math.min((stage.width - margin) / width, (stage.height - margin) / height, 1) * 100;
  if (percent >= MIN_ZOOM) return Math.round(percent);
  return Math.max(0.1, Math.floor(percent * 10) / 10);
}

export function lowestZoom(fitZoom: number | null) {
  return Math.min(MIN_ZOOM, fitZoom ?? MIN_ZOOM);
}

export function startsInStageControl(target: EventTarget | null) {
  const node = target as { closest?: (selector: string) => unknown } | null;
  return typeof node?.closest === 'function' && Boolean(node.closest(STAGE_CONTROLS));
}
