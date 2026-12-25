import { embedDeviceImage } from './deviceImages';
import { callLibrary, libraryHolder, type LibraryEvent, type LibraryScope } from './nativeLibrary';
import { onLibraryEvent } from './nativeEvents';
import { parseWorkspaceBackup, type FileContent, type FileMeta, type FileVersion, type WorkspaceBackup, type WorkspaceStorage } from './storage';
import type { SyncStatus, SyncedWorkspace } from './syncTypes';

type Call = typeof callLibrary;
type Follow = (listener: (event: LibraryEvent) => void) => () => void;
export type NativeWorkspaceOptions = { call?: Call; follow?: Follow; ownsOpenFiles?: boolean };

const text = async (content: FileContent) => JSON.stringify(await embedDeviceImage(content));
const embeddedVersions = async (versions: readonly FileVersion[]) =>
  JSON.stringify(await Promise.all(versions.map(async (version) => ({ ...version, content: await embedDeviceImage(version.content) }))));

export function cleanMeta(meta: FileMeta): FileMeta {
  const { id, name, kind, createdAt, updatedAt, openedAt, starred, deletedAt, size, preview } = meta;
  return { id, name, kind, createdAt, updatedAt, openedAt: openedAt ?? updatedAt, starred: Boolean(starred), deletedAt: deletedAt ?? null, size: size ?? 0, preview: preview ?? '' };
}

function createCallQueue(call: Call): Call {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(...args: Parameters<Call>) => {
    const result = tail.then(() => call<T>(...args));
    tail = result.catch(() => undefined);
    return result;
  };
}

let sharedQueue: Call | undefined;
export const queuedLibrary = (): Call => (sharedQueue ??= createCallQueue(callLibrary));

export function createNativeStorage(scope: LibraryScope, call: Call = queuedLibrary()): WorkspaceStorage {
  const listFiles = () => call<FileMeta[]>('listFiles', { scope });
  const loadContent = async (id: string) => (await call<FileContent | null>('loadContent', { scope, id })) ?? undefined;
  const listVersions = (id: string) => call<FileVersion[]>('listVersions', { scope, id });

  async function saveFile(meta: FileMeta, content?: FileContent) {
    const saved = structuredClone(cleanMeta(meta));
    const body = content ? await text(structuredClone(content)) : null;
    await call('saveFile', { scope, meta: saved }, [body]);
  }

  async function replaceFile(meta: FileMeta, content: FileContent | undefined, versions: FileVersion[]) {
    const copy = structuredClone({ meta: cleanMeta(meta), content, versions });
    const body = copy.content === undefined ? null : await text(copy.content);
    await call('replaceFile', { scope, meta: copy.meta }, [body, await embeddedVersions(copy.versions)]);
  }

  async function saveVersion(fileId: string, content: FileContent, label?: string): Promise<FileVersion> {
    const copy = structuredClone(content);
    const info = await call<Omit<FileVersion, 'content'>>('saveVersion', { scope, id: fileId, label: label || null }, [await text(copy)]);
    return { ...info, content: copy };
  }

  async function exportBackup(): Promise<WorkspaceBackup> {
    const files = await listFiles();
    const backup: WorkspaceBackup = { format: 'minh-office-backup', version: 3, exportedAt: new Date().toISOString(), files, contents: Object.create(null), versions: Object.create(null) };
    for (const { id } of files) {
      backup.contents[id] = await loadContent(id);
      backup.versions![id] = await listVersions(id);
    }
    return backup;
  }

  async function importBackup(payload: unknown) {
    const data = parseWorkspaceBackup(payload);
    const known = new Set((await listFiles()).map((file) => file.id));
    const added = data.files.filter((file) => data.contents[file.id] && !known.has(file.id));
    for (const file of added.toReversed()) await replaceFile(file, data.contents[file.id], data.versions?.[file.id] ?? []);
    return added.length;
  }

  return {
    listFiles, loadContent, saveFile, listVersions, saveVersion, exportBackup, importBackup, replaceFile,
    updateMeta: (id, patch) => call<FileMeta | null>('updateMeta', { scope, id, patch }),
    removeFile: async (id) => { await call('removeFile', { scope, id }); },
    restoreVersion: (id, versionId) => call<FileContent | null>('restoreVersion', { scope, id, versionId }),
    deleteVersion: async (id, versionId) => { await call('deleteVersion', { scope, id, versionId }); },
  };
}

const sameScope = (left: LibraryScope, right: LibraryScope) => left.kind === right.kind && (left.kind === 'drafts' || right.kind === 'drafts' || left.uid === right.uid);

export function createNativeWorkspace(uid: string, { call = queuedLibrary(), follow = onLibraryEvent, ownsOpenFiles = true }: NativeWorkspaceOptions = {}): SyncedWorkspace {
  const scope: LibraryScope = { kind: 'account', uid };
  const listeners = new Set<() => void>();
  let status: SyncStatus = { state: 'connecting', pending: 0 };
  let release: (() => void) | undefined;
  const show = (next: SyncStatus) => { status = next; for (const listener of listeners) listener(); };
  const receive = (event: LibraryEvent) => {
    if (event.kind === 'syncStatus') show(event.value as SyncStatus);
    else if (event.kind === 'filesChanged' && sameScope(event.value, scope)) show(status);
  };
  const refresh = () => call<SyncStatus>('syncStatus').then(show, (error: unknown) => console.error('Sync status is unavailable', error));

  return {
    ...createNativeStorage(scope, call),
    start() {
      void call('startEngine').then(refresh, (error: unknown) => console.error('Sync could not start', error));
      return () => undefined;
    },
    subscribe(listener) {
      listeners.add(listener);
      if (!release) { release = follow(receive); void refresh(); }
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        release?.();
        release = undefined;
      };
    },
    getStatus: () => status,
    syncNow: async () => { await call('syncNow'); },
    setActiveFile: () => undefined,
    setOpenFiles: (ids) => {
      if (ownsOpenFiles) void call('setOpenFiles', { holder: libraryHolder(), ids: [...ids] }).catch((error: unknown) => console.error('Open files could not be reported', error));
    },
  };
}
