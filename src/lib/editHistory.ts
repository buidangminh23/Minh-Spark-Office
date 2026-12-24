export type EditHistoryOptions<T> = {
  maxSteps?: number;
  maxBytes?: number;
  groupWindowMs?: number;
  payloads?: (state: T) => (string | undefined)[];
};

const DEFAULT_MAX_STEPS = 100;
const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;
const DEFAULT_GROUP_WINDOW_MS = 1000;

export function createEditHistory<T>({
  maxSteps = DEFAULT_MAX_STEPS,
  maxBytes = DEFAULT_MAX_BYTES,
  groupWindowMs = DEFAULT_GROUP_WINDOW_MS,
  payloads = () => [],
}: EditHistoryOptions<T> = {}) {
  const past: T[] = [];
  const future: T[] = [];
  let group: string | null = null;
  let groupedAt = 0;

  const retainedBytes = (live: T) => {
    const shared = new Set(payloads(live));
    const kept = new Set<string>();
    for (const state of [...past, ...future]) {
      for (const payload of payloads(state)) if (payload && !shared.has(payload)) kept.add(payload);
    }
    let total = 0;
    for (const payload of kept) total += payload.length;
    return total;
  };

  const trim = (live: T) => {
    while (past.length > maxSteps) past.shift();
    while ((past.length > 1 || future.length > 1) && retainedBytes(live) > maxBytes) {
      if (past.length >= future.length) past.shift();
      else future.shift();
    }
  };

  const step = (from: T[], to: T[], current: T): T | null => {
    const target = from.pop();
    if (target === undefined) return null;
    to.push(current);
    group = null;
    trim(target);
    return target;
  };

  return {
    record(before: T, after: T, editGroup: string | null = null, now = Date.now()) {
      const continues = editGroup !== null && editGroup === group && past.length > 0 && now - groupedAt <= groupWindowMs;
      group = editGroup;
      groupedAt = now;
      future.length = 0;
      if (!continues) past.push(before);
      trim(after);
    },
    undo: (current: T) => step(past, future, current),
    redo: (current: T) => step(future, past, current),
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    clear() {
      past.length = 0;
      future.length = 0;
      group = null;
    },
  };
}
