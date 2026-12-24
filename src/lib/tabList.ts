import type { KeyboardEvent } from 'react';

const STEPS: Partial<Record<string, (index: number, count: number) => number>> = {
  ArrowRight: (index, count) => (index + 1) % count,
  ArrowDown: (index, count) => (index + 1) % count,
  ArrowLeft: (index, count) => (index + count - 1) % count,
  ArrowUp: (index, count) => (index + count - 1) % count,
  Home: () => 0,
  End: (_index, count) => count - 1,
};

export function nextTabIndex(key: string, index: number, count: number) {
  const step = Object.hasOwn(STEPS, key) ? STEPS[key] : undefined;
  return step && index >= 0 && count > 0 ? step(index, count) : null;
}

export function moveTabFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')).filter((tab) => !tab.hasAttribute('disabled'));
  const next = nextTabIndex(event.key, tabs.indexOf(event.target as HTMLElement), tabs.length);
  if (next === null) return;
  event.preventDefault();
  tabs[next].focus();
}
