import type * as Y from 'yjs';
import { parseJson, readFlat, type FlatState } from './flatSync';
import { mergeTextRanges } from './rangeMerge';
import { isGrid, mergeGrids, sameShape } from './tableMerge';
import { mergeStrings } from './textMerge';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };
export type MergeText = (key: string, base: string | undefined, local: string, remote: string) => string;

const TEXT_FIELDS = new Set(['text', 'notes', 'title', 'desc', 'codeContent', 'chartTitle', 'question']);
const TABLE_LAYOUT_FIELDS = ['tableRows', 'tableCols', 'tableCellStyles', 'tableRowHeights', 'tableColumnWidths', 'tableMerges'];
const LISTS_BY_PLACE = new Set(['tableCellStyles', 'smartArtItems']);

const ORDER_FIELDS = new Set(['', 'elementOrder', 'commentOrder', 'replyOrder']);

const isObject = (value: Json | undefined): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);
const same = (a: Json | undefined, b: Json | undefined) => a === b || JSON.stringify(a) === JSON.stringify(b);

function isOrder(value: Json | undefined): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === 'string') && new Set(value).size === value.length;
}

function mergeOrder(base: string[], local: string[], remote: string[]) {
  const [mine, theirs] = [new Set(local), new Set(remote)];
  const kept = base.filter((id) => mine.has(id) && theirs.has(id));
  const known = new Set(kept);
  const moved = !same(local.filter((id) => known.has(id)), kept);
  const [frame, other] = moved ? [local, remote] : [remote, local];
  const removed = new Set(base.filter((id) => !known.has(id)));
  const merged = frame.filter((id) => !removed.has(id));
  const placed = new Set(merged);
  other.forEach((id, index) => {
    if (placed.has(id) || removed.has(id)) return;
    const before = other.slice(0, index).findLast((earlier) => placed.has(earlier));
    merged.splice(before === undefined ? 0 : merged.indexOf(before) + 1, 0, id);
    placed.add(id);
  });
  return merged;
}

function itemKey(value: Json | undefined) {
  if (!isObject(value)) return null;
  if (typeof value.id === 'string') return `id:${value.id}`;
  return typeof value.name === 'string' ? `name:${value.name}` : null;
}

function keyedItems(value: Json | undefined) {
  if (value === undefined) return new Map<string, Json>();
  if (!Array.isArray(value)) return null;
  const items = new Map<string, Json>();
  for (const item of value) {
    const key = itemKey(item);
    if (key === null || items.has(key)) return null;
    items.set(key, item);
  }
  return items;
}

function mergeEntries(base: Map<string, Json>, local: Map<string, Json>, remote: Map<string, Json>) {
  const merged = new Map<string, Json>();
  for (const key of new Set([...local.keys(), ...remote.keys()])) {
    const value = mergeJson(base.get(key), local.get(key), remote.get(key), key);
    if (value !== undefined) merged.set(key, value);
  }
  return merged;
}

function keepTableLayout(merged: JsonObject, local: JsonObject, remote: JsonObject) {
  const [data, mine, theirs] = [merged.tableData, local.tableData, remote.tableData];
  if (!isGrid(data) || !isGrid(mine) || !isGrid(theirs) || sameShape(mine, theirs)) return merged;
  const owner = sameShape(data, mine) ? local : remote;
  const rest = Object.entries(merged).filter(([key]) => !TABLE_LAYOUT_FIELDS.includes(key));
  return Object.fromEntries([...rest, ...TABLE_LAYOUT_FIELDS.flatMap((key) => (owner[key] === undefined ? [] : [[key, owner[key]] as [string, Json]]))]);
}

function mergeByPlace(base: Json[], local: Json[], remote: Json[], field: string) {
  if (base.length !== local.length || base.length !== remote.length) return null;
  return local.map((item, index) => mergeJson(base[index], item, remote[index], field) ?? item);
}

export function mergeJson(base: Json | undefined, local: Json | undefined, remote: Json | undefined, field = ''): Json | undefined {
  if (same(local, base)) return remote;
  if (same(remote, base) || same(local, remote)) return local;
  if (isObject(local) && isObject(remote)) {
    const origin = isObject(base) ? base : {};
    const merged = Object.fromEntries(mergeEntries(new Map(Object.entries(origin)), new Map(Object.entries(local)), new Map(Object.entries(remote))));
    return keepTableLayout(mergeTextRanges(origin, local, remote, merged), local, remote);
  }
  if (typeof base === 'string' && typeof local === 'string' && typeof remote === 'string' && TEXT_FIELDS.has(field)) return mergeStrings(base, local, remote);
  if (field === 'tableData' && isGrid(base) && isGrid(local) && isGrid(remote)) return mergeGrids(base, local, remote) ?? local;
  if (LISTS_BY_PLACE.has(field) && Array.isArray(base) && Array.isArray(local) && Array.isArray(remote)) return mergeByPlace(base, local, remote, field) ?? local;
  if (ORDER_FIELDS.has(field) && isOrder(base) && isOrder(local) && isOrder(remote)) return mergeOrder(base, local, remote);
  if (Array.isArray(local) && Array.isArray(remote)) {
    const [from, mine, theirs] = [keyedItems(base), keyedItems(local), keyedItems(remote)];
    if (from && mine && theirs) return [...mergeEntries(from, mine, theirs).values()];
  }
  return local;
}

export const mergeText: MergeText = (_key, base, local, remote) => {
  const merged = mergeJson(parseJson<Json>(base), parseJson<Json>(local), parseJson<Json>(remote));
  return merged === undefined ? local : JSON.stringify(merged);
};

export function localChanges(base: FlatState, local: FlatState, shared: FlatState, options: { merge?: MergeText; keep?: (key: string) => boolean } = {}) {
  const merge = options.merge ?? mergeText;
  const set: Array<[string, string]> = [];
  const removed: string[] = [];
  local.forEach((value, key) => {
    const before = base.get(key);
    if (before === value) return;
    const now = shared.get(key);
    const next = now === undefined || now === before || now === value ? value : merge(key, before, value, now);
    if (next !== now) set.push([key, next]);
  });
  base.forEach((_, key) => { if (!local.has(key) && shared.has(key) && !options.keep?.(key)) removed.push(key); });
  return { set, removed };
}

export function writeLocalChanges(map: Y.Map<unknown>, base: FlatState, local: FlatState, origin: unknown, options: { merge?: MergeText; keep?: (key: string) => boolean; require?: (value: string) => string | null } = {}) {
  const shared = readFlat(map);
  const { set, removed } = localChanges(base, local, shared, options);
  const written = new Set(set.map(([key]) => key));
  if (options.require) {
    for (const [, value] of [...set]) {
      const key = options.require(value);
      const needed = key ? local.get(key) : undefined;
      if (!key || needed === undefined || shared.has(key) || written.has(key)) continue;
      written.add(key);
      set.push([key, needed]);
    }
  }
  if (!set.length && !removed.length) return 0;
  const apply = () => {
    for (const key of removed) map.delete(key);
    for (const [key, value] of set) map.set(key, value);
  };
  if (map.doc) map.doc.transact(apply, origin);
  else apply();
  return set.length + removed.length;
}
