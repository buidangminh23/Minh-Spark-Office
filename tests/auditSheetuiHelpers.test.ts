import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  adjustNumberFormatDecimals,
  extractFormulaRefs,
  goalSeekConverged,
  isDirtyingCommand,
  parseUserNumber,
  quoteSheetName,
} from '../src/editors/sheet/sheetUiHelpers';

test('parseUserNumber keeps an explicit zero instead of falling back', () => {
  assert.equal(parseUserNumber('0', 100), 0);
  assert.equal(parseUserNumber('', 100), 100);
  assert.equal(parseUserNumber('abc', 7), 7);
});

test('parseUserNumber reads vi-VN decimals and thousands', () => {
  assert.equal(parseUserNumber('1,5', 0), 1.5);
  assert.equal(parseUserNumber('1.234,5', 0), 1234.5);
  assert.equal(parseUserNumber('1,234', 0), 1234);
  assert.equal(parseUserNumber(-3, 0), -3);
});

test('isDirtyingCommand ignores UI operations but keeps edits', () => {
  assert.equal(isDirtyingCommand('sheet.operation.set-scroll'), false);
  assert.equal(isDirtyingCommand('sheet.operation.set-activate-cell-edit'), false);
  assert.equal(isDirtyingCommand('sheet.operation.set-format-painter'), false);
  assert.equal(isDirtyingCommand('sheet.mutation.set-range-values'), true);
  assert.equal(isDirtyingCommand('sheet.command.insert-row'), true);
  assert.equal(isDirtyingCommand('sheet.command.set-worksheet-active'), false);
  assert.equal(isDirtyingCommand('sheet.operation.set-selections'), false);
});

test('adjustNumberFormatDecimals edits decimals in place', () => {
  assert.equal(adjustNumberFormatDecimals('0.00', 1), '0.000');
  assert.equal(adjustNumberFormatDecimals('0.00', -1), '0.0');
  assert.equal(adjustNumberFormatDecimals('0.0', -1), '0');
  assert.equal(adjustNumberFormatDecimals('$#,##0.00', -1), '$#,##0.0');
  assert.equal(adjustNumberFormatDecimals('$#,##0', 1), '$#,##0.0');
  assert.equal(adjustNumberFormatDecimals('0%', 1), '0.0%');
  assert.equal(adjustNumberFormatDecimals('#,##0 "₫"', 1), '#,##0.0 "₫"');
  assert.equal(adjustNumberFormatDecimals('#,##0', -1), '#,##0');
});

test('adjustNumberFormatDecimals leaves text and date formats alone', () => {
  assert.equal(adjustNumberFormatDecimals('@', 1), null);
  assert.equal(adjustNumberFormatDecimals('dd/mm/yyyy', 1), null);
  assert.equal(adjustNumberFormatDecimals('hh:mm:ss', -1), null);
  assert.equal(adjustNumberFormatDecimals('General', 1), '#,##0.0');
  assert.equal(adjustNumberFormatDecimals('General', -1), null);
});

test('quoteSheetName quotes names that read as cell references', () => {
  assert.equal(quoteSheetName('Sheet1'), 'Sheet1');
  assert.equal(quoteSheetName('Q1'), "'Q1'");
  assert.equal(quoteSheetName('FY2024'), "'FY2024'");
  assert.equal(quoteSheetName('R1C1'), "'R1C1'");
  assert.equal(quoteSheetName('TRUE'), "'TRUE'");
  assert.equal(quoteSheetName('Dữ liệu'), "'Dữ liệu'");
  assert.equal(quoteSheetName("O'Brien"), "'O''Brien'");
  assert.equal(quoteSheetName('Data'), 'Data');
});

test('extractFormulaRefs skips function names, strings and handles quoted sheets', () => {
  const refs = extractFormulaRefs('=LOG10(A1)+ATAN2(B2,C3)+"D4"+\'Dữ liệu\'!E5+Sheet2!F6:G7+$H$8');
  const flat = refs.map((r) => `${r.sheet ?? ''}|${r.row}|${r.column}|${r.endRow}|${r.endColumn}`);
  assert.deepEqual(flat, [
    '|0|0|0|0',
    '|1|1|1|1',
    '|2|2|2|2',
    'Dữ liệu|4|4|4|4',
    'Sheet2|5|5|6|6',
    '|7|7|7|7',
  ]);
});

test('goalSeekConverged rejects a non-solution and accepts a close one', () => {
  assert.equal(goalSeekConverged(5, 100), false);
  assert.equal(goalSeekConverged(Number.NaN, 0), false);
  assert.equal(goalSeekConverged(100.000001, 100), true);
});
