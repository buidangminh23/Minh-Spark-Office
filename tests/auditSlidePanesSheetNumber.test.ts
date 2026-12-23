import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChartFromGrid, parseSheetRange, parseTextNumber } from '../src/lib/slideSheetLink.ts';

test('parseTextNumber reads vi-VN decimals and grouping', () => {
  assert.equal(parseTextNumber('1,5'), 1.5);
  assert.equal(parseTextNumber('0,25'), 0.25);
  assert.equal(parseTextNumber('1.234,5'), 1234.5);
  assert.equal(parseTextNumber('1,234.5'), 1234.5);
  assert.equal(parseTextNumber('1.234.567'), 1234567);
  assert.equal(parseTextNumber('1,234,567'), 1234567);
  assert.equal(parseTextNumber(' -2 ,5 '), -2.5);
  assert.equal(parseTextNumber('12.5'), 12.5);
  assert.equal(parseTextNumber('abc'), null);
  assert.equal(parseTextNumber('1,2,3'), null);
  assert.equal(parseTextNumber(''), null);
});

test('chart data from text cells keeps the decimal comma', () => {
  const range = parseSheetRange('A1:B3');
  const chart = buildChartFromGrid([['', 'Giá'], ['A', '1,5'], ['B', '2.000,25']], range);
  assert.deepEqual(chart.series[0].values, [1.5, 2000.25]);
});
