import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupLines, lineText, parseCellValue, tableRows, type TextPiece } from '../src/editors/pdf/pdfText';

const piece = (text: string, x: number, y: number, width = text.length * 5): TextPiece => ({ text, x, y, width, height: 10 });

test('groupLines merges pieces on the same baseline and keeps reading order', () => {
  const lines = groupLines([piece('world', 40, 101), piece('Hello', 0, 100), piece('Next', 0, 130)]);
  assert.equal(lines.length, 2);
  assert.equal(lineText(lines[0]), 'Hello world');
  assert.equal(lineText(lines[1]), 'Next');
});

test('tableRows aligns cells to shared columns', () => {
  const lines = groupLines([
    piece('STT', 0, 0), piece('Tên', 100, 0), piece('Số lượng', 200, 0),
    piece('1', 2, 20), piece('Cách điện', 100, 20), piece('17', 205, 20),
    piece('2', 2, 40), piece('8', 203, 40),
  ]);
  assert.deepEqual(tableRows(lines), [['STT', 'Tên', 'Số lượng'], ['1', 'Cách điện', '17'], ['2', '', '8']]);
});

test('parseCellValue reads Vietnamese and English numbers', () => {
  assert.equal(parseCellValue('1.234,5'), 1234.5);
  assert.equal(parseCellValue('1.234.567'), 1234567);
  assert.equal(parseCellValue('1,234.5'), 1234.5);
  assert.equal(parseCellValue('12,5'), 12.5);
  assert.equal(parseCellValue('70'), 70);
  assert.equal(parseCellValue('50%'), 0.5);
  assert.equal(parseCellValue('U70BS'), 'U70BS');
  assert.equal(parseCellValue('Cái'), 'Cái');
});
