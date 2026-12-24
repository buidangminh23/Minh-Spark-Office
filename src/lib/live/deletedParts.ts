import type * as Y from 'yjs';
import { MERGE_ORIGIN } from './concurrentWrites';
import { parseJson, type FlatState } from './flatSync';
import { parseCellKey } from './sheetSync';

export type Parts = {
  head: string;
  owner: (key: string) => string | null;
  listed?: (head: string) => string[] | undefined;
};

type Buried = { order: string[]; entries: FlatState };
type Losses = { gone: string[]; lost: Map<string, number> };

const ORDER = 'order';
const LOSS_KEPT_MS = 10_000;
export const PART_RETRY_MS = 1_500;

const orderOf = (value: unknown) => {
  const order = parseJson<string[]>(typeof value === 'string' ? value : undefined);
  return Array.isArray(order) ? order : [];
};

export const SLIDE_PARTS: Parts = {
  head: 's:',
  owner: (key) => {
    if (key.startsWith('s:')) return key.slice(2);
    if (!/^[ecr]:/.test(key)) return null;
    const end = key.indexOf(':', 2);
    return end < 0 ? null : key.slice(2, end);
  },
  listed: (head) => parseJson<{ elementOrder?: string[] }>(head)?.elementOrder,
};

export const SHEET_PARTS: Parts = {
  head: 'sh:',
  owner: (key) => (key.startsWith('sh:') ? key.slice(3) : parseCellKey(key)?.sheetId ?? null),
};

export function goneParts(parts: Parts, event: Y.YMapEvent<unknown>): Losses {
  const { keys } = event.changes;
  const now = new Set(orderOf(event.target.get(ORDER)));
  const gone = new Set(orderOf(keys.get(ORDER)?.oldValue).filter((id) => !now.has(id)));
  const lost = new Map<string, number>();
  keys.forEach((change, key) => {
    if (change.action !== 'delete') return;
    const id = parts.owner(key);
    if (id === null) return;
    if (key.startsWith(parts.head)) gone.add(id);
    else lost.set(id, (lost.get(id) ?? 0) + 1);
  });
  for (const id of gone) lost.delete(id);
  return { gone: [...gone], lost };
}

function putBack(order: string[], id: string, before: string[]) {
  const next = [...order];
  const earlier = before.slice(0, Math.max(0, before.indexOf(id))).findLast((known) => next.includes(known));
  next.splice(earlier === undefined ? 0 : next.indexOf(earlier) + 1, 0, id);
  return next;
}

export function createPartKeeper(parts: Parts) {
  const buried = new Map<string, Buried>();
  const thinned = new Map<string, { at: number; entries: FlatState }>();
  let seen: { transaction: Y.Transaction; known: FlatState } | null = null;

  const headOf = (id: string) => `${parts.head}${id}`;

  const partsOf = (known: FlatState, ids: Set<string>) => {
    const found = new Map<string, FlatState>([...ids].map((id) => [id, new Map()]));
    known.forEach((value, key) => {
      const id = parts.owner(key);
      if (id !== null) found.get(id)?.set(key, value);
    });
    return found;
  };

  const keepThinned = (known: FlatState, lost: Map<string, number>) => {
    for (const [id, { at }] of thinned) if (Date.now() - at > LOSS_KEPT_MS) thinned.delete(id);
    const ids = new Set([...lost].filter(([id, count]) => !thinned.has(id) && known.has(headOf(id)) && (parts.listed || count > 1)).map(([id]) => id));
    if (!ids.size) return;
    partsOf(known, ids).forEach((entries, id) => {
      if (parts.listed || lost.get(id)! * 2 >= entries.size - 1) thinned.set(id, { at: Date.now(), entries });
    });
  };

  const bury = (known: FlatState, { gone, lost }: Losses, transaction?: Y.Transaction) => {
    if (transaction && transaction !== seen?.transaction && transaction.origin !== MERGE_ORIGIN) seen = { transaction, known };
    const source = transaction && seen ? seen.known : known;
    keepThinned(source, lost);
    const wanted = new Set(gone.filter((id) => source.has(headOf(id))));
    if (!wanted.size) return;
    const order = orderOf(source.get(ORDER));
    partsOf(source, wanted).forEach((entries, id) => {
      buried.set(id, { order, entries: new Map([...(thinned.get(id)?.entries ?? []), ...entries]) });
      thinned.delete(id);
    });
  };

  const track = (base: FlatState, local: FlatState) => {
    const removed: string[] = [];
    for (const key of base.keys()) if (key.startsWith(parts.head) && !local.has(key)) removed.push(key.slice(parts.head.length));
    for (const id of buried.keys()) if (local.has(headOf(id)) && !base.has(headOf(id))) buried.delete(id);
    for (const id of removed) thinned.delete(id);
    bury(base, { gone: removed, lost: new Map() });
  };

  const restore = (shared: FlatState, ids?: string[]): FlatState | null => {
    const chosen = [...buried.keys()].filter((id) => !ids || ids.includes(id));
    if (!chosen.length) return null;
    const left = new Set<string>();
    for (const key of shared.keys()) { const id = parts.owner(key); if (id !== null) left.add(id); }
    let order = orderOf(shared.get(ORDER));
    const next: FlatState = new Map(shared);
    let added = false;
    for (const id of chosen) {
      if (!left.has(id)) continue;
      const { entries, order: before } = buried.get(id)!;
      const head = shared.get(headOf(id));
      buried.delete(id);
      if (head !== undefined && order.includes(id)) continue;
      const listed = parts.listed?.(head ?? entries.get(headOf(id))!);
      const boxes = listed && new Set(listed.map((element) => `e:${id}:${element}`));
      entries.forEach((value, key) => {
        if (next.has(key) || (boxes && key.startsWith('e:') && !boxes.has(key))) return;
        next.set(key, value);
      });
      if (!order.includes(id)) order = putBack(order, id, before);
      added = true;
    }
    if (!added) return null;
    next.set(ORDER, JSON.stringify(order));
    return next;
  };

  const waiting = (shared: FlatState) => {
    if (!buried.size) return false;
    for (const key of shared.keys()) { const id = parts.owner(key); if (id !== null && buried.has(id)) return true; }
    return false;
  };

  return { bury, track, restore, waiting };
}

export type PartKeeper = ReturnType<typeof createPartKeeper>;
