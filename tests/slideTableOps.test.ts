import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { buildPptxFile } from '../src/lib/pptxExport.ts';
import { importFromPptx } from '../src/lib/pptxImport.ts';
import { tableMerges, tableSpanLookup } from '../src/lib/slideTableMerge.ts';
import { cellRange, clearTableCells, deleteTableColumns, deleteTableRows, insertTableColumns, insertTableRows, isSingleCell, mergeTableCells, moveTableCell, setTableCell, splitTableCell, tabTableCell } from '../src/lib/slideTableOps.ts';
import type { PresentationData, SlideElement } from '../src/lib/slideTypes.ts';

const table = (rows: number, cols: number, patch: Partial<SlideElement> = {}): SlideElement => ({
  id: 't', type: 'table', x: 5, y: 5, width: 80, height: 60, tableRows: rows, tableCols: cols, tableHeaderRow: true,
  tableData: Array.from({ length: rows }, (_, row) => Array.from({ length: cols }, (_unused, col) => `${row}${col}`)), ...patch,
});
const apply = (el: SlideElement, patch: Partial<SlideElement> | null): SlideElement => {
  assert.ok(patch);
  return { ...el, ...patch };
};
const range = (top: number, left: number, bottom: number, right: number) => ({ top, left, bottom, right });

function assertGrid(el: SlideElement) {
  const rows = el.tableData!.length;
  const cols = el.tableData![0].length;
  assert.ok(el.tableData!.every((row) => row.length === cols));
  assert.deepEqual([el.tableRows, el.tableCols], [rows, cols]);
  assert.deepEqual(tableMerges(el), el.tableMerges ?? []);
  const span = tableSpanLookup(el);
  let area = 0;
  for (let row = 0; row < rows; row += 1) for (let col = 0; col < cols; col += 1) area += (span(row, col)?.rowSpan ?? 0) * (span(row, col)?.colSpan ?? 0);
  assert.equal(area, rows * cols);
  if (el.tableColumnWidths) assert.equal(el.tableColumnWidths.length, cols);
  if (el.tableRowHeights) assert.equal(el.tableRowHeights.length, rows);
  if (el.tableCellStyles) assert.ok(el.tableCellStyles.length === rows && el.tableCellStyles.every((row) => row.length === cols));
}

test('merging joins the text and swallows merges it touches', () => {
  let el = apply(table(4, 4), mergeTableCells(table(4, 4), range(1, 1, 1, 2)));
  assertGrid(el);
  assert.equal(el.tableData![1][1], '11\n12');
  assert.equal(mergeTableCells(el, range(1, 1, 1, 2)), null);
  assert.equal(mergeTableCells(el, range(0, 0, 0, 0)), null);
  assert.deepEqual(cellRange(el, { row: 0, col: 2 }, { row: 1, col: 3 }), range(0, 1, 1, 3));
  assert.equal(isSingleCell(el, range(1, 1, 1, 2)), true);
  el = apply(el, mergeTableCells(el, range(1, 2, 2, 3)));
  assertGrid(el);
  assert.deepEqual(el.tableMerges, [{ row: 1, col: 1, rowSpan: 2, colSpan: 3 }]);
  assert.equal(el.tableData![1][1], '11\n12\n13\n21\n22\n23');
});

test('splitting a merged cell restores the grid and keeps the text in its first cell', () => {
  const merged = apply(table(3, 3), mergeTableCells(table(3, 3), range(1, 0, 2, 1)));
  const el = apply(merged, splitTableCell(merged, { row: 2, col: 1 }, 2, 2));
  assertGrid(el);
  assert.deepEqual(el.tableMerges, []);
  assert.deepEqual(el.tableData!.map((row) => row.length), [3, 3, 3]);
  assert.equal(el.tableData![1][0], '10\n11\n20\n21');
  const half = apply(merged, splitTableCell(merged, { row: 1, col: 0 }, 1, 2));
  assertGrid(half);
  assert.deepEqual(half.tableMerges, [{ row: 1, col: 0, rowSpan: 2, colSpan: 1 }, { row: 1, col: 1, rowSpan: 2, colSpan: 1 }]);
});

test('splitting a plain cell adds lines that the other cells span', () => {
  const start = table(2, 2, { tableColumnWidths: [100, 300], tableRowHeights: [50, 50] });
  const el = apply(start, splitTableCell(start, { row: 1, col: 1 }, 2, 3));
  assertGrid(el);
  assert.deepEqual(el.tableColumnWidths, [100, 100, 100, 100]);
  assert.deepEqual(el.tableRowHeights, [50, 25, 25]);
  const span = tableSpanLookup(el);
  assert.deepEqual(span(0, 1), { rowSpan: 1, colSpan: 3 });
  assert.deepEqual(span(1, 0), { rowSpan: 2, colSpan: 1 });
  for (const row of [1, 2]) for (const col of [1, 2, 3]) assert.deepEqual(span(row, col), { rowSpan: 1, colSpan: 1 });
  assert.equal(el.tableData![1][1], '11');
  assert.equal(splitTableCell(start, { row: 0, col: 0 }, 1, 1), null);
  assert.equal(splitTableCell(start, { row: 0, col: 0 }, 1, 200), null);
  const wide = apply(start, mergeTableCells(start, range(0, 0, 0, 1)));
  const three = apply(wide, splitTableCell(wide, { row: 0, col: 0 }, 1, 3));
  assertGrid(three);
  assert.equal(three.tableData![0].length, 3);
  assert.equal(three.tableMerges!.some((merge) => merge.row === 0), false);
  assert.deepEqual(tableSpanLookup(three)(1, 1), { rowSpan: 1, colSpan: 2 });
});

test('inserting lines inside a merged cell stretches it, outside moves it', () => {
  const start = table(4, 4, { tableColumnWidths: [1, 2, 3, 4], tableRowHeights: [1, 2, 3, 4], tableCellStyles: Array.from({ length: 4 }, (_, row) => Array.from({ length: 4 }, () => ({ fill: `#00000${row}` }))) });
  const merged = apply(start, mergeTableCells(start, range(1, 1, 2, 2)));
  const cases = [
    [insertTableRows(merged, 2), { row: 1, col: 1, rowSpan: 3, colSpan: 2 }],
    [insertTableRows(merged, 1), { row: 2, col: 1, rowSpan: 2, colSpan: 2 }],
    [insertTableRows(merged, 3), { row: 1, col: 1, rowSpan: 2, colSpan: 2 }],
    [insertTableColumns(merged, 2, 2), { row: 1, col: 1, rowSpan: 2, colSpan: 4 }],
    [insertTableColumns(merged, 0), { row: 1, col: 2, rowSpan: 2, colSpan: 2 }],
    [insertTableColumns(merged, 4), { row: 1, col: 1, rowSpan: 2, colSpan: 2 }],
  ] as const;
  for (const [patch, expected] of cases) {
    const el = apply(merged, patch);
    assertGrid(el);
    assert.deepEqual(el.tableMerges, [expected]);
    assert.equal(el.tableData![expected.row][expected.col], '11\n12\n21\n22');
  }
  assert.equal(apply(merged, insertTableRows(merged, 1)).tableCellStyles![1][0].fill, '#000001');
});

test('deleting lines through a merged cell shrinks it and keeps its text', () => {
  const start = table(4, 4, { tableRowHeights: [1, 2, 3, 4] });
  const merged = apply(start, mergeTableCells(start, range(1, 1, 2, 2)));
  const text = '11\n12\n21\n22';
  const cases: Array<[Partial<SlideElement> | null, object[], number, number]> = [
    [deleteTableRows(merged, 1), [{ row: 1, col: 1, rowSpan: 1, colSpan: 2 }], 1, 1],
    [deleteTableRows(merged, 2), [{ row: 1, col: 1, rowSpan: 1, colSpan: 2 }], 1, 1],
    [deleteTableRows(merged, 0), [{ row: 0, col: 1, rowSpan: 2, colSpan: 2 }], 0, 1],
    [deleteTableColumns(merged, 0, 1), [{ row: 1, col: 0, rowSpan: 2, colSpan: 1 }], 1, 0],
    [deleteTableColumns(merged, 2, 3), [{ row: 1, col: 1, rowSpan: 2, colSpan: 1 }], 1, 1],
  ];
  for (const [patch, merges, row, col] of cases) {
    const el = apply(merged, patch);
    assertGrid(el);
    assert.deepEqual(el.tableMerges, merges);
    assert.equal(el.tableData![row][col], text);
  }
  assert.deepEqual(apply(merged, deleteTableRows(merged, 1, 2)).tableMerges, []);
  assert.equal(deleteTableRows(merged, 0, 3), null);
  assert.equal(deleteTableColumns(merged, 0, 3), null);
});

test('keyboard moves treat a merged cell as one stop', () => {
  const el = apply(table(3, 3), mergeTableCells(table(3, 3), range(0, 0, 1, 1)));
  assert.deepEqual(moveTableCell(el, { row: 0, col: 0 }, 'right'), { row: 0, col: 2 });
  assert.deepEqual(moveTableCell(el, { row: 0, col: 1 }, 'down'), { row: 2, col: 1 });
  assert.deepEqual(moveTableCell(el, { row: 2, col: 2 }, 'down'), { row: 2, col: 2 });
  const stops = [];
  for (let cell: { row: number; col: number } | null = { row: 0, col: 0 }; cell; cell = tabTableCell(el, cell, false)) stops.push(`${cell.row}${cell.col}`);
  assert.deepEqual(stops, ['00', '02', '12', '20', '21', '22']);
  assert.deepEqual(tabTableCell(el, { row: 0, col: 2 }, true), { row: 0, col: 0 });
  assert.equal(tabTableCell(el, { row: 0, col: 0 }, true), null);
  assert.equal(setTableCell(el, { row: 1, col: 1 }, 'x').tableData![0][0], 'x');
  assert.deepEqual(clearTableCells(el, range(2, 0, 2, 1)).tableData![2], ['', '', '22']);
});

test('merged and split tables survive PowerPoint export with a full grid', async () => {
  const shapes: SlideElement[] = [];
  const base = table(5, 5);
  shapes.push(apply(base, mergeTableCells(base, range(0, 0, 1, 1))));
  let mixed = apply(shapes[0], mergeTableCells(shapes[0], range(1, 2, 3, 2)));
  mixed = apply(mixed, mergeTableCells(mixed, range(1, 3, 2, 4)));
  mixed = apply(mixed, mergeTableCells(mixed, range(4, 0, 4, 4)));
  shapes.push(mixed);
  shapes.push(apply(base, mergeTableCells(base, range(1, 0, 2, 4))));
  shapes.push(apply(base, mergeTableCells(base, range(0, 0, 4, 4))));
  shapes.push(apply(base, splitTableCell(base, { row: 2, col: 2 }, 3, 2)));
  for (const el of shapes) {
    const deck = { aspectRatio: '16:9', themeId: 'office-classic', title: 'T', slides: [{ id: 's', layout: 'blank', background: { type: 'solid', value: '#FFFFFF' }, transition: { type: 'none', duration: 0.5 }, elements: [el] }] } as unknown as PresentationData;
    const bytes = await buildPptxFile(deck);
    const xml = await (await JSZip.loadAsync(bytes)).file('ppt/slides/slide1.xml')!.async('string');
    const rows = [...xml.matchAll(/<a:tr\b[\s\S]*?<\/a:tr>/g)].map(([row]) => [...row.matchAll(/<a:tc\b([^>]*)>/g)].map((match) => match[1]));
    const cols = el.tableData![0].length;
    assert.equal([...xml.matchAll(/<a:gridCol\b/g)].length, cols);
    assert.deepEqual(rows.map((row) => row.length), el.tableData!.map(() => cols));
    for (const merge of el.tableMerges!) {
      for (let row = merge.row; row < merge.row + merge.rowSpan; row += 1) {
        for (let col = merge.col; col < merge.col + merge.colSpan; col += 1) {
          const attrs = rows[row][col];
          assert.equal(/hMerge="1"/.test(attrs), col > merge.col, `hMerge ${row},${col}: ${attrs}`);
          assert.equal(/vMerge="1"/.test(attrs), row > merge.row, `vMerge ${row},${col}: ${attrs}`);
          if (col === merge.col && merge.colSpan > 1) assert.match(attrs, new RegExp(`gridSpan="${merge.colSpan}"`));
          if (row === merge.row && merge.rowSpan > 1) assert.match(attrs, new RegExp(`rowSpan="${merge.rowSpan}"`));
        }
      }
    }
    const again = (await importFromPptx(Uint8Array.from(bytes).buffer, 'T.pptx')).slides[0].elements[0];
    const order = (list: SlideElement['tableMerges']) => [...(list ?? [])].sort((a, b) => a.row - b.row || a.col - b.col);
    assert.deepEqual(order(again.tableMerges), order(el.tableMerges));
    assert.deepEqual(again.tableData, el.tableData);
  }
});
