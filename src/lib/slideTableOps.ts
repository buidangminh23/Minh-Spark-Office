import { tableCellStyle } from './slideTable';
import { tableMerges } from './slideTableMerge';
import type { SlideElement, SlideTableCellStyle, SlideTableMerge } from './slideTypes';

export type TableCell = { row: number; col: number };
export type TableRange = { top: number; left: number; bottom: number; right: number };
export type TableDirection = 'up' | 'down' | 'left' | 'right';
type TablePatch = Partial<SlideElement>;

const MAX_LINES = 75;

type Grid = {
  data: string[][];
  styles?: SlideTableCellStyle[][];
  merges: SlideTableMerge[];
  widths?: number[];
  heights?: number[];
};

const columnsOf = (table: SlideElement) => Math.max(0, ...(table.tableData ?? []).map((row) => row.length));
const fit = (sizes: number[] | undefined, count: number) => (sizes?.length ? Array.from({ length: count }, (_, index) => sizes[Math.min(index, sizes.length - 1)]) : undefined);

function gridOf(table: SlideElement): Grid {
  const cols = columnsOf(table);
  const rows = table.tableData ?? [];
  return {
    data: rows.map((row) => Array.from({ length: cols }, (_, col) => row[col] ?? '')),
    styles: table.tableCellStyles?.length ? rows.map((_, row) => Array.from({ length: cols }, (_unused, col) => ({ ...table.tableCellStyles?.[row]?.[col] }))) : undefined,
    merges: tableMerges(table),
    widths: fit(table.tableColumnWidths, cols),
    heights: fit(table.tableRowHeights, rows.length),
  };
}

function patchOf(table: SlideElement, grid: Grid): TablePatch {
  const merges = grid.merges.filter((merge) => merge.rowSpan * merge.colSpan > 1);
  return {
    tableData: grid.data,
    tableRows: grid.data.length,
    tableCols: grid.data[0]?.length ?? 0,
    ...(merges.length || table.tableMerges ? { tableMerges: merges } : {}),
    ...(grid.styles ? { tableCellStyles: grid.styles } : {}),
    ...(grid.widths ? { tableColumnWidths: grid.widths } : {}),
    ...(grid.heights ? { tableRowHeights: grid.heights } : {}),
  };
}

const flip = <T,>(rows: T[][]): T[][] => (rows[0] ?? []).map((_, col) => rows.map((row) => row[col]));

const transpose = (grid: Grid): Grid => ({
  data: flip(grid.data),
  styles: grid.styles && flip(grid.styles),
  merges: grid.merges.map(({ row, col, rowSpan, colSpan }) => ({ row: col, col: row, rowSpan: colSpan, colSpan: rowSpan })),
  widths: grid.heights,
  heights: grid.widths,
});

const touches = (merge: SlideTableMerge, range: TableRange) =>
  merge.row <= range.bottom && merge.col <= range.right && merge.row + merge.rowSpan > range.top && merge.col + merge.colSpan > range.left;

export function cellRange(table: SlideElement, from: TableCell, to: TableCell = from): TableRange {
  const lastRow = Math.max(0, (table.tableData?.length ?? 1) - 1);
  const lastCol = Math.max(0, columnsOf(table) - 1);
  const clamp = (value: number, limit: number) => Math.max(0, Math.min(limit, value));
  let range: TableRange = {
    top: clamp(Math.min(from.row, to.row), lastRow),
    left: clamp(Math.min(from.col, to.col), lastCol),
    bottom: clamp(Math.max(from.row, to.row), lastRow),
    right: clamp(Math.max(from.col, to.col), lastCol),
  };
  const merges = tableMerges(table);
  for (let grown = true; grown; ) {
    grown = false;
    for (const merge of merges) {
      if (!touches(merge, range)) continue;
      const next = {
        top: Math.min(range.top, merge.row),
        left: Math.min(range.left, merge.col),
        bottom: Math.max(range.bottom, merge.row + merge.rowSpan - 1),
        right: Math.max(range.right, merge.col + merge.colSpan - 1),
      };
      if (next.top !== range.top || next.left !== range.left || next.bottom !== range.bottom || next.right !== range.right) {
        range = next;
        grown = true;
      }
    }
  }
  return range;
}

export function cellAnchor(table: SlideElement, cell: TableCell): TableCell {
  const { top, left } = cellRange(table, cell);
  return { row: top, col: left };
}

export function isSingleCell(table: SlideElement, range: TableRange): boolean {
  const first = cellRange(table, { row: range.top, col: range.left });
  return first.bottom >= range.bottom && first.right >= range.right;
}

export function mergeTableCells(table: SlideElement, selected: TableRange): TablePatch | null {
  const range = cellRange(table, { row: selected.top, col: selected.left }, { row: selected.bottom, col: selected.right });
  if (isSingleCell(table, range)) return null;
  const grid = gridOf(table);
  const texts: string[] = [];
  for (let row = range.top; row <= range.bottom; row += 1) {
    for (let col = range.left; col <= range.right; col += 1) {
      if (grid.data[row][col].trim()) texts.push(grid.data[row][col]);
      grid.data[row][col] = '';
    }
  }
  grid.data[range.top][range.left] = texts.join('\n');
  grid.merges = [
    ...grid.merges.filter((merge) => !touches(merge, range)),
    { row: range.top, col: range.left, rowSpan: range.bottom - range.top + 1, colSpan: range.right - range.left + 1 },
  ];
  return patchOf(table, grid);
}

function expandColumn(grid: Grid, col: number, count: number) {
  if (count < 2) return;
  const extra = count - 1;
  const spread = <T,>(row: T[], copy: (value: T) => T) => [...row.slice(0, col + 1), ...Array.from({ length: extra }, () => copy(row[col])), ...row.slice(col + 1)];
  const spanning = grid.merges.filter((merge) => merge.col <= col && merge.col + merge.colSpan > col);
  const covered = new Set(spanning.flatMap((merge) => Array.from({ length: merge.rowSpan }, (_, index) => merge.row + index)));
  grid.data = grid.data.map((row) => spread(row, () => ''));
  grid.styles = grid.styles?.map((row) => spread(row, (style) => ({ ...style })));
  grid.merges = grid.merges.map((merge) => (spanning.includes(merge) ? { ...merge, colSpan: merge.colSpan + extra } : merge.col > col ? { ...merge, col: merge.col + extra } : merge));
  grid.data.forEach((_, row) => {
    if (!covered.has(row)) grid.merges.push({ row, col, rowSpan: 1, colSpan: count });
  });
  const widths = grid.widths ?? Array.from({ length: grid.data[0].length - extra }, () => 1);
  grid.widths = widths.flatMap((width, index) => (index === col ? Array.from({ length: count }, () => width / count) : [width]));
}

const portions = (start: number, length: number, count: number) =>
  Array.from({ length: count }, (_, index) => {
    const from = start + Math.floor((index * length) / count);
    return { from, size: start + Math.floor(((index + 1) * length) / count) - from };
  });

export function splitTableCell(table: SlideElement, cell: TableCell, rows: number, cols: number): TablePatch | null {
  const range = cellRange(table, cell);
  const height = range.bottom - range.top + 1;
  const width = range.right - range.left + 1;
  if (![rows, cols].every((value) => Number.isInteger(value) && value >= 1) || (rows === 1 && cols === 1)) return null;
  let grid = gridOf(table);
  const addedRows = Math.max(0, rows - height);
  const addedCols = Math.max(0, cols - width);
  if (grid.data.length + addedRows > MAX_LINES || grid.data[0].length + addedCols > MAX_LINES) return null;
  if (addedRows) grid.styles = grid.data.map((row, rowIndex) => row.map((_, colIndex) => tableCellStyle(table, rowIndex, colIndex)));
  if (addedCols) expandColumn(grid, range.right, addedCols + 1);
  if (addedRows) {
    grid = transpose(grid);
    expandColumn(grid, range.bottom, addedRows + 1);
    grid = transpose(grid);
  }
  const region = { ...range, bottom: range.bottom + addedRows, right: range.right + addedCols };
  grid.merges = grid.merges.filter((merge) => !touches(merge, region));
  for (const down of portions(region.top, height + addedRows, rows)) {
    for (const across of portions(region.left, width + addedCols, cols)) {
      grid.merges.push({ row: down.from, col: across.from, rowSpan: down.size, colSpan: across.size });
      if (grid.styles) grid.styles[down.from][across.from] = { ...grid.styles[range.top][range.left] };
    }
  }
  return patchOf(table, grid);
}

function insertColumns(grid: Grid, at: number, count: number, template: number) {
  const insert = <T,>(row: T[], make: () => T) => [...row.slice(0, at), ...Array.from({ length: count }, make), ...row.slice(at)];
  grid.data = grid.data.map((row) => insert(row, () => ''));
  grid.styles = grid.styles?.map((row) => insert(row, () => ({ ...row[template] })));
  grid.widths = grid.widths && insert(grid.widths, () => grid.widths![template]);
  grid.merges = grid.merges.map((merge) => {
    if (merge.col >= at) return { ...merge, col: merge.col + count };
    return merge.col + merge.colSpan > at ? { ...merge, colSpan: merge.colSpan + count } : merge;
  });
}

export function insertTableColumns(table: SlideElement, at: number, count = 1): TablePatch | null {
  const grid = gridOf(table);
  const cols = grid.data[0]?.length ?? 0;
  if (!cols || count < 1 || cols + count > MAX_LINES) return null;
  const position = Math.max(0, Math.min(cols, at));
  insertColumns(grid, position, count, Math.max(0, position - 1));
  return patchOf(table, grid);
}

export function insertTableRows(table: SlideElement, at: number, count = 1): TablePatch | null {
  const grid = gridOf(table);
  const rows = grid.data.length;
  if (!rows || count < 1 || rows + count > MAX_LINES) return null;
  const position = Math.max(0, Math.min(rows, at));
  const above = Math.max(0, position - 1);
  const turned = transpose(grid);
  insertColumns(turned, position, count, table.tableHeaderRow && above === 0 && rows > 1 && position > 0 ? 1 : above);
  return patchOf(table, transpose(turned));
}

function removeColumns(grid: Grid, from: number, to: number) {
  const removed = to - from + 1;
  const merges: SlideTableMerge[] = [];
  for (const merge of grid.merges) {
    const last = merge.col + merge.colSpan - 1;
    const lost = Math.max(0, Math.min(last, to) - Math.max(merge.col, from) + 1);
    if (lost === merge.colSpan) continue;
    if (merge.col >= from && merge.col <= to) {
      grid.data[merge.row][to + 1] = grid.data[merge.row][merge.col];
      if (grid.styles) grid.styles[merge.row][to + 1] = grid.styles[merge.row][merge.col];
    }
    merges.push({ ...merge, col: merge.col > to ? merge.col - removed : Math.min(merge.col, from), colSpan: merge.colSpan - lost });
  }
  const keep = <T,>(row: T[]) => row.filter((_, index) => index < from || index > to);
  grid.data = grid.data.map(keep);
  grid.styles = grid.styles?.map(keep);
  grid.widths = grid.widths && keep(grid.widths);
  grid.merges = merges;
}

export function deleteTableColumns(table: SlideElement, from: number, to = from): TablePatch | null {
  const grid = gridOf(table);
  const cols = grid.data[0]?.length ?? 0;
  if (from < 0 || to < from || to >= cols || to - from + 1 >= cols) return null;
  removeColumns(grid, from, to);
  return patchOf(table, grid);
}

export function deleteTableRows(table: SlideElement, from: number, to = from): TablePatch | null {
  const grid = transpose(gridOf(table));
  const rows = grid.data[0]?.length ?? 0;
  if (from < 0 || to < from || to >= rows || to - from + 1 >= rows) return null;
  removeColumns(grid, from, to);
  return patchOf(table, transpose(grid));
}

export function setTableCell(table: SlideElement, cell: TableCell, value: string): TablePatch {
  const { row, col } = cellAnchor(table, cell);
  return { tableData: (table.tableData ?? []).map((line, index) => (index === row ? line.map((text, column) => (column === col ? value : text)) : line)) };
}

export function clearTableCells(table: SlideElement, range: TableRange): TablePatch {
  return {
    tableData: (table.tableData ?? []).map((line, row) => line.map((text, col) => (row >= range.top && row <= range.bottom && col >= range.left && col <= range.right ? '' : text))),
  };
}

export function tableCellTexts(table: SlideElement, range: TableRange): string[][] {
  return (table.tableData ?? []).slice(range.top, range.bottom + 1).map((line) => Array.from({ length: range.right - range.left + 1 }, (_, col) => line[range.left + col] ?? ''));
}

export function pasteTableCells(table: SlideElement, at: TableCell, texts: string[][]): TablePatch | null {
  const width = Math.max(0, ...texts.map((line) => line.length));
  const grow = (current: SlideElement, missing: number, insert: typeof insertTableRows, end: number): SlideElement | null => {
    if (missing <= 0) return current;
    const patch = insert(current, end, missing);
    return patch && { ...current, ...patch };
  };
  const taller = grow(table, at.row + texts.length - (table.tableData?.length ?? 0), insertTableRows, table.tableData?.length ?? 0);
  const grown = taller && grow(taller, at.col + width - columnsOf(taller), insertTableColumns, columnsOf(taller));
  if (!grown) return null;
  const grid = gridOf(grown);
  texts.forEach((line, rowOffset) => line.forEach((text, colOffset) => {
    const cell = { row: at.row + rowOffset, col: at.col + colOffset };
    const anchor = cellAnchor(grown, cell);
    if (anchor.row === cell.row && anchor.col === cell.col) grid.data[cell.row][cell.col] = text;
  }));
  return patchOf(grown, grid);
}

export function moveTableCell(table: SlideElement, cell: TableCell, direction: TableDirection): TableCell {
  const range = cellRange(table, cell);
  const rows = table.tableData?.length ?? 0;
  const cols = columnsOf(table);
  const next = {
    up: { row: range.top - 1, col: cell.col },
    down: { row: range.bottom + 1, col: cell.col },
    left: { row: cell.row, col: range.left - 1 },
    right: { row: cell.row, col: range.right + 1 },
  }[direction];
  return next.row < 0 || next.col < 0 || next.row >= rows || next.col >= cols ? cell : next;
}

export function tabTableCell(table: SlideElement, cell: TableCell, backwards: boolean): TableCell | null {
  const rows = table.tableData?.length ?? 0;
  const cols = columnsOf(table);
  const start = cellAnchor(table, cell);
  const step = backwards ? -1 : 1;
  for (let index = start.row * cols + start.col + step; index >= 0 && index < rows * cols; index += step) {
    const next = { row: Math.floor(index / cols), col: index % cols };
    const anchor = cellAnchor(table, next);
    if (anchor.row === next.row && anchor.col === next.col) return next;
  }
  return null;
}
