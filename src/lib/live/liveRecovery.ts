export type LiveRecovery = {
  read: () => Promise<Uint8Array | null>;
  write: (update: Uint8Array) => Promise<void>;
  clear: () => Promise<void>;
};

const OLDEST_REPLACED = 50;

export const liveRecoveryKey = (teamId: string, itemId: string, epoch = 0) => `live-unsaved:${teamId}:${itemId}${epoch ? `:${epoch}` : ''}`;

export function createLiveRecovery(teamId: string, itemId: string, epoch = 0): LiveRecovery {
  const key = liveRecoveryKey(teamId, itemId, epoch);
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

export async function rescueStrandedCopies(teamId: string, itemId: string, keep: (update: Uint8Array) => Promise<void>) {
  const { del, get, keys } = await import('idb-keyval');
  const first = liveRecoveryKey(teamId, itemId);
  let rescued = 0;
  for (const key of await keys()) {
    if (typeof key !== 'string' || (key !== first && !key.startsWith(`${first}:`))) continue;
    const update = await get(key);
    if (!(update instanceof Uint8Array)) continue;
    await keep(update);
    await del(key);
    rescued++;
  }
  return rescued;
}

export async function rescueReplacedCopies(teamId: string, itemId: string, epoch: number, keep: (update: Uint8Array) => Promise<void>) {
  const { del, get } = await import('idb-keyval');
  let rescued = 0;
  for (let old = epoch - 1; old >= Math.max(0, epoch - OLDEST_REPLACED); old--) {
    const key = liveRecoveryKey(teamId, itemId, old);
    const update = await get(key);
    if (!(update instanceof Uint8Array)) continue;
    await keep(update);
    await del(key);
    rescued++;
  }
  return rescued;
}
