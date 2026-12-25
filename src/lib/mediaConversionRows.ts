import type { MediaPage, MediaTextLine } from './mediaConversion';
import { cellFrom, visualRows, type CellRun, type Part, type PositionedCell, type VisualRow } from './mediaConversionCells';
import { arrangedRows, type Block, type PositionedRow } from './mediaConversionArrange';
import { seatHeaders } from './mediaConversionHeaders';
import { proseRegions } from './mediaConversionProse';
import { bandRecords, groupBy, wrappedCell, type Placed } from './mediaConversionRecords';
import { uprightFrame } from './mediaConversionScanRules';
import { ruledTables, withoutTextDecorations, type PageRule, type RuledTable } from './mediaConversionTables';

export type { CellRun, PositionedCell, PositionedRow };

const LIST_MARKER = /^(?:[-–•+*]|\(?(?:\d{1,3}|\p{L}|[ivx]+)[.)]|(?:\d+\.)+\d*)$/iu;
const GROUPED_AMOUNT = /^[-+(]?\d{1,3}(?:[.,]\d{3})+(?:[.,]\d+)?\)?$/;
const AMOUNT = /^[-+(]?\d[\d.,]*\)?%?$/;
const SAME_START = 1.5;
const MIN_AMOUNT_GAP = 0.6;
const MIN_GUTTER = 0.8;
const MIN_GUTTER_ROWS = 3;
const MIN_RULED_BANDS = 3;

function uprightLines(page: MediaPage): MediaTextLine[] {
  const angle = page.ocrAngle ?? 0;
  if (!angle || !page.ocrLines?.length) return page.lines;
  const { uprightLine } = uprightFrame(page.width, page.height, angle);
  const scanned = new Set(page.ocrLines);
  return page.lines.map((line) => scanned.has(line) ? uprightLine(line) : line);
}

type Gap = { from: number; to: number; height: number };

function rowGaps(row: VisualRow): (Gap | null)[] {
  let right = -Infinity;
  return row.parts.map((part, index) => {
    const gap = index && !(index === 1 && LIST_MARKER.test(row.parts[0].text.trim())) ? { from: right, to: part.x, height: part.height } : null;
    right = Math.max(right, part.x + part.width);
    return gap;
  });
}

function isGutter(gap: Gap, index: number, rows: VisualRow[], gaps: (Gap | null)[][]): boolean {
  const needed = gap.height * MIN_GUTTER;
  let { from, to } = gap;
  if (to - from < needed) return false;
  let count = 1;
  for (const step of [-1, 1]) {
    for (let next = index + step; next >= 0 && next < rows.length && Math.abs(rows[next].y - rows[next - step].y) <= gap.height * 3; next += step) {
      const shared = gaps[next].find((other) => other && Math.min(to, other.to) - Math.max(from, other.from) >= needed);
      if (!shared) {
        if (rows[next].parts.some((part) => part.x < to && part.x + part.width > from)) break;
        continue;
      }
      from = Math.max(from, shared.from);
      to = Math.min(to, shared.to);
      count += 1;
    }
  }
  return count >= MIN_GUTTER_ROWS;
}

function endsAmount(before: Part, after: Part, gaps: (Gap | null)[][]): boolean {
  const needed = after.height * MIN_AMOUNT_GAP;
  if (!AMOUNT.test(before.text.trim()) || after.x - before.x - before.width < needed) return false;
  if (GROUPED_AMOUNT.test(after.text.trim())) return true;
  return /^\p{L}/u.test(after.text.trim()) && gaps.some((row) => row.some((gap) => gap && Math.abs(gap.to - after.x) <= SAME_START && gap.to - gap.from >= needed * 2));
}

function looseRows(lines: Part[]): PositionedRow[] {
  const rows = visualRows(lines);
  const gaps = rows.map(rowGaps);
  return rows.map((row, rowIndex) => {
    const cells: Part[][] = [];
    let right = -Infinity;
    for (const [index, part] of row.parts.entries()) {
      const gap = gaps[rowIndex][index];
      const joined = cells.length && !part.startsCell && part.x - right <= Math.max(12, part.height * 1.5) && !(gap && (isGutter(gap, rowIndex, rows, gaps) || endsAmount(cells.at(-1)!.at(-1)!, part, gaps)));
      right = Math.max(right, part.x + part.width);
      if (joined) cells.at(-1)!.push(part);
      else cells.push([part]);
    }
    return { y: row.y, bottom: Math.max(...row.parts.map((part) => part.y + part.height)), cells: cells.map(cellFrom) };
  });
}

function tableRows(table: RuledTable, lines: Part[]): PositionedRow[] | null {
  const placed = lines.map((part): Placed => ({ part, ...table.locate(part) }));
  if (new Set(placed.map(({ column }) => column)).size < 2) return null;
  const bands = groupBy(placed, ({ row }) => row);
  if (bands.size === 1 && proseRegions(lines, [])) return null;
  return [...bands.keys()].sort((a, b) => a - b).flatMap((key): PositionedRow[] => {
    const band = bands.get(key)!;
    if (bands.size < MIN_RULED_BANDS && new Set(band.map(({ column }) => column)).size === 1 && visualRows(band.map(({ part }) => part)).length > 1) return looseRows(band.map(({ part }) => part));
    return bandRecords(band, bands.size >= MIN_RULED_BANDS).map((record) => {
      const y = Math.min(...record.map(({ part }) => part.y));
      const bottom = Math.max(...record.map(({ part }) => part.y + part.height));
      const columns = groupBy(record, ({ column }) => column);
      return { y, bottom, table, cells: table.columns.map((x, column) => {
        const entries = columns.get(column);
        return entries ? { ...wrappedCell(entries), x } : { text: '', x, right: x, y, runs: [] };
      }) };
    });
  });
}

export function positionedRows(source: MediaTextLine[], rules: PageRule[] = []): PositionedRow[] {
  const lines = source.map((line, order): Part => ({ ...line, order })).filter((line) => line.text.trim());
  const tables: Block[] = [];
  let loose = lines;
  for (const table of rules.length ? ruledTables(withoutTextDecorations(rules, lines)) : []) {
    const inside = loose.filter((line) => table.contains(line));
    const rows = inside.length ? tableRows(table, inside) : null;
    if (!rows) continue;
    const taken = new Set(inside);
    loose = loose.filter((line) => !taken.has(line));
    tables.push({ rows, columns: table.columns, box: table.box });
  }
  const regions = proseRegions(loose, tables.map(({ box }) => box));
  if (!regions) return arrangedRows(tables, loose, looseRows);
  const left = Math.min(...loose.map((line) => line.x));
  return regions.flatMap((region) => {
    const rows = arrangedRows(tables.filter(({ box }) => region.contains(box)), loose.filter((line) => region.contains({ x0: line.x, y0: line.y, x1: line.x + line.width, y1: line.y + line.height })), looseRows);
    if (!region.column) return rows;
    const shift = Math.min(...rows.flatMap((row) => row.cells.map((cell) => cell.x))) - left;
    return rows.map((row) => ({ ...row, column: region.column, cells: row.cells.map((cell) => ({ ...cell, x: cell.x - shift, right: cell.right - shift })) }));
  });
}

const pageTableRules = (page: MediaPage) => page.ocrRules ? [...(page.ocrAngle ? [] : page.rules ?? []), ...page.ocrRules] : page.rules;
export const pageRows = (page: MediaPage) => positionedRows(uprightLines(page), pageTableRules(page));

export function alignColumns(rows: PositionedRow[], maxColumns = 512): CellRun[][][] {
  const ruled = rows.some((row) => row.table);
  const loose = rows.filter((row) => !row.table && (!ruled || row.cells.length > 1)).map((row) => row.cells);
  const groups: PositionedCell[][] = [];
  for (const cell of loose.filter((row) => row.length > 1).flat().sort((a, b) => a.right - b.right)) {
    const last = groups.at(-1);
    if (last && cell.right - last[0].right <= 5) last.push(cell);
    else groups.push([cell]);
  }
  for (const [index, group] of groups.entries()) {
    if (group.length < 2 || !group.some(cell => /\d/.test(cell.text))) continue;
    const left = group.reduce((min, cell) => Math.min(min, cell.x), Infinity);
    const previous = groups[index - 1]?.at(-1);
    if (group.some(cell => cell.x - left > 14) && (!previous || previous.right <= left)) {
      for (const cell of group) cell.x = left;
    }
  }
  seatHeaders(loose);
  const starts: number[] = [];
  for (const x of loose.flatMap((row) => row.map((cell) => cell.x)).sort((a, b) => a - b)) {
    if (!starts.length || x - starts[starts.length - 1] > 14) starts.push(x);
    if (starts.length > maxColumns && maxColumns < 512) return [];
    if (starts.length > 512) throw new Error('Trang có quá nhiều cột nhận dạng. Hãy chuyển sang Word hoặc văn bản để kiểm tra.');
  }
  const width = rows.reduce((most, row) => Math.max(most, row.table?.columns.length ?? 0), Math.max(starts.length, rows.length ? 1 : 0));
  return rows.map((row) => {
    const values = Array.from({ length: width }, (): CellRun[] => []);
    for (const [position, cell] of row.cells.entries()) {
      const nearest = () => starts.reduce((best, x, candidate) => Math.abs(x - cell.x) < Math.abs(starts[best] - cell.x) ? candidate : best, 0);
      const index = row.table || (ruled && row.cells.length === 1) ? position : nearest();
      if (values[index].length) values[index].push({ text: ' ' });
      values[index].push(...cell.runs);
    }
    return values;
  });
}
