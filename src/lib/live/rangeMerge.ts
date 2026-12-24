import { updateTextMarks } from '../slideTextMarks';
import { textEdits } from './textMerge';

type TextRange = { start: number; text: string };
type Fields = { [key: string]: unknown };

const isRange = (value: unknown): value is TextRange =>
  typeof value === 'object' && value !== null && Number.isInteger((value as TextRange).start) && typeof (value as TextRange).text === 'string';
const isRangeList = (value: unknown): value is TextRange[] => Array.isArray(value) && value.every(isRange);
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const signature = (range: TextRange) => JSON.stringify(Object.entries(range).sort(([a], [b]) => (a < b ? -1 : 1)));
const overlaps = (a: TextRange, b: TextRange) => a.start < b.start + b.text.length && b.start < a.start + a.text.length;

function moveRanges(before: string, after: string, ranges: TextRange[]) {
  let text = before;
  let moved = ranges;
  for (const { from, to, text: added } of textEdits(before, after).reverse()) {
    const next = text.slice(0, from) + added + text.slice(to);
    moved = updateTextMarks(text, next, moved);
    text = next;
  }
  return moved;
}

function readSide(base: TextRange[], before: string, side: Fields, field: string) {
  const text = side.text as string;
  const listed = (side[field] ?? []) as TextRange[];
  const known = base.map((range) => moveRanges(before, text, [range]).at(0));
  const ranges = same(listed, base) ? known.filter((range) => range !== undefined) : listed;
  const present = new Set(ranges.map(signature));
  const inherited = new Set(known.flatMap((range) => (range ? [signature(range)] : [])));
  return {
    text,
    kept: known.map((range) => (range && present.has(signature(range)) ? range : undefined)),
    added: ranges.filter((range) => !inherited.has(signature(range))),
  };
}

export function mergeTextRanges<T extends Fields>(base: Fields, local: Fields, remote: Fields, merged: T): T {
  const text = merged.text;
  if (typeof text !== 'string' || typeof local.text !== 'string' || typeof remote.text !== 'string') return merged;
  const before = typeof base.text === 'string' ? base.text : local.text;
  const fields = [...new Set([local, remote].flatMap((side) => Object.keys(side)))].filter((field) => {
    const lists = [base[field], local[field], remote[field]].filter((value) => value !== undefined);
    return lists.every(isRangeList) && lists.some((list) => list.length);
  });
  const next: Fields = { ...merged };
  for (const field of fields) {
    const from = (base[field] ?? []) as TextRange[];
    const [mine, theirs] = [local, remote].map((side) => readSide(from, before, side, field));
    const settle = (side: { text: string }, range: TextRange) => moveRanges(side.text, text, [range]);
    const shared = mine.kept.flatMap((range, index) => {
      const other = theirs.kept[index];
      if (!range || !other) return [];
      const moved = settle(mine, range);
      return moved.length ? moved : settle(theirs, other);
    });
    const own = mine.added.flatMap((range) => settle(mine, range));
    const others = theirs.added.flatMap((range) => settle(theirs, range)).filter((range) => !own.some((item) => overlaps(item, range)));
    const ranges = [...shared, ...own, ...others].sort((a, b) => a.start - b.start);
    if (ranges.length || Array.isArray(merged[field])) next[field] = ranges;
    else delete next[field];
  }
  return next as T;
}
