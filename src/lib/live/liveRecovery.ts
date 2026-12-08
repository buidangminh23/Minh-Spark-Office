export type LiveRecovery = {
  read: () => Promise<Uint8Array | null>;
  write: (update: Uint8Array) => Promise<void>;
  clear: () => Promise<void>;
};

export const liveRecoveryKey = (teamId: string, itemId: string) => `live-unsaved:${teamId}:${itemId}`;

export function createLiveRecovery(teamId: string, itemId: string): LiveRecovery {
  const key = liveRecoveryKey(teamId, itemId);
  const store = () => import('idb-keyval');
  return {
    read: async () => {
      try {
        const value = await (await store()).get(key);
        return value instanceof Uint8Array ? value : null;
      } catch {
        return null;
      }
    },
    write: async (update) => {
      try {
        await (await store()).set(key, update);
      } catch (error) {
        console.warn('live: recovery copy could not be kept', error);
      }
    },
    clear: async () => {
      try {
        await (await store()).del(key);
      } catch {
        return;
      }
    },
  };
}
