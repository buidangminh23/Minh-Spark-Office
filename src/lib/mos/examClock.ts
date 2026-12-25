export function createExamClock(initialSec: number, now: () => number = () => performance.now()) {
  const base = now() - Math.max(0, initialSec) * 1000;
  return { elapsed: () => Math.max(0, Math.floor((now() - base) / 1000)) };
}

export function shortcutKey({ key, code }: Pick<KeyboardEvent, 'key' | 'code'>) {
  const typed = key.toLowerCase();
  return typed.length > 1 || /^[a-z]$/.test(typed) ? typed : /^Key([A-Z])$/.exec(code)?.[1].toLowerCase() ?? typed;
}

export function cappedDuration(elapsedSec: number, limitSec: number | null) {
  return Math.max(1, limitSec === null ? elapsedSec : Math.min(elapsedSec, limitSec));
}
