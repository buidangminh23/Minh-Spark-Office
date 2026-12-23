export function clampNumber(value: string | number | undefined | null, min: number, max: number, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function clampInt(value: string | number | undefined | null, min: number, max: number, fallback: number): number {
  return Math.round(clampNumber(value, min, max, fallback));
}

export function numberDraftValue(text: string, current: number, min: number, max: number): number | null {
  const parsed = Number(text);
  if (text.trim() === '' || !Number.isFinite(parsed)) return null;
  const next = Math.min(max, Math.max(min, parsed));
  return next === current ? null : next;
}

export function changedFields<T extends object>(initial: T, draft: T): Partial<T> {
  const patch: Partial<T> = {};
  for (const key of Object.keys(draft) as (keyof T)[]) {
    if (!Object.is(initial[key], draft[key])) patch[key] = draft[key];
  }
  return patch;
}

export function sanitizeBox(
  draft: { x: number; y: number; width: number; height: number; rotation: number },
  original: { x: number; y: number; width: number; height: number; rotation?: number }
) {
  const finite = (value: number, fallback: number) => (Number.isFinite(value) ? value : fallback);
  const positive = (value: number, fallback: number) => (Number.isFinite(value) && value > 0 ? value : fallback);
  const rotation = finite(draft.rotation, original.rotation ?? 0);
  return {
    x: finite(draft.x, original.x),
    y: finite(draft.y, original.y),
    width: positive(draft.width, original.width),
    height: positive(draft.height, original.height),
    rotation: ((rotation % 360) + 360) % 360,
  };
}
