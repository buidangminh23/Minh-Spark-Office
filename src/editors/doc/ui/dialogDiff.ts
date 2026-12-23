export function changedFields<T extends Record<string, unknown>>(initial: T, current: T): Set<keyof T> {
  const changed = new Set<keyof T>();
  for (const key of Object.keys(current) as (keyof T)[]) if (!Object.is(initial[key], current[key])) changed.add(key);
  return changed;
}

export function rememberTouched<T extends Record<string, unknown>>(touched: Set<keyof T>, initial: T, current: T): Set<keyof T> {
  for (const key of changedFields(initial, current)) touched.add(key);
  return touched;
}
