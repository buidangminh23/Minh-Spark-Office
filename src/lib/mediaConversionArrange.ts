import type { Part, PositionedCell } from './mediaConversionCells';
import type { PageRule } from './mediaConversionTables';

export type TextColumn = { x0: number; x1: number; y1: number };
export type PositionedRow = { cells: PositionedCell[]; y: number; bottom: number; table?: { columns: number[] }; column?: TextColumn };
export type Block = { rows: PositionedRow[]; columns: number[]; box: PageRule };

const TOLERANCE = 3;
const COLUMN_DISTANCE = 14;
const ROW_DISTANCE = 0.4;
const MIN_ALIGNED = 0.6;
const MIN_COMB_BOXES = 6;
const MAX_COMB_BOX = 2.5;

const emptyCell = (x: number, y: number): PositionedCell => ({ text: '', x, right: x, y, runs: [] });
const firstY = (rows: PositionedRow[]) => rows.reduce((least, row) => Math.min(least, row.y), Infinity);
const inside = (inner: PageRule, outer: PageRule) => inner !== outer && inner.x0 >= outer.x0 - TOLERANCE && inner.x1 <= outer.x1 + TOLERANCE && inner.y0 >= outer.y0 - TOLERANCE && inner.y1 <= outer.y1 + TOLERANCE;
const beside = (a: PageRule, b: PageRule) => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > TOLERANCE && (a.x1 <= b.x0 + TOLERANCE || b.x1 <= a.x0 + TOLERANCE);

function neighbourGroups(tables: Block[]): Block[][] {
  const groups: Block[][] = [];
  for (const table of tables) {
    const linked = groups.filter((group) => group.some((other) => beside(table.box, other.box)));
    for (const group of linked) groups.splice(groups.indexOf(group), 1);
    groups.push([...linked.flat(), table]);
  }
  return groups;
}

function textBlock(rows: PositionedRow[]): Block {
  const columns: number[] = [];
  for (const x of rows.flatMap((row) => row.cells.map((cell) => cell.x)).sort((a, b) => a - b)) if (!columns.length || x - columns[columns.length - 1] > COLUMN_DISTANCE) columns.push(x);
  const cells = rows.flatMap((row) => row.cells);
  return {
    columns,
    box: { x0: columns[0], x1: Math.max(...cells.map((cell) => cell.right)), y0: firstY(rows), y1: Math.max(...rows.map((row) => row.bottom)) },
    rows: rows.map((row) => {
      const placed = columns.map((x) => emptyCell(x, row.y));
      for (const cell of row.cells) {
        const index = columns.findLastIndex((x) => x <= cell.x);
        const before = placed[index];
        placed[index] = before.text ? { ...before, text: `${before.text} ${cell.text}`, right: cell.right, runs: [...before.runs, { text: ' ' }, ...cell.runs] } : cell;
      }
      return { ...row, cells: placed };
    }),
  };
}

function withoutComb(block: Block): Block {
  const [row] = block.rows;
  if (block.rows.length > 1 || block.columns.length < MIN_COMB_BOXES || (block.box.x1 - block.box.x0) / block.columns.length > (row.bottom - row.y) * MAX_COMB_BOX || row.cells.some((cell) => [...cell.text].length > 1)) return block;
  const filled = row.cells.map((cell) => cell.text || ' ').join('').trimEnd();
  const cell = { text: filled, x: block.columns[0], right: block.box.x1, y: row.y, runs: [{ text: filled }] };
  return { ...block, columns: [cell.x], rows: [{ ...row, cells: [cell] }] };
}

function sameRow(a: PositionedRow, b: PositionedRow): boolean {
  const height = Math.min(a.bottom - a.y, b.bottom - b.y);
  return Math.abs(a.y - b.y) <= height * ROW_DISTANCE || Math.abs(a.y + a.bottom - b.y - b.bottom) / 2 <= height * ROW_DISTANCE;
}

function joinedBlocks(a: Block, b: Block): Block | null {
  const pairs: [PositionedRow | null, PositionedRow | null][] = [];
  let [left, right, matched] = [0, 0, 0];
  while (left < a.rows.length || right < b.rows.length) {
    const [first, second] = [a.rows[left], b.rows[right]];
    if (first && second && sameRow(first, second)) { pairs.push([first, second]); left += 1; right += 1; matched += 1; }
    else if (!second || (first && first.y <= second.y)) { pairs.push([first, null]); left += 1; }
    else { pairs.push([null, second]); right += 1; }
  }
  if (matched < Math.min(a.rows.length, b.rows.length) * MIN_ALIGNED) return null;
  const swapped = b.box.x0 < a.box.x0;
  const columns = swapped ? [...b.columns, ...a.columns] : [...a.columns, ...b.columns];
  return {
    columns,
    box: { x0: Math.min(a.box.x0, b.box.x0), y0: Math.min(a.box.y0, b.box.y0), x1: Math.max(a.box.x1, b.box.x1), y1: Math.max(a.box.y1, b.box.y1) },
    rows: pairs.map(([first, second]) => {
      const y = Math.min(first?.y ?? Infinity, second?.y ?? Infinity);
      const cells = [first?.cells ?? a.columns.map((x) => emptyCell(x, y)), second?.cells ?? b.columns.map((x) => emptyCell(x, y))];
      return { y, bottom: Math.max(first?.bottom ?? 0, second?.bottom ?? 0), cells: (swapped ? cells.reverse() : cells).flat() };
    }),
  };
}

function groupRows(group: Block[], side: Block[]): { y: number; rows: PositionedRow[] } {
  const blocks = [...side.length || group.length > 1 ? group.map(withoutComb) : group, ...side].sort((a, b) => a.box.x0 - b.box.x0);
  const merged: Block[] = [];
  for (const block of [...blocks].sort((a, b) => b.rows.length - a.rows.length)) {
    const joined = merged.map((other) => joinedBlocks(other, block));
    const index = joined.findIndex((entry) => entry !== null);
    if (index < 0) merged.push(block);
    else merged[index] = joined[index]!;
  }
  merged.sort((a, b) => a.box.x0 - b.box.x0);
  return { y: Math.min(...blocks.map(({ rows }) => firstY(rows))), rows: merged.flatMap((block) => {
    const table = { columns: block.columns };
    return block.columns.length < 2 ? block.rows : block.rows.map((row) => ({ ...row, table }));
  }) };
}

export function arrangedRows(tables: Block[], loose: Part[], looseRows: (lines: Part[]) => PositionedRow[]): PositionedRow[] {
  const outer = tables.filter((table) => !tables.some((other) => inside(table.box, other.box)));
  const taken = new Set<Part>();
  const items = neighbourGroups(outer).map((group) => {
    const slots = new Map<number, Part[]>();
    for (const line of loose) {
      const [x, y] = [line.x + line.width / 2, line.y + line.height / 2];
      if (taken.has(line) || !group.some(({ box }) => y >= box.y0 && y <= box.y1)) continue;
      taken.add(line);
      const slot = group.filter(({ box }) => (box.x0 + box.x1) / 2 < x).length;
      slots.set(slot, [...slots.get(slot) ?? [], line]);
    }
    return groupRows(group, [...slots.values()].map((lines) => textBlock(looseRows(lines))));
  });
  for (const row of looseRows(loose.filter((line) => !taken.has(line)))) items.push({ y: row.y, rows: [row] });
  const rows = items.sort((a, b) => a.y - b.y).flatMap((item) => item.rows);
  for (const table of tables.filter((entry) => !outer.includes(entry)).sort((a, b) => firstY(b.rows) - firstY(a.rows))) {
    const y = firstY(table.rows);
    const next = rows.findIndex((row) => row.y > y);
    rows.splice(next < 0 ? rows.length : next, 0, ...table.rows);
  }
  return rows;
}
