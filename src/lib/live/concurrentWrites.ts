import { getItem, type Item, type Map as YMap, type Transaction, type YMapEvent } from 'yjs';
import { mergeText, type MergeText } from './localChanges';

export const MERGE_ORIGIN = 'live-merge';
const WRITES_KEPT = 64;

type Write = { client: number; clock: number; base: string | undefined; value: string };

export function keepConcurrentWrites(map: YMap<unknown>, merge: MergeText = mergeText) {
  const doc = map.doc;
  if (!doc) return () => undefined;
  const ownWrites = new Map<string, Write[]>();

  const lastKnown = (item: Item, writes: Write[]) => {
    const knownIn = (client: number, first: number, last: number) => writes.findLastIndex((write) => write.client === client && write.clock >= first && write.clock <= last);
    let origin = item.origin;
    while (origin) {
      const struct = getItem(doc.store, origin) as Item;
      const known = knownIn(origin.client, struct.id.clock, origin.clock);
      if (known >= 0) return known;
      origin = struct.origin ?? null;
    }
    return -1;
  };

  const applyAgain = (key: string, writes: Write[], shared: string) => {
    let value = shared;
    for (let index = 0; index < writes.length; index += 1) {
      const { base } = writes[index];
      while (index + 1 < writes.length && writes[index + 1].base === writes[index].value) index += 1;
      if (base !== undefined) value = merge(key, base, writes[index].value, value);
    }
    return value;
  };

  const observe = (event: YMapEvent<unknown>, transaction: Transaction) => {
    const merged: Array<[string, string]> = [];
    for (const key of event.keysChanged) {
      const item = map._map.get(key);
      const writes = ownWrites.get(key) ?? [];
      if (!item) continue;
      if (item.deleted) { if (!doc.store.pendingStructs) ownWrites.delete(key); continue; }
      const value = map.get(key);
      if (typeof value !== 'string') continue;
      const latest = writes.at(-1);
      if (latest?.client === item.id.client && latest.clock === item.id.clock) continue;
      if (transaction.local) {
        const base = event.changes.keys.get(key)?.oldValue as unknown;
        ownWrites.set(key, [...writes, { client: item.id.client, clock: item.id.clock, base: typeof base === 'string' ? base : undefined, value }].slice(-WRITES_KEPT));
        continue;
      }
      if (!latest) continue;
      const known = lastKnown(item, writes);
      if (known === writes.length - 1) continue;
      const next = applyAgain(key, writes.slice(known + 1), value);
      ownWrites.set(key, writes.slice(0, known + 1));
      if (next !== value) merged.push([key, next]);
    }
    if (merged.length) doc.transact(() => { for (const [key, value] of merged) map.set(key, value); }, MERGE_ORIGIN);
  };

  map.observe(observe);
  return () => map.unobserve(observe);
}
