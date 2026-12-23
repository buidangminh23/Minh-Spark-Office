import { test } from 'node:test';
import assert from 'node:assert/strict';
import { numfmt } from '@univerjs/core';
import {
  excelSerialOfLocalDate,
  findAutoSumRange,
  formatCellsHAlign,
  isClipboardCurrent,
  maxRowLength,
  minMaxOf,
  parsePastedText,
  sanitizeSheetName,
  shouldApplyHAlign,
  summarizeRectSelection,
  textToColumnsRow,
  uniqueSheetNameFrom,
  valuesToTsv,
} from '../src/editors/sheet/sheetUiHelpers';

test('Ctrl+; text date is misread by the Univer parser, serial is not', () => {
  const asText = new Date(2026, 11, 5).toLocaleDateString('vi-VN');
  assert.equal(asText, '5/12/2026');
  const parsed = (numfmt as unknown as { parseDate: (s: string) => { v: number } | null }).parseDate(asText);
  assert.equal(parsed?.v, excelSerialOfLocalDate(new Date(2026, 4, 12)));
  assert.notEqual(parsed?.v, excelSerialOfLocalDate(new Date(2026, 11, 5)));
});

test('excelSerialOfLocalDate matches Excel 1900 serials', () => {
  assert.equal(excelSerialOfLocalDate(new Date(2000, 0, 1)), 36526);
  assert.equal(excelSerialOfLocalDate(new Date(2026, 11, 23)), 46379);
  assert.equal(excelSerialOfLocalDate(new Date(2026, 2, 8, 23, 59)), excelSerialOfLocalDate(new Date(2026, 2, 8, 0, 0)));
});

test('Math.max spread overflows on very tall grids, maxRowLength does not', () => {
  const grid = Array.from({ length: 300000 }, () => [1, 2]);
  assert.throws(() => Math.max(...grid.map((r) => r.length)), RangeError);
  assert.equal(maxRowLength(grid), 2);
  const nums = Array.from({ length: 300000 }, (_, i) => i - 5);
  assert.throws(() => Math.min(...nums), RangeError);
  assert.deepEqual(minMaxOf(nums), { min: -5, max: 299994 });
  assert.deepEqual(minMaxOf([]), { min: 0, max: 100 });
});

const text = (v: string) => ({ v, t: 1, p: null, f: null, si: null });

test('system paste parses vi-VN and en-US numbers', () => {
  assert.deepEqual(parsePastedText('1,5\t1.234,5\t2,500.75\tabc\n7'), [
    [1.5, 1234.5, 2500.75, text('abc')],
    [7, '', '', ''],
  ]);
  assert.deepEqual(parsePastedText('a\r\nb\r\n'), [[text('a')], [text('b')]]);
});

test('stale internal clipboard is detected against the system clipboard', () => {
  const tsv = valuesToTsv([[1, 'a'], [null, 2]]);
  assert.equal(tsv, '1\ta\n\t2');
  assert.equal(isClipboardCurrent(tsv, '1\ta\r\n\t2\r\n'), true);
  assert.equal(isClipboardCurrent(tsv, 'copied elsewhere'), false);
  assert.equal(isClipboardCurrent(tsv, null), true);
  assert.equal(isClipboardCurrent(null, 'anything'), true);
});

test('unique sheet names are case-insensitive and stay within 31 characters', () => {
  assert.equal(uniqueSheetNameFrom(['Trang tính 2', 'Trang tính 3'], 'Trang tính 3'), 'Trang tính 3 2');
  assert.equal(uniqueSheetNameFrom(['Data'], 'data'), 'data 2');
  assert.equal(uniqueSheetNameFrom([], ''), 'Trang tính');
  assert.ok(uniqueSheetNameFrom(['x'.repeat(28)], 'x'.repeat(40)).length <= 31);
  assert.equal(sanitizeSheetName("  'a/b:c?*[x]'  "), 'a b c x');
  assert.equal(sanitizeSheetName('y'.repeat(40)).length, 31);
});

test('text to columns converts numbers, honours quotes and trims', () => {
  assert.deepEqual(textToColumnsRow('a, 12 ,3,5', ','), [text('a'), 12, 3, 5]);
  assert.deepEqual(textToColumnsRow('"x,y",2', ','), [text('x,y'), 2]);
  assert.deepEqual(textToColumnsRow('"say ""hi""";7', ';'), [text('say "hi"'), 7]);
  assert.deepEqual(textToColumnsRow('a||b', '|'), [text('a'), '', text('b')]);
  assert.deepEqual(textToColumnsRow(null, ','), ['']);
  assert.deepEqual(textToColumnsRow(1234.5, ','), [1234.5]);
  assert.deepEqual(textToColumnsRow('1,5;2', ';'), [1.5, 2]);
  assert.deepEqual(textToColumnsRow('a b  c', ' '), [text('a'), text('b'), '', text('c')]);
  assert.deepEqual(textToColumnsRow('a "b c" d', ' '), [text('a'), text('b c'), text('d')]);
});

test('explicit left alignment can be applied to general-aligned cells', () => {
  assert.equal(formatCellsHAlign('general'), 'general');
  assert.equal(formatCellsHAlign('left'), 'left');
  assert.equal(formatCellsHAlign('right'), 'normal');
  assert.equal(shouldApplyHAlign('general', 'left'), true);
  assert.equal(shouldApplyHAlign('left', 'left'), false);
  assert.equal(shouldApplyHAlign('general', 'general'), false);
  assert.equal(shouldApplyHAlign('center', 'normal'), true);
});

test('Go To Special reports only the rects it really selects', () => {
  const rects = Array.from({ length: 400 }, (_, i) => ({ startRow: i * 2, endRow: i * 2 + 1, startColumn: 0, endColumn: 0 }));
  assert.deepEqual(summarizeRectSelection(rects, 300), { selectedRects: 300, selectedCells: 600, truncated: true });
  assert.deepEqual(summarizeRectSelection(rects.slice(0, 3), 300), { selectedRects: 3, selectedCells: 6, truncated: false });
});

test('AutoSum finds adjacent numbers and returns null instead of a hard-coded range', () => {
  const grid: Record<string, number> = { '0,0': 1, '1,0': 2, '2,0': 3 };
  const isNum = (r: number, c: number) => `${r},${c}` in grid;
  assert.deepEqual(findAutoSumRange(isNum, 3, 0), { startRow: 0, endRow: 2, startColumn: 0, endColumn: 0 });
  assert.deepEqual(findAutoSumRange((r, c) => r === 5 && c < 3, 5, 3), { startRow: 5, endRow: 5, startColumn: 0, endColumn: 2 });
  assert.equal(findAutoSumRange(() => false, 10, 10), null);
  assert.equal(findAutoSumRange(() => true, 0, 0), null);
});

test('typing vi-VN decimals in the formula bar must not reach the Univer parser as text', async () => {
  const { coerceImportedCell } = await import('../src/editors/sheet/excelParity');
  const parse = (numfmt as unknown as { parseValue: (s: string) => { v: number } | null }).parseValue;
  assert.equal(parse('1,5')?.v, 15);
  assert.equal(parse('1.234,5')?.v, 1.2345);
  assert.equal(coerceImportedCell('1,5'), 1.5);
  assert.equal(coerceImportedCell('1.234,5'), 1234.5);
  assert.equal(coerceImportedCell('abc'), 'abc');
});

test('error-check conversion of "1.2.3" has no numeric result', async () => {
  const { coerceImportedCell } = await import('../src/editors/sheet/excelParity');
  assert.equal(coerceImportedCell('1.2.3'), '1.2.3');
  assert.ok(Number.isNaN(Number('1.2.3'.replace(/,/g, ''))));
});
