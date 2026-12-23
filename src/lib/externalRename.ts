import { useEffect, useRef } from 'react';

const EXTERNAL_RENAME_EVENT = 'office-external-rename';

export function announceExternalRename(name: string, target: EventTarget = window) {
  return !target.dispatchEvent(new CustomEvent(EXTERNAL_RENAME_EVENT, { detail: name, cancelable: true }));
}

export function onExternalRename(listener: (name: string) => void, target: EventTarget = window) {
  const handle = (event: Event) => {
    event.preventDefault();
    listener((event as CustomEvent<string>).detail);
  };
  target.addEventListener(EXTERNAL_RENAME_EVENT, handle);
  return () => target.removeEventListener(EXTERNAL_RENAME_EVENT, handle);
}

export function useExternalRename(listener: (name: string) => void) {
  const latest = useRef(listener);
  useEffect(() => { latest.current = listener; });
  useEffect(() => onExternalRename((name) => latest.current(name)), []);
}

export function createRenameKeeper() {
  const stale = new Set<string>();
  let current = '';
  return {
    renamed(from: string, to: string) {
      stale.add(from);
      stale.delete(to);
      current = to;
    },
    clear() { stale.clear(); },
    apply<T extends { name: string }>(meta: T, typed = false): T {
      if (!typed && stale.has(meta.name)) return { ...meta, name: current };
      stale.clear();
      return meta;
    },
  };
}
