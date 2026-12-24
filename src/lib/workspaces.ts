import { libraryReady, DRAFTS } from './nativeLibrary';
import { createNativeStorage, createNativeWorkspace } from './nativeWorkspace';
import { tabFrameId } from './documentTabs';
import { createDraftWorkspaceStorage, createWorkspaceStorage, type WorkspaceStorage } from './storage';
import { createSyncedWorkspace, createSyncStateStore } from './syncEngine';
import type { RemoteWorkspace, SyncedWorkspace } from './syncTypes';

const workspaces = new Map<string, SyncedWorkspace>();

export function accountWorkspace(uid: string) {
  const existing = workspaces.get(uid);
  if (existing) return existing;
  if (libraryReady()) {
    const native = createNativeWorkspace(uid, { ownsOpenFiles: !tabFrameId() });
    workspaces.set(uid, native);
    return native;
  }
  const connect = async () => (await import('./cloudWorkspace')).createCloudWorkspace(uid);
  const remote: RemoteWorkspace = {
    list: async () => (await connect()).list(),
    read: async (id) => (await connect()).read(id),
    write: async (record, revision, planned) => (await connect()).write(record, revision, planned),
    subscribe(onChange, onError) {
      let active = true;
      let stop: (() => void) | undefined;
      void connect().then((cloud) => { if (active) stop = cloud.subscribe(onChange, onError); }).catch((error) => { if (active) onError(error); });
      return () => { active = false; stop?.(); };
    },
  };
  const workspace = createSyncedWorkspace(uid, createWorkspaceStorage(uid), remote, createSyncStateStore(uid));
  workspaces.set(uid, workspace);
  return workspace;
}

export function draftWorkspace(): WorkspaceStorage {
  return libraryReady() ? createNativeStorage(DRAFTS) : createDraftWorkspaceStorage();
}

export function syncedWorkspace(value: unknown): SyncedWorkspace | null {
  return value && typeof value === 'object' && 'getStatus' in value ? value as SyncedWorkspace : null;
}
