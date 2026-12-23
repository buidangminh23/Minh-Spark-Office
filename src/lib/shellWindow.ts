import { tabFrameId } from './documentTabs';

export function shellWindow(win: Window = window): Window {
  if (!tabFrameId(win)) return win;
  try {
    return win.parent.location.origin === win.location.origin ? win.parent : win;
  } catch {
    return win;
  }
}

export function shellSlot<T>(key: string, win: Window = window): T | undefined {
  return (shellWindow(win) as unknown as Record<string, T | undefined>)[key];
}
