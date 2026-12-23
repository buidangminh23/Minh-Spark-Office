export type MeshSignal = { from: string; fromUid: string; kind: 'offer' | 'answer'; sdp: string };

const MAX_HELD_SENDERS = 64;

export function parseMeshSignal(data: Record<string, unknown>): MeshSignal | null {
  if (typeof data.from !== 'string' || typeof data.fromUid !== 'string' || typeof data.sdp !== 'string') return null;
  if (data.kind !== 'offer' && data.kind !== 'answer') return null;
  return { from: data.from, fromUid: data.fromUid, kind: data.kind, sdp: data.sdp };
}

export function createSignalInbox(maxAgeMs: number, now: () => number = Date.now) {
  const held = new Map<string, { signal: MeshSignal; at: number }>();
  return {
    push(signal: MeshSignal) {
      held.delete(signal.from);
      held.set(signal.from, { signal, at: now() });
      if (held.size > MAX_HELD_SENDERS) held.delete(held.keys().next().value as string);
    },
    take(uidOf: (peerId: string) => string | undefined): MeshSignal[] {
      const ready: MeshSignal[] = [];
      for (const [from, entry] of [...held]) {
        if (now() - entry.at > maxAgeMs) { held.delete(from); continue; }
        const uid = uidOf(from);
        if (uid === undefined) continue;
        held.delete(from);
        if (uid === entry.signal.fromUid) ready.push(entry.signal);
      }
      return ready;
    },
  };
}

export const lockExpired = (lockedAt: number, serverNow: number | null, staleMs: number) => serverNow !== null && serverNow - lockedAt >= staleMs;

export function createServerClock(now: () => number = Date.now) {
  let offset = 0;
  let lastSeen: number | null = null;
  return {
    observe(serverTime: number) {
      if (serverTime === lastSeen) return;
      lastSeen = serverTime;
      offset = serverTime - now();
    },
    toLocal: (serverTime: number) => serverTime - offset,
    serverNow: () => (lastSeen === null ? null : now() + offset),
  };
}
