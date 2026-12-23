import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateColumnWidths, formatNumberPreview } from '../src/editors/sheet/sheetPro';

test('currency pattern with a quoted USD suffix is not treated as a date', () => {
  assert.equal(formatNumberPreview(1234.5, '#,##0.00 "USD"'), '1.234,50 USD');
});

test('date preview supports single letter tokens, two digit years and quoted text', () => {
  assert.equal(formatNumberPreview(46333, 'd/m/yyyy'), '7/11/2026');
  assert.equal(formatNumberPreview(46333, 'dd/mm/yy'), '07/11/26');
  assert.equal(formatNumberPreview(46333, '"Ngày "dd/mm/yyyy'), 'Ngày 07/11/2026');
});

test('minutes are detected next to hours and seconds', () => {
  assert.equal(formatNumberPreview(46333.5625, 'hh:mm'), '13:30');
  assert.equal(formatNumberPreview(46333.5625, 'dd/mm/yyyy hh:mm'), '07/11/2026 13:30');
  assert.equal(formatNumberPreview(0.0208449074, 'mm:ss'), '30:01');
});

test('number preview rounds on the decimal value', () => {
  assert.equal(formatNumberPreview(1.005, '0.00'), '1,01');
  assert.equal(formatNumberPreview(2.675, '0.00'), '2,68');
});

test('fraction preview carries into the whole part', () => {
  assert.equal(formatNumberPreview(1.99, '# ?/?'), '2');
  assert.equal(formatNumberPreview(0.99, '# ?/?'), '1');
});

test('column width estimation handles very tall grids', () => {
  const grid = Array.from({ length: 200000 }, () => ['a', 'b']);
  assert.equal(estimateColumnWidths(grid).length, 2);
});
