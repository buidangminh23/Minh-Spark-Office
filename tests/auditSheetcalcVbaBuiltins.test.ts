import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VbaInterpreter, type VbaHost } from '../src/editors/sheet/vba/vbaInterpreter';
import { VbaObject } from '../src/editors/sheet/vba/vbaRuntime';

class App extends VbaObject {
  readonly typeName = 'Application';
  hasGlobal() {
    return false;
  }
}

function run(body: string): string[] {
  const out: string[] = [];
  const host: VbaHost = {
    application: new App(),
    msgBox: () => 1,
    inputBox: () => '',
    print: (text) => out.push(text),
    evaluateBracket: () => undefined,
    createObject: () => null,
  };
  try {
    new VbaInterpreter([{ name: 'M', code: `Sub Main()\n${body}\nEnd Sub` }], host).run('Main');
  } catch (error) {
    out.push(`ERR ${(error as { number?: number }).number} ${(error as Error).message}`);
  }
  return out;
}

test('Round near a half is not treated as a tie', () => {
  assert.deepEqual(run('Debug.Print Round(2.5000000001): Debug.Print Round(0.5000000001): Debug.Print Round(2.5): Debug.Print Round(3.5): Debug.Print Round(2.675, 2)'), ['3', '1', '2', '4', '2.68']);
});

test('IsNumeric and CDbl reject JS-only numeric literals', () => {
  assert.deepEqual(run('Debug.Print IsNumeric("0x10"): Debug.Print IsNumeric("0b11"): Debug.Print IsNumeric("1e3"): Debug.Print IsNumeric("&H1F"): Debug.Print IsNumeric("12,5x")'), ['False', 'False', 'True', 'True', 'False']);
  assert.match(run('Debug.Print CDbl("0b11")').join('|'), /ERR 13/);
});

test('Val understands &H and &O prefixes', () => {
  assert.deepEqual(run('Debug.Print Val("&H1F"): Debug.Print Val("&O17"): Debug.Print Val("12abc")'), ['31', '15', '12']);
});

test('InStr with an empty needle returns the start position', () => {
  assert.deepEqual(run('Debug.Print InStr("", ""): Debug.Print InStr(4, "abc", ""): Debug.Print InStr("abc", "")'), ['0', '0', '1']);
});

test('DateAdd clamps the day to the end of the target month', () => {
  assert.deepEqual(
    run('Debug.Print Format(DateAdd("m", 1, DateSerial(2024, 1, 31)), "dd/mm/yyyy"): Debug.Print Format(DateAdd("yyyy", 1, DateSerial(2024, 2, 29)), "dd/mm/yyyy"): Debug.Print Format(DateAdd("m", -1, DateSerial(2024, 3, 31)), "dd/mm/yyyy"): Debug.Print Format(DateAdd("q", 1, DateSerial(2024, 11, 30)), "dd/mm/yyyy")'),
    ['29/02/2024', '28/02/2025', '29/02/2024', '28/02/2025']
  );
});

test('DateSerial maps two-digit years like VBA', () => {
  assert.deepEqual(run('Debug.Print Year(DateSerial(24, 5, 1)): Debug.Print Year(DateSerial(30, 5, 1)): Debug.Print Year(DateSerial(99, 5, 1)): Debug.Print Format(DateSerial(2024, 14, 1), "dd/mm/yyyy")'), ['2024', '1930', '1999', '01/02/2025']);
});

test('date strings use day first and are validated', () => {
  assert.deepEqual(run('Debug.Print IsDate("31/02/2024"): Debug.Print IsDate("13/13/2024"): Debug.Print IsDate("31/01/2024")'), ['False', 'False', 'True']);
  assert.deepEqual(run('Dim d As Date: d = DateSerial(2024, 6, 5): Debug.Print Format(DateValue(CStr(d)), "dd/mm/yyyy"): Debug.Print Format(CDate("25/12/2024"), "dd/mm/yyyy"): Debug.Print Format(#6/5/2024#, "dd/mm/yyyy")'), ['05/06/2024', '25/12/2024', '05/06/2024']);
});

test('DateDiff counts crossed boundaries for h, n, s and ww', () => {
  assert.deepEqual(
    run('Debug.Print DateDiff("h", #1/1/2024 10:59:00 AM#, #1/1/2024 11:01:00 AM#): Debug.Print DateDiff("n", #1/1/2024 10:00:59 AM#, #1/1/2024 10:01:01 AM#): Debug.Print DateDiff("ww", #3/2/2024#, #3/4/2024#): Debug.Print DateDiff("w", #3/2/2024#, #3/4/2024#)'),
    ['1', '1', '1', '0']
  );
});

test('DatePart supports day of year and week of year', () => {
  assert.deepEqual(run('Debug.Print DatePart("y", DateSerial(2024, 3, 1)): Debug.Print DatePart("ww", DateSerial(2024, 1, 1)): Debug.Print DatePart("ww", DateSerial(2024, 1, 7))'), ['61', '1', '2']);
});

test('Format rounds on the decimal value and puts the sign first', () => {
  assert.deepEqual(run('Debug.Print Format(1.005, "0.00"): Debug.Print Format(2.675, "0.00"): Debug.Print Format(-1234, "$#,##0"): Debug.Print Format(0, "#"): Debug.Print Format(0.125, "0.0%")'), ['1.01', '2.68', '-$1,234', '', '12.5%']);
});

test('Format date patterns keep quoted literals', () => {
  assert.deepEqual(run('Debug.Print Format(DateSerial(2024, 1, 5), """Ngày"" dd ""tháng"" mm"): Debug.Print Format(DateSerial(2024, 1, 5), "dd\\/mm")'), ['Ngày 05 tháng 01', '05/01']);
});
