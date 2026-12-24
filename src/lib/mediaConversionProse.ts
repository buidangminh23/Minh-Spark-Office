import { cellFrom, visualRows, type Part, type VisualRow } from './mediaConversionCells';
import type { TextColumn } from './mediaConversionArrange';
import type { PageRule } from './mediaConversionTables';

export type ProseRegion = { column?: TextColumn; contains: (box: PageRule) => boolean };
type Side = 'left' | 'right';

const MIN_LINES = 6;
const MIN_SHARED_STARTS = 4;
const MIN_PAGE_SHARE = 0.5;
const START_JITTER = 3;
const FULL_LINE = 0.7;
const MIN_FULL_LINES = 0.5;
const MIN_WORDS = 3;
const MIN_LOWERCASE_STARTS = 0.25;
const MIN_RESUMED_ROWS = 2;
const MAX_HEADING_ROWS = 3;

const rightOf = (part: Part) => part.x + part.width;

function crosses(row: VisualRow, x: number): boolean {
  if (row.parts.some((part) => part.x < x && rightOf(part) > x)) return true;
  const before = row.parts.filter((part) => rightOf(part) <= x);
  const after = row.parts.filter((part) => part.x >= x);
  return before.length > 0 && after.length > 0 && Math.min(...after.map((part) => part.x)) - Math.max(...before.map(rightOf)) < row.height * 0.9;
}

function isProse(lines: Part[]): boolean {
  const rows = visualRows(lines).map(({ parts, height }) => ({ parts, height, ...cellFrom(parts) }));
  if (rows.length < MIN_LINES) return false;
  const left = Math.min(...rows.map((row) => row.x));
  const width = Math.max(...rows.map((row) => row.right)) - left;
  const share = (test: (row: typeof rows[number]) => boolean) => rows.filter(test).length / rows.length;
  const words = rows.reduce((sum, row) => sum + (row.text.match(/\p{L}[\p{L}\p{M}\p{N}]*/gu)?.length ?? 0), 0);
  const gapped = share((row) => row.parts.some((part, index) => index > 0 && part.x - rightOf(row.parts[index - 1]) > row.height * 1.5));
  return words >= rows.length * MIN_WORDS && gapped <= 0.2 && share((row) => row.right - row.x >= width * FULL_LINE) >= MIN_FULL_LINES && share((row) => /^\p{Ll}/u.test(row.text.trim())) >= MIN_LOWERCASE_STARTS;
}

function alignedLikeTable(rows: VisualRow[], x: number): boolean {
  const side = (row: VisualRow, name: Side) => row.parts.filter((part) => name === 'left' ? rightOf(part) <= x : part.x >= x);
  let resumed = 0;
  let started = 0;
  let waiting = false;
  for (const row of rows) {
    const parts = [side(row, 'left'), side(row, 'right')];
    if (!parts[0].length || !parts[1].length) { waiting = true; continue; }
    if (waiting) {
      resumed += 1;
      if (parts.every((entries) => !/^\p{Ll}/u.test(entries[0].text.trim()))) started += 1;
    }
    waiting = false;
  }
  return resumed >= MIN_RESUMED_ROWS && started >= resumed * 0.8;
}

function sharedTop(rows: VisualRow[], x: number): number {
  const first = (test: (part: Part) => boolean) => rows.find((row) => row.parts.some(test))!;
  const [left, right] = [first((part) => part.x < x), first((part) => part.x >= x)];
  const later = Math.max(left.y, right.y) - Math.max(left.height, right.height);
  const above = rows.filter((row) => row.y < later);
  return right.y < left.y && above.length > MAX_HEADING_ROWS ? right.y : Math.max(rows[0].y, later);
}

function gutterRuns(rows: VisualRow[], obstacles: PageRule[], x: number): VisualRow[][] {
  const runs: VisualRow[][] = [[]];
  let previous = -Infinity;
  for (const row of rows) {
    if (obstacles.some((box) => box.x0 < x && box.x1 > x && box.y1 > previous && box.y0 < row.y)) runs.push([]);
    if (crosses(row, x)) runs.push([]);
    else runs.at(-1)!.push(row);
    previous = row.y;
  }
  return runs;
}

type Split = { x: number; y0: number; y1: number };

function columnSplit(lines: Part[], obstacles: PageRule[]): Split | null {
  if (lines.length < MIN_LINES * 2) return null;
  const rows = visualRows(lines);
  const starts: number[][] = [];
  for (const x of rows.flatMap((row) => row.parts.filter((part, index) => !index || part.x - rightOf(row.parts[index - 1]) >= row.height * 0.9).map((part) => part.x)).sort((a, b) => a - b)) {
    if (starts.length && x - starts[starts.length - 1][0] <= START_JITTER) starts[starts.length - 1].push(x);
    else starts.push([x]);
  }
  for (const [start] of starts.filter((group) => group.length >= MIN_SHARED_STARTS)) {
    const x = start - rows[0].height * 0.4;
    for (const run of gutterRuns(rows, obstacles, x)) {
      if (run.length < Math.max(MIN_LINES, rows.length * MIN_PAGE_SHARE)) continue;
      const parts = run.flatMap((row) => row.parts);
      const right = parts.filter((part) => part.x >= x);
      if (!isProse(parts.filter((part) => part.x < x)) || !(isProse(right) || columnSplit(right, obstacles)) || alignedLikeTable(run, x)) continue;
      return { x, y0: sharedTop(run, x), y1: Math.max(...parts.map((part) => part.y + part.height)) };
    }
  }
  return null;
}

export function proseRegions(lines: Part[], tables: PageRule[]): ProseRegion[] | null {
  const split = columnSplit(lines, tables);
  if (!split) return null;
  const { x, y0, y1 } = split;
  const centre = (box: PageRule) => ({ x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 });
  const boxOf = (part: Part): PageRule => ({ x0: part.x, y0: part.y, x1: rightOf(part), y1: part.y + part.height });
  const within = (from: number, to: number): ProseRegion[] => {
    const contains = (box: PageRule) => { const at = centre(box); return at.y >= y0 && at.y <= y1 && at.x >= from && at.x < to; };
    const column = { x0: from, x1: to, y1 };
    const nested = proseRegions(lines.filter((line) => contains(boxOf(line))), tables.filter(contains));
    return nested ? nested.map((region) => ({ column: region.column ?? column, contains: (box) => contains(box) && region.contains(box) })) : [{ column, contains }];
  };
  return [{ contains: (box) => centre(box).y < y0 }, ...within(-Infinity, x), ...within(x, Infinity), { contains: (box) => centre(box).y > y1 }];
}
