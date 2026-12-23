import type { SlideElement, SlideTableMerge } from './slideTypes';

export type TableSpan = { rowSpan: number; colSpan: number };

export function tableMerges(table: Pick<SlideElement, 'tableData' | 'tableMerges'>): SlideTableMerge[] {
  const rows = table.tableData?.length ?? 0;
  const cols = Math.max(0, ...(table.tableData ?? []).map((row) => row.length));
  const taken = new Set<number>();
  const result: SlideTableMerge[] = [];
  for (const merge of table.tableMerges ?? []) {
    const { row, col } = merge;
    if (![row, col, merge.rowSpan, merge.colSpan].every(Number.isInteger) || row < 0 || col < 0 || row >= rows || col >= cols) continue;
    const rowSpan = Math.min(merge.rowSpan, rows - row);
    const colSpan = Math.min(merge.colSpan, cols - col);
    if (rowSpan < 1 || colSpan < 1 || rowSpan * colSpan < 2) continue;
    const cells = Array.from({ length: rowSpan * colSpan }, (_, index) => (row + Math.floor(index / colSpan)) * cols + col + (index % colSpan));
    if (cells.some((cell) => taken.has(cell))) continue;
    cells.forEach((cell) => taken.add(cell));
    result.push({ row, col, rowSpan, colSpan });
  }
  return result;
}

export function tableSpanLookup(table: Pick<SlideElement, 'tableData' | 'tableMerges'>): (row: number, col: number) => TableSpan | null {
  const merges = tableMerges(table);
  return (row, col) => {
    for (const merge of merges) {
      if (row < merge.row || col < merge.col || row >= merge.row + merge.rowSpan || col >= merge.col + merge.colSpan) continue;
      return row === merge.row && col === merge.col ? { rowSpan: merge.rowSpan, colSpan: merge.colSpan } : null;
    }
    return { rowSpan: 1, colSpan: 1 };
  };
}
