import type { SlideElement } from './slideTypes';

const SHARED_STYLE_KEYS: ReadonlySet<string> = new Set([
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'textDecoration',
  'textShadow',
  'color',
  'textAlign',
  'isBullet',
  'fill',
  'stroke',
  'strokeWidth',
  'shapeShadow',
  'glow',
  'opacity',
  'borderRadius',
  'objectFit',
]);

export function isSharedStylePatch(patch: Partial<SlideElement>): boolean {
  const keys = Object.keys(patch);
  return keys.length > 0 && keys.every((key) => SHARED_STYLE_KEYS.has(key));
}

export function buildSelectionStylePatch(
  elements: SlideElement[],
  selectedIds: string[],
  primaryId: string | null,
  patch: Partial<SlideElement>,
): Record<string, Partial<SlideElement>> {
  if (!primaryId) return {};
  if (selectedIds.length <= 1 || !selectedIds.includes(primaryId) || !isSharedStylePatch(patch)) return { [primaryId]: patch };
  const result: Record<string, Partial<SlideElement>> = {};
  for (const el of elements) {
    if (!selectedIds.includes(el.id)) continue;
    if (el.id !== primaryId && el.locked) continue;
    result[el.id] = patch;
  }
  return result;
}
