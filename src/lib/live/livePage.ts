import type * as Y from 'yjs';
import type { PageSettings } from '../storage';

const PAGE = 'page';
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

export const sharedPage = (map: Y.Map<unknown>) => map.get(PAGE) as PageSettings | undefined;

export function mergePage(base: PageSettings, mine: PageSettings, theirs: PageSettings): PageSettings {
  const [from, own, other] = [base, mine, theirs] as unknown as Record<string, unknown>[];
  const names = new Set([...Object.keys(own), ...Object.keys(other)]);
  return Object.fromEntries([...names].flatMap((name) => {
    const value = same(from[name], own[name]) ? other[name] : own[name];
    return value === undefined ? [] : [[name, value]];
  })) as unknown as PageSettings;
}

export function writePageChanges(map: Y.Map<unknown>, base: PageSettings, page: PageSettings) {
  if (same(base, page)) return false;
  const shared = sharedPage(map);
  const next = shared ? mergePage(base, page, shared) : page;
  if (same(shared, next)) return false;
  map.set(PAGE, next);
  return true;
}
