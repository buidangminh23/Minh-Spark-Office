import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WorksheetFunctionObject, shiftFormula } from '../src/editors/sheet/vba/vbaExcel';
import { VbaArray, argsOf, type VbaValue } from '../src/editors/sheet/vba/vbaRuntime';

const fn = new WorksheetFunctionObject();
const call = (name: string, ...values: VbaValue[]) => fn.get(name, argsOf(...values));
const column = (...values: VbaValue[]) => VbaArray.fromGrid(values.map((value) => [value]));
const table = (...rows: VbaValue[][]) => VbaArray.fromGrid(rows);

test('Round rounds half away from zero on the decimal value', () => {
  assert.equal(call('round', -2.5, 0), -3);
  assert.equal(call('round', 2.5, 0), 3);
  assert.equal(call('round', 1.005, 2), 1.01);
  assert.equal(call('round', 2.675, 2), 2.68);
  assert.equal(call('round', 1234.5678, -2), 1200);
});

test('RoundUp and RoundDown ignore binary float noise', () => {
  assert.equal(call('roundup', 0.07, 2), 0.07);
  assert.equal(call('rounddown', 0.29, 2), 0.29);
  assert.equal(call('roundup', 2.141, 2), 2.15);
  assert.equal(call('rounddown', -2.149, 2), -2.14);
});

test('Ceiling, Floor and MRound avoid float drift', () => {
  assert.equal(call('ceiling', 0.3, 0.1), 0.3);
  assert.equal(call('floor', 0.6, 0.2), 0.6);
  assert.equal(call('mround', -2.5, 1), -3);
});

test('CountIf with a numeric operand skips text cells', () => {
  const data = column(1, 7, 'abc', 'zzz', 10, undefined);
  assert.equal(call('countif', data, '>5'), 2);
  assert.equal(call('countif', data, '<5'), 1);
  assert.equal(call('countif', data, '<>7'), 5);
  assert.equal(call('countif', data, '=7'), 1);
});

test('VLookup defaults to approximate match and honours range_lookup', () => {
  const rows = table([0, 'F'], [50, 'D'], [70, 'C'], [90, 'A']);
  assert.equal(call('vlookup', 75, rows, 2), 'C');
  assert.equal(call('vlookup', 90, rows, 2), 'A');
  assert.equal(call('vlookup', 1000, rows, 2), 'A');
  assert.throws(() => call('vlookup', 75, rows, 2, false));
  assert.equal(call('vlookup', 70, rows, 2, false), 'C');
  assert.throws(() => call('vlookup', -1, rows, 2));
  assert.throws(() => call('vlookup', 70, rows, 3, false));
});

test('Match honours match_type', () => {
  const sorted = column(10, 20, 30, 40);
  assert.equal(call('match', 25, sorted), 2);
  assert.equal(call('match', 25, sorted, 1), 2);
  assert.throws(() => call('match', 25, sorted, 0));
  assert.equal(call('match', 20, sorted, 0), 2);
  assert.equal(call('match', 25, column(40, 30, 20, 10), -1), 2);
});

test('Max and Min handle very large lists without overflowing the stack', () => {
  const big = new VbaArray([{ lb: 1, ub: 200000 }]);
  big.data = Array.from({ length: 200000 }, (_, index) => index);
  assert.equal(call('max', big), 199999);
  assert.equal(call('min', big), 0);
  assert.equal(call('max', column('a')), 0);
});

test('shiftFormula leaves sheet names and quoted text alone', () => {
  assert.equal(shiftFormula('=Sheet1!A1+B2', 1, 0), '=Sheet1!A2+B3');
  assert.equal(shiftFormula("='Bảng 1'!$A1+\"A1\"", 0, 1), "='Bảng 1'!$A1+\"A1\"");
  assert.equal(shiftFormula('=SUM(A1:B2)*LOG10(C3)', 1, 1), '=SUM(B2:C3)*LOG10(D4)');
  assert.equal(shiftFormula('A1+1', 1, 0), 'A2+1');
});
