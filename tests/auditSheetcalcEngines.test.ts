import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateFormulaSteps, pivotChartRaw, recommendChartKinds } from '../src/editors/sheet/excelParity';
import { buildPivotSheetData } from '../src/editors/sheet/sheetUtils';
import { aggregate } from '../src/editors/sheet/pivotBy';

test('formula steps do not corrupt longer references that share a prefix', () => {
  const values: Record<string, unknown> = { A1: 5, A10: 7 };
  const steps = evaluateFormulaSteps('=A1+A10', (ref) => values[ref], 12);
  assert.equal(steps[steps.length - 2].expression, '=5+7');
});

test('formula steps keep function names and string literals intact', () => {
  const steps = evaluateFormulaSteps('=LOG10(A1)&"A1"', (ref) => (ref === 'A1' ? 100 : 'bad'), '2A1');
  assert.equal(steps[steps.length - 2].expression, '=LOG10(100)&"A1"');
});

test('hex and binary looking text is not numeric for chart recommendations', () => {
  const kinds = recommendChartKinds([
    ['Mã', 'Số'],
    ['0x10', 1],
    ['0x20', 2],
  ]);
  assert.ok(!kinds.includes('scatter'));
});

test('pivot chart aggregation survives very large groups', () => {
  const rows: unknown[][] = [['Nhóm', 'Giá trị']];
  for (let i = 0; i < 150000; i++) rows.push(['A', i]);
  assert.equal(pivotChartRaw(rows, 0, [1], 'max').split('\n')[1], 'A\t149999');
  assert.equal(pivotChartRaw(rows, 0, [1], 'min').split('\n')[1], 'A\t0');
});

test('sheet pivot builder survives very large buckets', () => {
  const rows: unknown[][] = [];
  for (let i = 0; i < 150000; i++) rows.push(['A', 'X', i]);
  const { sheet } = buildPivotSheetData('P', ['Nhóm', 'Cột', 'Giá trị'], rows, { rowField: 0, colField: 1, valueField: 2, aggFn: 'MAX' });
  assert.equal(sheet.cellData[4][1].v, 149999);
});

test('PivotBy MIN and MAX survive very large groups', () => {
  const cells = Array.from({ length: 150000 }, (_, index) => index + 1);
  assert.equal(aggregate('MAX', cells), 150000);
  assert.equal(aggregate('MIN', cells), 1);
});
