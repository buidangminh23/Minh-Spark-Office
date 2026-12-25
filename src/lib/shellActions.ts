import type { FileMeta } from './storage';
import { removeVietnameseAccents } from './vietnamUtils';

export const renamePatch = (name: string): Partial<FileMeta> => ({ name });

export const isNewName = (next: string, current: string) => Boolean(next.trim()) && next !== current;

export function renameFromDraft(draft: string | null, current: string, cancelled = false) {
  const next = draft?.trim() ?? '';
  return !cancelled && isNewName(next, current) ? next : null;
}

export function localDateStamp(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function guarded<A extends unknown[]>(action: (...args: A) => Promise<void>, onError: (error: unknown) => void) {
  return async (...args: A): Promise<void> => {
    try { await action(...args); } catch (error) { onError(error); }
  };
}

export async function copyText(text: string, clipboard: Pick<Clipboard, 'writeText'> | undefined = globalThis.navigator?.clipboard): Promise<boolean> {
  if (!clipboard) return false;
  return clipboard.writeText(text).then(() => true, () => false);
}

const searchable = (text: string) => removeVietnameseAccents(text).toLowerCase();

export function textMatches(query: string, ...texts: Array<string | undefined>) {
  const haystack = texts.map((text) => searchable(text ?? '')).join('\n');
  return searchable(query).split(/\s+/).every((word) => haystack.includes(word));
}

export const withExtension = (name: string, extension: string) => (name.toLowerCase().endsWith(extension) ? name : `${name}${extension}`);
