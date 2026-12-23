import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { LocaleType, Univer, UniverInstanceType } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import { UniverSheetsNumfmtPlugin } from '@univerjs/sheets-numfmt';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import '@univerjs/sheets-numfmt/facade';
import { emptyWorkbook } from '../src/lib/workbookBasics';
import { VbaSession } from '../src/editors/sheet/vba/runVba';
import { CalculationGate } from '../src/editors/sheet/vba/vbaCalculation';
import { editedValueBox } from '../src/editors/sheet/vba/vbaEvents';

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

const FORM = {
  name: 'F',
  caption: 'F',
  width: 200,
  height: 100,
  controls: [{ name: 'txt', type: 'TextBox', left: 0, top: 0, width: 60, height: 18, visible: true, enabled: true, tabIndex: 0 }],
};

function open(rows: Array<Array<string | number | null>>, modules: Record<string, string>, project: Record<string, unknown> = {}) {
  const api = openWorkbook(rows);
  const out: string[] = [];
  const sheetName = api.getActiveWorkbook().getActiveSheet().getSheetName();
  const vba = new VbaSession(
    {
      codePage: 1252,
      modules: Object.entries(modules).map(([name, code]) => ({ name, code, kind: name === 'F' ? 'form' : name === 'Doc' ? 'document' : 'standard' })),
      sheetCodeNames: { [sheetName]: 'Doc' },
      ...project,
    } as never,
    api,
    { print: (text: string) => out.push(text), msgBox: () => 1, inputBox: () => '', statusBar: () => undefined, save: () => undefined, report: (error: string) => out.push(`REPORT ${error}`) } as never,
  );
  return { api, vba, out };
}

test('Application.Run and module-qualified calls wait for the calculation and run once', async () => {
  const { vba, out } = open([[1, '=A1*2']], {
    M: `Sub Main()
Application.Run "Bump", 5
Debug.Print Application.Run("N.Twice", 7) + N.Twice(8)
N.Show
End Sub
Sub Bump(v)
Range("A1").Value = v
Debug.Print Range("B1").Value
End Sub`,
    N: `Function Twice(v)
Debug.Print "in " & v
Range("A1").Value = v
Twice = Range("B1").Value
End Function
Sub Show()
Debug.Print "end " & Range("B1").Value
End Sub`,
  });
  assert.deepEqual(await vba.run('M.Main'), { ok: true });
  assert.deepEqual(out, ['10', 'in 7', 'in 8', '30', 'end 16']);
});

test('Property Get and Property Let wait in the middle of an assignment', async () => {
  const { vba, out } = open([[1, '=A1*2']], {
    M: `Private kept
Property Get Total()
Range("A1").Value = Range("A1").Value + 1
Total = Range("B1").Value
End Property
Property Let Total(v)
Range("A1").Value = v
kept = Range("B1").Value
End Property
Sub Main()
Debug.Print Total
Total = 10
Debug.Print kept
End Sub`,
  });
  assert.deepEqual(await vba.run('M.Main'), { ok: true });
  assert.deepEqual(out, ['4', '20']);
});

test('a Worksheet_Change handler that reads formulas finishes before the macro continues', async () => {
  const { api, vba, out } = open([[1, '=A1*2']], {
    M: `Sub Main()
Range("A1").Value = 6
Debug.Print "after"
End Sub`,
    Doc: `Private Sub Worksheet_Change(ByVal Target As Range)
If Target.Address = "$A$1" Then Debug.Print "changed " & Range("B1").Value
End Sub`,
  });
  const sheetId = api.getActiveWorkbook().getActiveSheet().getSheetId();
  api.addEvent(api.Event.CommandExecuted, (command: any) => {
    const box = command.id === 'sheet.mutation.set-range-values' ? editedValueBox(command.params) : null;
    if (box) void vba.sheetChange(sheetId, box);
  });
  assert.deepEqual(await vba.run('M.Main'), { ok: true });
  await wait(60);
  assert.deepEqual(out, ['changed 12', 'after']);
});

test('formula results do not count as an edit for Worksheet_Change', () => {
  const cellValue = { 0: { 1: { v: 4 } } };
  assert.equal(editedValueBox({ cellValue, sourceFormulaData: {} } as never), null);
  assert.deepEqual(editedValueBox({ cellValue }), { r0: 0, c0: 1, r1: 0, c1: 1 });
});

test('a UserForm started after a write shows calculated values and its handlers can wait too', async () => {
  const { vba, out } = open(
    [[1, '=A1*2']],
    {
      M: `Sub Main()
Range("A1").Value = 4
F.txt.Value = F.txt.Value & "!"
Debug.Print F.txt.Value
F.Show
Debug.Print "closed " & Range("B1").Value
End Sub`,
      F: `Private Sub UserForm_Initialize()
txt.Value = Range("B1").Value
End Sub
Private Sub UserForm_Activate()
Range("A1").Value = 9
Debug.Print "active " & Range("B1").Value
Unload Me
End Sub`,
    },
    { forms: [FORM] },
  );
  assert.deepEqual(await vba.run('M.Main'), { ok: true });
  assert.deepEqual(out, ['8!', 'active 18', 'closed 18']);
});

test('a calculation that never finishes ends in a clear error', async () => {
  const api = openWorkbook([[1, '=A1*2']]);
  const gate = new CalculationGate(api, undefined, 120);
  (gate as unknown as { settle(): void }).settle = () => undefined;
  let suspend: { wait: Promise<unknown> } | null = null;
  try {
    gate.require();
  } catch (error) {
    suspend = error as { wait: Promise<unknown> };
  }
  await assert.rejects(suspend!.wait, /chưa tính xong/);
  gate.dispose();
});

test('hiding rows in a loop that reads formulas stays fast', async () => {
  const rows = Array.from({ length: 400 }, (_, i) => [i, `=A${i + 1}*2`]);
  const { vba, out } = open(rows, {
    M: `Sub Main()
Dim i, n
For i = 1 To 400
If Cells(i, 2).Value > 400 Then Rows(i).Hidden = True: n = n + 1
Next
Debug.Print n
End Sub`,
  });
  const started = Date.now();
  assert.deepEqual(await vba.run('M.Main'), { ok: true });
  assert.deepEqual(out, ['199']);
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
});
