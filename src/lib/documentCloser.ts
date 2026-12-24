import { useLayoutEffect, useRef } from 'react';

type Closer = (close: boolean) => Promise<boolean>;

export function createDocumentCloseRegistry() {
  const closers: Closer[] = [];
  let pending: Promise<boolean> | null = null;
  let pendingClose: boolean | null = null;
  let tail: Promise<unknown> = Promise.resolve();
  return {
    register(closer: Closer) {
      closers.push(closer);
      return () => {
        const index = closers.lastIndexOf(closer);
        if (index >= 0) closers.splice(index, 1);
      };
    },
    flush() {
      for (const closer of [...closers].reverse()) {
        try {
          void closer(false).catch(() => false);
        } catch {
          continue;
        }
      }
    },
    save(close: boolean, allowEmpty = false): Promise<boolean> {
      if (pending && (pendingClose === close || closers.length <= 1)) return pending;
      const run = async () => {
        if (!closers.length) return allowEmpty;
        const targets = close ? closers.slice(-1) : [...closers].reverse();
        let saved = true;
        for (const closer of targets) {
          if (!(await Promise.resolve().then(() => closer(close)).catch(() => false))) saved = false;
        }
        return saved;
      };
      const current: Promise<boolean> = tail.then(run);
      pending = current;
      pendingClose = close;
      tail = current.catch(() => false);
      void current.finally(() => {
        if (pending === current) {
          pending = null;
          pendingClose = null;
        }
      });
      return current;
    },
  };
}

const registry = createDocumentCloseRegistry();

export async function saveAndCloseActiveDocument(): Promise<boolean> {
  return registry.save(true);
}

export const saveActiveDocumentForExit = () => registry.save(false, true);

export const flushOpenDocuments = () => registry.flush();

export function useDocumentCloser(close: Closer) {
  const latest = useRef(close);
  useLayoutEffect(() => {
    latest.current = close;
  });
  useLayoutEffect(() => registry.register((close) => latest.current(close)), []);
}
