import { createStore, promisifyRequest, set, type UseStore } from 'idb-keyval';
import type { FileContent, FileMeta, WorkspaceBackup } from './storage';

export type UnsavedCopy = { meta: FileMeta; content: FileContent; at: number; base?: number; declined?: boolean };

let store: UseStore | null = null;
const unsavedStore = () => (store ??= createStore('minh-office-unsaved', 'changes'));

export const unsavedKey = (scope: string | null, fileId: string) => `${scope ?? 'local'}:${fileId}`;

export async function keepUnsaved(scope: string | null, meta: FileMeta, content: FileContent, at = Date.now(), base?: number) {
  await set(unsavedKey(scope, meta.id), { meta, content, at, base } satisfies UnsavedCopy, unsavedStore());
}

type StoredCopy = { key: string; copy: UnsavedCopy };

const eachSlot = (target: IDBObjectStore, primary: string, visit: (cursor: IDBCursorWithValue) => void) => {
  for (const range of [IDBKeyRange.only(primary), IDBKeyRange.bound(`${primary}#`, `${primary}#\uffff`)]) {
    const request = target.openCursor(range);
    request.onsuccess = () => {
      if (!request.result) return;
      visit(request.result);
      request.result.continue();
    };
  }
};

async function readCopies(primary: string): Promise<StoredCopy[]> {
  const copies: StoredCopy[] = [];
  await unsavedStore()('readonly', (target) => {
    eachSlot(target, primary, (cursor) => {
      const copy = cursor.value as UnsavedCopy | undefined;
      if (copy?.content && copy.meta) copies.push({ key: String(cursor.key), copy });
    });
    return promisifyRequest(target.transaction);
  });
  return copies.sort((a, b) => b.copy.at - a.copy.at);
}

export async function readUnsaved(scope: string | null, fileId: string): Promise<UnsavedCopy | null> {
  return (await readCopies(unsavedKey(scope, fileId)))[0]?.copy ?? null;
}

export async function discardUnsaved(scope: string | null, fileId: string) {
  await unsavedStore()('readwrite', (target) => {
    eachSlot(target, unsavedKey(scope, fileId), (cursor) => { cursor.delete(); });
    return promisifyRequest(target.transaction);
  });
}

const ORPHAN_AGE = 30 * 24 * 60 * 60 * 1000;

export async function pruneUnsaved(scope: string | null, fileIds: string[], now = Date.now()) {
  if (!fileIds.length) return;
  const prefix = unsavedKey(scope, '');
  const known = new Set(fileIds);
  await unsavedStore()('readwrite', (target) => {
    const request = target.openCursor(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const [fileId] = String(cursor.key).slice(prefix.length).split('#');
      const at = (cursor.value as UnsavedCopy | undefined)?.at ?? 0;
      if (!known.has(fileId) && now - at > ORPHAN_AGE) cursor.delete();
      cursor.continue();
    };
    return promisifyRequest(target.transaction);
  });
}

const sameCopy = (stored: UnsavedCopy | undefined, copy: UnsavedCopy) => stored?.at === copy.at;

async function writeCopies(put: StoredCopy | null, remove: StoredCopy[]) {
  await unsavedStore()('readwrite', (target) => {
    if (put) target.put(put.copy, put.key);
    for (const { key, copy } of remove) {
      if (key === put?.key) continue;
      const request = target.get(key);
      request.onsuccess = () => { if (sameCopy(request.result as UnsavedCopy | undefined, copy)) target.delete(key); };
    }
    return promisifyRequest(target.transaction);
  });
}

async function markCopy({ key, copy }: StoredCopy) {
  await unsavedStore()('readwrite', (target) => {
    const request = target.get(key);
    request.onsuccess = () => { if (sameCopy(request.result as UnsavedCopy | undefined, copy)) target.put(copy, key); };
    return promisifyRequest(target.transaction);
  });
}

export function savedSinceCopy(copy: UnsavedCopy, meta: FileMeta) {
  return meta.updatedAt > (copy.base ?? copy.at);
}

const isPlainObject = (value: object) => {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const definedKeys = (value: object) => Object.entries(value).filter(([, item]) => item !== undefined).map(([key]) => key);

export function sameContent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b) || a instanceof ArrayBuffer || b instanceof ArrayBuffer) {
    const left = a instanceof ArrayBuffer ? new Uint8Array(a) : ArrayBuffer.isView(a) ? new Uint8Array(a.buffer, a.byteOffset, a.byteLength) : null;
    const right = b instanceof ArrayBuffer ? new Uint8Array(b) : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : null;
    if (!left || !right || left.length !== right.length) return false;
    return left.every((byte, index) => byte === right[index]);
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => sameContent(item, b[index]));
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const leftKeys = definedKeys(a);
  const rightKeys = definedKeys(b);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameContent((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

const DERIVED_FIELDS: Partial<Record<FileContent['kind'], readonly string[]>> = { pdf: ['pageCount'], image: ['zoom', 'width', 'height'] };
const DEFAULT_FIELDS: Partial<Record<FileContent['kind'], Record<string, readonly unknown[]>>> = {
  image: { rotation: [0], flipX: [false], flipY: [false], filter: ['', 'none'] },
};

export function comparableContent(content: FileContent): Record<string, unknown> {
  const derived = DERIVED_FIELDS[content.kind] ?? [];
  const defaults = DEFAULT_FIELDS[content.kind] ?? {};
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(content)) {
    if (derived.includes(key) || defaults[key]?.includes(value) || value === undefined || (Array.isArray(value) && value.length === 0)) continue;
    result[key] = value;
  }
  return result;
}

export function sameDocument(a: FileContent | null | undefined, b: FileContent | null | undefined) {
  if (!a || !b) return a === b;
  return a.kind === b.kind && sameContent(comparableContent(a), comparableContent(b));
}

export function hasRealUnsavedChanges(copy: UnsavedCopy | null, meta: FileMeta, saved: FileContent) {
  return Boolean(copy && copy.content.kind === meta.kind && !sameDocument(copy.content, saved));
}

async function currentContent(scope: string | null, meta: FileMeta, saved: FileContent) {
  const copies = await readCopies(unsavedKey(scope, meta.id));
  return copies.find(({ copy }) => !copy.declined && hasRealUnsavedChanges(copy, meta, saved) && !savedSinceCopy(copy, meta))?.copy.content ?? saved;
}

export async function loadCurrentContent(scope: string | null, meta: FileMeta, load: (id: string) => Promise<FileContent | undefined>) {
  const saved = await load(meta.id);
  return saved && currentContent(scope, meta, saved);
}

export async function withCurrentContents(scope: string | null, backup: WorkspaceBackup): Promise<WorkspaceBackup> {
  const contents = Object.assign(Object.create(null) as WorkspaceBackup['contents'], backup.contents);
  for (const meta of backup.files) {
    const saved = contents[meta.id];
    if (saved) contents[meta.id] = await currentContent(scope, meta, saved);
  }
  return { ...backup, contents };
}

export function createDraftSession() {
  const slot = crypto.randomUUID();
  let mine: StoredCopy | null = null;
  let declined: StoredCopy[] = [];
  let waiting: StoredCopy[] = [];
  let opened: FileMeta | null = null;
  let base: number | undefined;
  let turn = 0;
  let reverted: { scope: string | null; meta: FileMeta; content: FileContent; turn: number } | null = null;
  const next = () => {
    const [stored] = waiting;
    return stored && opened ? { copy: stored.copy, savedSince: savedSinceCopy(stored.copy, opened) } : null;
  };
  return {
    async open(scope: string | null, meta: FileMeta, saved: FileContent) {
      opened = meta;
      base = meta.updatedAt;
      mine = null;
      declined = [];
      const copies = (await readCopies(unsavedKey(scope, meta.id)).catch(() => [])).filter(({ copy }) => copy.content.kind === meta.kind);
      waiting = copies.filter(({ copy }) => hasRealUnsavedChanges(copy, meta, saved));
      const redundant = copies.filter((stored) => !waiting.includes(stored));
      if (redundant.length) await writeCopies(null, redundant).catch(() => undefined);
      return next();
    },
    next,
    async choose(copy: UnsavedCopy, restore: boolean) {
      const stored = waiting.find((item) => item.copy === copy);
      if (!stored) return;
      waiting = waiting.filter((item) => item !== stored);
      const chosen = { key: stored.key, copy: { ...copy, declined: !restore, base: restore ? base : copy.base } };
      if (restore) {
        mine = chosen;
        declined = [];
      } else declined.push(chosen);
      await markCopy(chosen).catch(() => undefined);
    },
    async keep(scope: string | null, meta: FileMeta, content: FileContent, stored: FileContent | undefined) {
      const previous = mine;
      turn += 1;
      reverted = null;
      if (sameDocument(content, stored)) {
        reverted = { scope, meta, content, turn };
        mine = null;
        if (previous) await writeCopies(null, [previous]).catch(() => undefined);
        return;
      }
      const replaced = [...declined, ...(previous ? [previous] : [])];
      const written = { key: `${unsavedKey(scope, meta.id)}#${slot}`, copy: { meta, content, at: Math.max(Date.now(), (previous?.copy.at ?? 0) + 1), base } };
      mine = written;
      try {
        await writeCopies(written, replaced);
        declined = [];
      } catch (error) {
        if (mine === written) mine = previous;
        throw error;
      }
    },
    startSave: () => ({ copy: mine, turn }),
    async saved(meta: FileMeta, edited: boolean, { copy: started, turn: startTurn }: { copy: StoredCopy | null; turn: number }, content?: FileContent) {
      base = meta.updatedAt;
      const newer = mine === started ? null : mine;
      const replaced = [...(started ? [started] : []), ...(edited ? declined : [])];
      mine = newer && { key: newer.key, copy: { ...newer.copy, base } };
      if (edited) declined = [];
      if (replaced.length) await writeCopies(null, replaced).catch(() => undefined);
      if (mine) await markCopy(mine).catch(() => undefined);
      else if (reverted && reverted.turn > startTurn && content) await this.keep(reverted.scope, { ...reverted.meta, updatedAt: meta.updatedAt }, reverted.content, content);
    },
    async ensure(load: (id: string) => Promise<FileContent | undefined>) {
      const known = mine;
      if (!known) return;
      const [primary] = known.key.split('#');
      const kept = (await readCopies(primary)).find(({ key }) => key === known.key);
      if (sameCopy(kept?.copy, known.copy) && !kept?.copy.declined) return;
      const stored = await load(known.copy.meta.id).catch(() => null);
      if (mine !== known || stored === undefined) return;
      if (sameDocument(known.copy.content, stored)) {
        mine = null;
        await writeCopies(null, [known]);
        return;
      }
      const written = { key: `${primary}#${slot}`, copy: { ...known.copy, declined: false } };
      await writeCopies(written, [known]);
      if (mine === known) mine = written;
    },
  };
}
