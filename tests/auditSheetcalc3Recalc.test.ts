import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { LocaleType, Univer, UniverInstanceType } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import { SetFormulaCalculationStartMutation, UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import { UniverSheetsNumfmtPlugin } from '@univerjs/sheets-numfmt';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import '@univerjs/sheets-numfmt/facade';
import { emptyWorkbook } from '../src/lib/workbookBasics';
import { VbaSession, createExcelHost } from '../src/editors/sheet/vba/runVba';
import { VbaInterpreter } from '../src/editors/sheet/vba/vbaInterpreter';

const engines: Univer[] = [];
after(() => {
  engines.forEach((engine) => engine.dispose());
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function openWorkbook(rows: Array<Array<string | number | null>> = []) {
  const engine = new Univer({ locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: {} as never } });
  engines.push(engine);
  for (const plugin of [UniverFormulaEnginePlugin, UniverSheetsPlugin, UniverSheetsFormulaPlugin, UniverSheetsNumfmtPlugin]) engine.registerPlugin(plugin as never);
  const data = structuredClone(emptyWorkbook('t')) as any;
  const sheet = data.sheets[data.sheetOrder[0]];
  sheet.rowCount = 6000;
  sheet.columnCount = 20;
  sheet.cellData = Object.fromEntries(
    rows.map((row, r) => [
      r,
      Object.fromEntries(row.flatMap((value, c): Array<[number, unknown]> => (value === null ? [] : [[c, typeof value === 'string' && value.startsWith('=') ? { f: value } : { v: value, t: typeof value === 'number' ? 2 : 1 }]]))),
    ]),
  );
  const api = FUniver.newAPI(engine) as any;
  engine.createUnit(UniverInstanceType.UNIVER_SHEET, data);
  return api;
}

function session(api: unknown, code: string, events: Record<string, unknown> = {}) {
  const out: string[] = [];
  const project = { codePage: 1252, modules: [{ name: 'M', kind: 'standard', code }] };
  const vba = new VbaSession(project as never, api, {
    print: (text: string) => out.push(text),
    msgBox: (prompt: string) => {
      out.push(`MSG ${prompt}`);
      return 1;
    },
    inputBox: () => '',
    statusBar: () => undefined,
    save: () => undefined,
    report: (error: string) => out.push(`REPORT ${error}`),
    ...events,
  } as never);
  return { vba, out };
}

async function run(rows: Array<Array<string | number | null>>, body: string, more = ''): Promise<string[]> {
  const { vba, out } = session(openWorkbook(rows), `Sub Main()\n${body}\nEnd Sub\n${more}`);
  const result = await vba.run('Main');
  if (!result.ok) out.push(`ERR ${result.error}`);
  vba.dispose();
  return out;
}

const check = (name: string, rows: Array<Array<string | number | null>>, body: string, expected: string[], more?: string) => test(name, async () => assert.deepEqual(await run(rows, body, more), expected));

check('a formula written by the macro is readable in the next statement', [], `Range("A7").Value = "=1+2"
Debug.Print Range("A7").Value
Range("A8").Formula = "=A7*10"
Debug.Print Range("A8").Value2 & " " & Range("A8").Text`, ['3', '30 30']);

check('changing an input updates its dependents before they are read', [[1, '=A1*2', '=B1+1']], `Dim i
For i = 5 To 7
Range("A1").Value = i
Debug.Print Range("B1").Value + Range("C1").Value
Next`, ['21', '25', '29']);

check('array reads, WorksheetFunction, Evaluate and For Each see fresh values', [], `Dim v, c, s
Range("A1:A3").Formula = "=ROW()*2"
v = Range("A1:A3").Value
Debug.Print v(1, 1) & v(2, 1) & v(3, 1)
Range("A1").Value = 100
Range("B1").Formula = "=SUM(A1:A3)"
Debug.Print WorksheetFunction.Sum(Range("B1"), 1)
Range("A1").Value = 200
Debug.Print [B1]
Range("A1").Value = 300
Debug.Print Evaluate("B1")
Range("A1").Value = 400
For Each c In Range("A1:B1"): s = s & c.Value & ";": Next
Debug.Print s
Range("A1").Value = 500
Debug.Print Application.WorksheetFunction.VLookup(500, Range("A1:B3"), 2, False)`, ['246', '111', '210', '310', '400;410;', '510']);

check('a wait inside a function called from an expression keeps its state and side effects happen once', [[1, '=A1*2']], `Dim x
x = 1
Debug.Print Bump(x) + Range("B1").Value + Bump(x)
Debug.Print x`, ['in 2', 'in 3', '14', '3'], `Function Bump(ByRef n)
n = n + 1
Range("A1").Value = n
Debug.Print "in " & n
Bump = Range("B1").Value
End Function`);

check('functions called without parentheses run once per occurrence', [[1, '=A1*2']], `Debug.Print Tick + Tick + Range("B1").Value
Debug.Print Range("A1").Value`, ['12', '3'], `Function Tick()
Range("A1").Value = Range("A1").Value + 1
Tick = Range("B1").Value - 2
End Function`);

check('conditions, Do, Select Case, With and For bounds wait too', [[0, '=A1*2']], `Range("A1").Value = 1
If Range("B1").Value = 2 Then Debug.Print "if"
Do While Range("B1").Value < 8
Range("A1").Value = Range("A1").Value + 1
Loop
Debug.Print Range("A1").Value
Range("A1").Value = 5
Select Case Range("B1").Value
Case 10: Debug.Print "ten"
Case Else: Debug.Print "other"
End Select
Range("A1").Value = 2
Dim i, n
For i = 1 To Range("B1").Value: n = n + 1: Next
Debug.Print n
Range("A1").Value = 9
With Range("B1")
Debug.Print .Value
End With`, ['if', '4', 'ten', '4', '18']);

check('copying values, sorting and finding use calculated results', [[3], [1], [2]], `Range("B1:B3").Formula = "=10-A1"
Range("B1:B3").Copy
Range("C1").PasteSpecial xlPasteValues
Debug.Print Range("C1").Value & Range("C2").Value & Range("C3").Value
Range("A1").Value = 0
Range("A1:B3").Sort Range("B1"), xlAscending
Debug.Print Range("A1").Value & Range("A2").Value & Range("A3").Value
Range("A1").Value = 4
Debug.Print Range("B1:B3").Find(6, LookIn:=xlValues, LookAt:=xlWhole).Address`, ['798', '210', '$B$1']);

check('manual calculation keeps old results until Calculate or automatic', [[1, '=A1*2']], `Debug.Print Range("B1").Value
Application.Calculation = xlCalculationManual
Range("A1").Value = 5
Debug.Print Range("B1").Value
Application.Calculate
Debug.Print Range("B1").Value
Range("A1").Value = 6
Debug.Print Range("B1").Value
Range("B1").Calculate
Debug.Print Range("B1").Value
Range("A1").Value = 7
Application.Calculation = xlCalculationAutomatic
Debug.Print Range("B1").Value`, ['2', '2', '10', '10', '12', '14']);

check('calculation errors reach On Error and the loop continues', [[0, '=1/A1']], `Dim i, t
On Error Resume Next
For i = 0 To 2
Range("A1").Value = i
t = 0
t = Range("B1").Value * 2
Debug.Print t & " " & Err.Number
Err.Clear
Next`, ['0 13', '2 0', '1 0']);

check('spilled results are visible to the macro', [], `Range("F1").Formula = "=SEQUENCE(3)"
Debug.Print Range("F2").Value & Range("F3").Text & WorksheetFunction.Sum(Range("F1:F3"))
Debug.Print Range("F1").End(xlDown).Row & " " & Range("F1").CurrentRegion.Address`, ['236', '3 $F$1:$F$3']);

test('a loop of writes calculates once at most, and only when a result is read', async () => {
  const api = openWorkbook([[1]]);
  await wait(200);
  const { vba, out } = session(api, `Sub Main()
Dim i
Range("B1").Formula = "=SUM(A1:A3000)"
For i = 1 To 3000: Cells(i, 1).Value = 1: Next
Debug.Print Range("B1").Value
End Sub`);
  await wait(100);
  let starts = 0;
  api.addEvent(api.Event.CommandExecuted, (command: { id: string }) => {
    if (command.id === SetFormulaCalculationStartMutation.id) starts += 1;
  });
  assert.deepEqual(await vba.run('Main'), { ok: true });
  assert.deepEqual(out, ['3000']);
  assert.equal(starts, 1);
});

test('reading plain cells after a write does not wait for a calculation', async () => {
  const api = openWorkbook([[1, '=A1*2', 7]]);
  await wait(200);
  const { vba, out } = session(api, `Sub Main()
Dim i, s
For i = 1 To 2000: Range("A1").Value = i: s = s + Range("A1").Value + Range("C1").Value: Next
Debug.Print s
End Sub`);
  let starts = 0;
  api.addEvent(api.Event.CommandExecuted, (command: { id: string }) => {
    if (command.id === SetFormulaCalculationStartMutation.id) starts += 1;
  });
  await vba.run('Main');
  assert.deepEqual(out, ['2015000']);
  assert.equal(starts, 0);
});

test('a synchronous run reports the missing calculation instead of a stale value', () => {
  const api = openWorkbook([]);
  const host = createExcelHost(api, { print: () => undefined, msgBox: () => 1, inputBox: () => '', statusBar: () => undefined, save: () => undefined });
  assert.throws(() => new VbaInterpreter([{ name: 'M', code: 'Sub Main()\nRange("A1").Formula = "=1+1"\nDebug.Print Range("A1").Value\nEnd Sub' }], host).run('Main'), { number: 1004 });
});

test('a slice stays open while the macro waits for a calculation', async () => {
  let open = 0;
  let slices = 0;
  const api = openWorkbook([[1, '=A1*2']]);
  const { vba, out } = session(api, `Sub Main()
Dim i
For i = 1 To 5: Range("A1").Value = i: Debug.Print Range("B1").Value: Next
End Sub`, {
    beginSlice: () => {
      open += 1;
      slices += 1;
    },
    endSlice: () => (open -= 1),
  });
  const running = vba.run('Main');
  assert.equal(open, 1);
  await running;
  assert.equal(open, 0);
  assert.equal(slices, 1);
  assert.deepEqual(out, ['2', '4', '6', '8', '10']);
});

test('reading formulas the macro does not feed never starts another calculation', async () => {
  const rows = Array.from({ length: 200 }, (_, i) => [i + 1, 2, null, `=A${i + 1}*B${i + 1}`]);
  const api = openWorkbook([...rows, [null, null, null, null, null, '=SUM(F1:F200)']] as never);
  await wait(300);
  let passes = 0;
  api.addEvent(api.Event.CommandExecuted, (command: { id: string }) => (passes += Number(command.id === SetFormulaCalculationStartMutation.id)));
  const { vba, out } = session(api, 'Sub Main()\nDim i As Long\nFor i = 1 To 200\nCells(i, 6).Value = Cells(i, 4).Value * 2\nNext\nCells(1, 1).Value = 10\nDebug.Print Cells(1, 4).Value; Cells(201, 6).Value; Cells(200, 6).Value\nEnd Sub');
  const result = await vba.run('Main');
  vba.dispose();
  assert.equal(result.ok, true);
  assert.match(out.join(' '), /20\s+80400\s+800/);
  assert.ok(passes <= 6, `${passes} calculations`);
});
