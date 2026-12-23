import { mergeStrings } from './textMerge';

type Grid = string[][];

export function isGrid(value: unknown): value is Grid {
  return Array.isArray(value) && value.every((row) => Array.isArray(row) && row.length === value[0].length && row.every((cell) => typeof cell === 'string'));
}

export const sameShape = (a: Grid, b: Grid) => a.length === b.length && (a[0]?.length ?? 0) === (b[0]?.length ?? 0);
const turned = (grid: Grid) => (grid[0] ?? []).map((_, column) => grid.map((row) => row[column]));

function positions(before: string[][], after: string[][]) {
  const keys = after.map((line) => JSON.stringify(line));
  const from = before.map((line) => JSON.stringify(line));
  const removed = Math.max(0, from.length - keys.length);
  let prefix = 0;
  while (prefix < Math.min(from.length, keys.length) && from[prefix] === keys[prefix]) prefix += 1;
  return from.map((_, index) => {
    if (index < prefix) return index;
    if (index < prefix + removed) return -1;
    return index + keys.length - from.length;
  });
}

function carry(base: Grid, edited: Grid, reshaped: Grid, own: 'edited' | 'reshaped') {
  const rowsMoved = base.length !== reshaped.length;
  const columnsMoved = (base[0]?.length ?? 0) !== (reshaped[0]?.length ?? 0);
  if (rowsMoved && columnsMoved) return null;
  const rows = rowsMoved ? positions(base, reshaped) : base.map((_, index) => index);
  const columns = columnsMoved ? positions(turned(base), turned(reshaped)) : (base[0] ?? []).map((_, index) => index);
  const result = reshaped.map((row) => [...row]);
  base.forEach((row, r) => row.forEach((cell, c) => {
    const [toRow, toColumn] = [rows[r], columns[c]];
    if (edited[r][c] === cell || toRow < 0 || toColumn < 0) return;
    const moved = reshaped[toRow][toColumn];
    result[toRow][toColumn] = own === 'edited' ? mergeStrings(cell, edited[r][c], moved) : mergeStrings(cell, moved, edited[r][c]);
  }));
  return result;
}

export function mergeGrids(base: Grid, mine: Grid, theirs: Grid): Grid | null {
  if (sameShape(base, mine) && sameShape(base, theirs)) return mine.map((row, r) => row.map((cell, c) => mergeStrings(base[r][c], cell, theirs[r][c])));
  if (sameShape(base, mine)) return carry(base, mine, theirs, 'edited');
  if (sameShape(base, theirs)) return carry(base, theirs, mine, 'reshaped');
  return null;
}
