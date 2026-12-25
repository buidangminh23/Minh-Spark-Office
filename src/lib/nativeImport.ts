import { embedDeviceImage } from './deviceImages';
import { accountScope, callLibrary, DRAFTS, NativeLibraryError, type LibraryScope } from './nativeLibrary';
import { cleanMeta } from './nativeWorkspace';
import { createDraftWorkspaceStorage, createWorkspaceStorage, type FileContent, type FileMeta, type FileVersion, type WorkspaceStorage } from './storage';
import { moveSourceFiles } from './sourceFiles';
import { createSyncStateStore } from './syncEngine';
import type { RemoteRecord, SyncState } from './syncTypes';

const ACCOUNT_DATABASE = 'minh-office-user:';

type Call = typeof callLibrary;
type Pending = { baseRevision: string | null; deleted: boolean; attempt?: string };
type ImportedState = SyncState & { attempts?: Record<string, { revision: string }> };
type Manifest = { fileIds: string[]; deletedIds: string[] };
export type ScopeImport = { scope: LibraryScope; manifest: Manifest };
type Sources = { local: WorkspaceStorage; state: ImportedState };

export function assertPortable(value: unknown): void {
  const stack: unknown[] = [value];
  while (stack.length) {
    const item = stack.pop();
    if (item === null || typeof item === 'string' || typeof item === 'boolean') continue;
    if (typeof item === 'number' && Number.isFinite(item)) continue;
    if (Array.isArray(item)) {
      for (let index = 0; index < item.length; index++) stack.push(item[index]);
      continue;
    }
    const prototype: unknown = typeof item === 'object' ? Object.getPrototypeOf(item) : undefined;
    if (prototype !== Object.prototype && prototype !== null) throw new NativeLibraryError('import/not-portable');
    for (const entry of Object.values(item as object)) if (entry !== undefined) stack.push(entry);
  }
}

const portableContent = async (content: FileContent) => {
  assertPortable(content);
  return embedDeviceImage(content);
};

async function sections(content: FileContent | undefined, versions: readonly FileVersion[]): Promise<[string | null, string]> {
  const history: FileVersion[] = [];
  for (const version of versions) {
    assertPortable({ ...version, content: null });
    history.push({ ...version, content: await portableContent(version.content) });
  }
  return [content === undefined ? null : JSON.stringify(await portableContent(content)), JSON.stringify(history)];
}

export async function importScope(scope: LibraryScope, { local, state }: Sources, call: Call): Promise<ScopeImport> {
  await call('discardImport', { scope });
  const files = new Map((await local.listFiles()).map((file) => [file.id, file]));
  const records = new Map<string, RemoteRecord>(Object.entries(state.incoming ?? {}));
  const pending = new Map<string, Pending>();
  const base = (id: string) => state.bases[id] ?? null;
  const wait = (id: string, baseRevision: string | null | undefined, deleted: boolean) => pending.set(id, {
    baseRevision: baseRevision === undefined ? base(id) : baseRevision,
    deleted,
    attempt: state.attempts?.[id]?.revision,
  });
  for (const [id, entry] of Object.entries(state.pending)) {
    records.set(id, entry.record);
    wait(id, entry.baseRevision, entry.record.deleted || !entry.record.meta);
  }
  for (const [id, entry] of Object.entries(state.lost ?? {})) {
    if (files.has(id)) wait(id, entry.baseRevision, false);
  }

  const manifest: Manifest = { fileIds: [], deletedIds: [] };
  const send = async (id: string, meta: FileMeta | null, content: FileContent | undefined, versions: readonly FileVersion[]) => {
    const fields = { scope, id, meta: meta && cleanMeta(meta), baseRevision: state.bases[id] ?? null, pending: pending.get(id) ?? null };
    await call('importFile', fields, await sections(content, versions));
    (meta ? manifest.fileIds : manifest.deletedIds).push(id);
  };
  const order = [...[...records.keys()].filter((id) => !files.has(id)), ...files.keys()];
  for (const id of order.toReversed()) {
    const record = records.get(id);
    const file = files.get(id);
    if (record?.deleted || (record && !record.meta)) {
      if (pending.has(id)) await send(id, null, undefined, []);
    } else if (record) await send(id, record.meta, record.content, record.versions);
    else if (file) await send(id, file, await local.loadContent(id), await local.listVersions(id));
  }
  return { scope, manifest };
}

const emptyState = (): SyncState => ({ bases: {}, pending: {}, generation: 0 });

async function accountIds(signedIn: string | null): Promise<string[]> {
  const databases = await indexedDB.databases();
  const found = databases.flatMap(({ name }) => (name?.startsWith(ACCOUNT_DATABASE) ? [name.slice(ACCOUNT_DATABASE.length)] : []));
  return [...new Set(signedIn ? [...found, signedIn] : found)].filter(Boolean);
}

export async function importWebLibrary(signedIn: string | null, call: Call = callLibrary) {
  const imports = [await importScope(DRAFTS, { local: createDraftWorkspaceStorage(), state: emptyState() }, call)];
  for (const uid of await accountIds(signedIn)) {
    const sources = { local: createWorkspaceStorage(uid), state: await createSyncStateStore(uid).read() };
    imports.push(await importScope(accountScope(uid), sources, call));
  }
  await moveSourceFiles(call);
  await call('completeImport', { imports });
}
