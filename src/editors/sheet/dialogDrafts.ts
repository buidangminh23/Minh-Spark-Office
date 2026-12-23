export type DraftStore<T> = {
  read: (key: string | null, base: T | null) => T | null;
  write: (key: string | null, base: T | null, draft: T) => void;
  clear: (key: string | null) => void;
  entries: () => { key: string; draft: T }[];
};

export function createDraftStore<T>(): DraftStore<T> {
  const drafts = new Map<string, { base: string; draft: T }>();
  return {
    read: (key, base) => {
      const entry = key === null ? undefined : drafts.get(key);
      return entry && entry.base === JSON.stringify(base) ? entry.draft : null;
    },
    write: (key, base, draft) => {
      if (key === null) return;
      const source = JSON.stringify(base);
      if (JSON.stringify(draft) === source) drafts.delete(key);
      else drafts.set(key, { base: source, draft });
    },
    clear: (key) => {
      if (key !== null) drafts.delete(key);
    },
    entries: () => [...drafts].map(([key, entry]) => ({ key, draft: entry.draft })),
  };
}
