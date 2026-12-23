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
import { createExcelHost } from '../src/editors/sheet/vba/runVba';
import { VbaInterpreter } from '../src/editors/sheet/vba/vbaInterpreter';

const engines: Univer[] = [];
after(() => {
  engines.forEach((engine) => engine.dispose());
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
});

type Cell = string | number | boolean | null | Record<string, unknown>;

async function run(rows: Cell[][], body: string, size = { rows: 100, columns: 20 }): Promise<string[]> {
  const engine = new Univer({ locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: {} as never } });
  engines.push(engine);
  for (const plugin of [UniverFormulaEnginePlugin, UniverSheetsPlugin, UniverSheetsFormulaPlugin, UniverSheetsNumfmtPlugin]) engine.registerPlugin(plugin as never);
  const data = structuredClone(emptyWorkbook('t')) as any;
  const sheet = data.sheets[data.sheetOrder[0]];
  sheet.rowCount = size.rows;
  sheet.columnCount = size.columns;
  sheet.cellData = Object.fromEntries(
    rows.map((row, r) => [
      r,
      Object.fromEntries(row.flatMap((value, c): Array<[number, unknown]> => (value === null ? [] : [[c, typeof value === 'object' ? value : { v: value, t: typeof value === 'number' ? 2 : 1 }]]))),
    ]),
  );
  const api = FUniver.newAPI(engine);
  engine.createUnit(UniverInstanceType.UNIVER_SHEET, data);
  const out: string[] = [];
  const host = createExcelHost(api, { print: (text) => out.push(text), msgBox: () => 1, inputBox: () => '', statusBar: () => undefined, save: () => undefined });
  const dump = `Sub Dump(address)
Dim c, s
For Each c In Range(address)
If c.HasFormula Then s = s & c.Formula & ";" Else If IsError(c.Value) Then s = s & "!;" Else s = s & c.Value2 & ";"
Next
Debug.Print s
End Sub
`;
  try {
    await new VbaInterpreter([{ name: 'M', code: `${dump}Sub Main()\n${body}\nEnd Sub` }], host).runAsync('Main');
  } catch (error) {
    out.push(`ERR ${(error as { number?: number }).number} ${(error as Error).message}`);
  }
  return out;
}

const check = (name: string, rows: Cell[][], body: string, expected: string[], size?: { rows: number; columns: number }) => test(name, async () => assert.deepEqual(await run(rows, body, size), expected));

check('Cut then Paste moves the cells and clears the source', [[1, 2], [3, 4]], `Range("A1:B1").Cut
Range("D1").Select
ActiveSheet.Paste
Dump "A1:E2"`, [';;;1;2;3;4;;;;']);
check('Cut keeps its formulas pointing at the same cells', [[1, { f: '=A1*2', v: 2, t: 2 }]], `Range("B1").Cut Destination:=Range("D3")
Dump "A1:B1": Dump "D3"`, ['1;;', '=A1*2;']);
check('Cut to an overlapping destination keeps the data', [[1], [2], [3]], `Range("A1:A3").Cut Range("A2")
Dump "A1:A4"`, [';1;2;3;']);
check('Copy then Paste keeps the source', [[1]], `Range("A1").Copy
Range("B1").Select
ActiveSheet.Paste
ActiveSheet.Paste Range("C1")
Dump "A1:C1"`, ['1;1;1;']);
check('Copy shifts relative formulas and fills a larger destination', [[1, { f: '=A1*$A$1', v: 1, t: 2 }], [2], [3]], `Range("B1").Copy Range("B2:B3")
Dump "B1:B3"`, ['=A1*$A$1;=A2*$A$1;=A3*$A$1;']);
check('Copying a blank cell clears the destination', [[1, null, 3]], `Range("A1:B1").Copy Range("B1")
Dump "A1:C1"`, ['1;1;;']);
check('PasteSpecial values and transpose', [[1, 2, { f: '=A1+B1', v: 3, t: 2 }]], `Range("A1:C1").Copy
Range("A3").PasteSpecial Paste:=xlPasteValues, Transpose:=True
Dump "A3:A5"`, ['1;2;3;']);

const table: Cell[][] = [['Tên', 'Số'], ['Bình', 3], ['An', 1], ['Đức', 2], ['Cường', 1]];
check('Sort on a single cell expands to the current region', table, `Range("A1").Sort Key1:=Range("B1"), Order1:=xlDescending, Header:=xlYes
Dump "A1:B5"`, ['Tên;Số;Bình;3;Đức;2;An;1;Cường;1;']);
check('Sort uses the second key, positional Header and Vietnamese order', table, `Range("A1:B5").Sort Range("B1"), xlAscending, Range("A1"), , xlDescending, , , xlYes
Dump "A2:B5"
Range("A1:B5").Sort Key1:="A1", Header:=xlYes
Dump "A2:A5"`, ['Cường;1;An;1;Đức;2;Bình;3;', 'An;Bình;Cường;Đức;']);
check('Sort moves blanks last without leaving stale values and shifts row formulas', [[3, { f: '=A1*10', v: 30, t: 2 }], [null, 'x'], [1, { f: '=A3*10', v: 10, t: 2 }]], `Range("A1:B3").Sort Range("A1"), xlDescending
Dump "A1:B3"
Range("A1:B3").Sort Range("A1")
Dump "A1:B3"`, ['3;=A1*10;1;=A2*10;;x;', '1;=A1*10;3;=A2*10;;x;']);

check('Union touches only its own areas', [[1, 2, 3], [4, 5, 6], [7, 8, 9]], `Dim u
Set u = Union(Range("A1"), Range("C3"))
Debug.Print u.Address & " " & u.Count & " " & u.Areas.Count
u.Value = 0
Dump "A1:C3"
Range("A2,C2").ClearContents
Dump "A2:C2"
Debug.Print WorksheetFunction.Sum(Range("B1,B3"))
Dim c, s
For Each c In Range("B1,B3"): s = s & c.Value: Next
Debug.Print s`, ['$A$1,$C$3 2 2', '0;2;3;4;5;6;7;8;0;', ';5;;', '10', '28']);
check('deleting a Union of rows deletes exactly those rows', [[1], [2], [3], [4], [5]], `Dim u, i
For i = 1 To 5 Step 2
If u Is Nothing Then Set u = Rows(i) Else Set u = Union(u, Rows(i))
Next
u.Delete
Dump "A1:A3"`.replace('Dim u, i', 'Dim u As Range, i'), ['2;4;;']);
check('Intersect of several areas', [[1]], `Debug.Print Intersect(Range("A1:C3"), Range("B2:D4,A1")).Address
Debug.Print Intersect(Range("A1"), Range("B1")) Is Nothing`, ['$B$2:$C$3,$A$1', 'True']);
test('formatting a Union formats every area only', async () => {
  assert.deepEqual(await run([[1, 2, 3]], `Range("A1,C1").Font.Bold = True
Range("A1,C1").Interior.Color = vbRed
Debug.Print Range("A1").Font.Bold & Range("B1").Font.Bold & Range("C1").Font.Bold
Debug.Print Range("B1").Interior.Color = vbRed
Debug.Print Range("C1").Interior.Color = vbRed`), ['TrueFalseTrue', 'False', 'True']);
});

test('CurrentRegion covers more than 5000 rows quickly', async () => {
  const started = Date.now();
  const out = await run(Array.from({ length: 12000 }, (_, i) => [i, i, i]), 'Debug.Print Range("B2").CurrentRegion.Address', { rows: 13000, columns: 20 });
  assert.deepEqual(out, ['$A$1:$C$12000']);
  assert.ok(Date.now() - started < 5000);
});

check('Find supports wildcards, direction, After and FindNext', [['ab', 'x'], ['abc', 'AB'], [null, 'q*']], `Debug.Print Cells.Find("*", SearchDirection:=xlPrevious).Address
Debug.Print Range("A1:B3").Find("ab").Address
Debug.Print Range("A1:B3").Find("ab", LookAt:=xlWhole, MatchCase:=True).Address
Debug.Print Range("A1:B3").Find("q~*").Address
Dim c
Set c = Range("A1:B3").Find("AB", , xlValues, xlWhole, xlByRows, xlNext, True)
Debug.Print c.Address
Set c = Range("A1:B3").Find("ab")
Set c = Range("A1:B3").FindNext(c)
Debug.Print c.Address
Debug.Print Range("A1:B3").Find("zz") Is Nothing`, ['$B$3', '$A$2', '$A$1', '$B$3', '$B$2', '$B$2', 'True']);

check('Error cells are error values', [['#N/A', '#DIV/0!', 5]], `Debug.Print IsError(Range("A1").Value) & IsError(Range("A1")) & IsError(Range("C1").Value)
Debug.Print CStr(Range("A1").Value) & " " & (Range("B1").Value = CVErr(xlErrDiv0))
Range("D1").Value = Range("A1").Value
Range("E1").Value = CVErr(xlErrRef)
Debug.Print Range("D1").Text & Range("E1").Text
On Error Resume Next
Dim x: x = Range("A1").Value + 1
Debug.Print Err.Number: Err.Clear
x = WorksheetFunction.Sum(Range("A1:C1"))
Debug.Print Err.Number
Debug.Print IsError(Application.Sum(Range("A1:C1")))
Debug.Print WorksheetFunction.Count(Range("A1:C1")) & WorksheetFunction.CountIf(Range("A1:C1"), "#N/A")`, ['TrueTrueFalse', 'Error 2042 True', '#N/A#REF!', '13', '1004', 'True', '11']);
check('Application.Match and VLookup return an error value when nothing matches', [['Mã', 'x'], [10, 'a'], [20, 'b'], ['Bút chì', 'c']], `Dim m
m = Application.Match(99, Range("A1:A4"), 0)
Debug.Print IsError(m)
Debug.Print IsError(Application.VLookup("zz", Range("A1:B4"), 2, False))
Debug.Print Application.Match(20, Range("A1:A4"), 0)
Debug.Print WorksheetFunction.Match(15, Range("A1:A4"))
Debug.Print WorksheetFunction.VLookup(25, Range("A1:B4"), 2)
Debug.Print WorksheetFunction.VLookup("bút*", Range("A1:B4"), 2, False)
On Error Resume Next
m = WorksheetFunction.Match(99, Range("A1:A4"), 0)
Debug.Print Err.Number`, ['True', 'True', '3', '2', 'b', 'c', '1004']);
check('CountIf wildcards after an operator', [['abc'], ['xbz'], ['q'], [5], [null]], `Debug.Print WorksheetFunction.CountIf(Range("A1:A5"), "=*b*") & WorksheetFunction.CountIf(Range("A1:A5"), "<>*b*") & WorksheetFunction.CountIf(Range("A1:A5"), "?") & WorksheetFunction.CountIf(Range("A1:A5"), "5")`, ['2311']);
check('Index returns whole rows, columns and vector items', [[1, 2], [3, 4]], `Debug.Print WorksheetFunction.Sum(WorksheetFunction.Index(Range("A1:B2"), 2, 0)) & " " & WorksheetFunction.Sum(WorksheetFunction.Index(Range("A1:B2"), 0, 2)) & " " & WorksheetFunction.Index(Range("A2:B2"), 2)
Debug.Print WorksheetFunction.Ceiling(5, 0)
Debug.Print WorksheetFunction.Max(DateSerial(2024, 1, 2), DateSerial(2024, 1, 1)) = CLng(DateSerial(2024, 1, 2))`, ['7 6 4', '0', 'True']);

check('numbers with a display format read as numbers', [[{ v: 1234567.5, t: 2, s: { n: { pattern: '#,##0' } } }, { v: 0.25, t: 2, s: { n: { pattern: '0%' } } }]], `Debug.Print TypeName(Range("A1").Value) & " " & Range("A1").Value + 1 & " " & Range("B1").Value
Range("A1:B1").Copy Range("A2")
Debug.Print Range("A2").Value2 & " " & Range("A2").NumberFormat & " " & Range("A2").Text`, ['Double 1234568.5 0.25', '1234567.5 #,##0 1.234.568']);

const dated: Cell = { v: 45366, t: 2, s: { n: { pattern: 'dd/mm/yyyy' } } };
check('Value of a date cell is a Date and Value2 is its serial', [[dated, 5]], `Debug.Print TypeName(Range("A1").Value) & " " & Range("A1").Value & " " & Range("A1").Value2
Debug.Print IsDate(Range("A1").Value) & IsDate(Range("B1").Value)
Dim v: v = Range("A1:B1").Value
Debug.Print v(1, 1) & " " & v(1, 2) & " " & Month(v(1, 1))
Debug.Print Range("A1").Value + 1
Debug.Print WorksheetFunction.Sum(Range("A1:B1"))`, ['Date 15/03/2024 45366', 'TrueFalse', '15/03/2024 5 3', '16/03/2024', '45371']);
check('writing a Date keeps an existing date format', [[{ v: 1, t: 2, s: { n: { pattern: 'yyyy-mm-dd' } } }]], `Range("A1").Value = DateSerial(2024, 3, 15)
Range("B1").Value = DateSerial(2024, 3, 15)
Range("C1:D1").Value = Array(DateSerial(2024, 3, 15), 7)
Debug.Print Range("A1").NumberFormat & " " & Range("B1").NumberFormat & " " & Range("C1").NumberFormat & " " & Range("D1").NumberFormat`, ['yyyy-mm-dd dd/mm/yyyy dd/mm/yyyy General']);
check('booleans keep their type in a cell', [], `Range("A1").Value = True
Range("B1:C1").Value = Array(False, "x")
Debug.Print TypeName(Range("A1").Value) & Range("A1").Value & Range("B1").Value
If Range("A1").Value = True Then Debug.Print "ok"`, ['BooleanTrueFalse', 'ok']);

check('an array smaller than the target fills the rest with #N/A', [], `Range("A1:C1").Value = Array(1, 2)
Range("A2:B3").Value = Array(7, 8)
Dump "A1:C1": Dump "A2:B3"`, ['1;2;!;', '7;8;7;8;']);

check('AutoFill continues a series', [[1, 5, dated], [3]], `Range("A1:A2").AutoFill Range("A1:A4")
Range("B1").AutoFill Range("B1:B3")
Range("C1").AutoFill Range("C1:C3")
Range("D1").Value = "Tổ 1"
Range("D1").AutoFill Range("D1:D3")
Range("E1").Value = 1
Range("E1").AutoFill Range("E1:E3"), xlFillSeries
Dump "A1:A4": Dump "B1:B3": Dump "C1:C3": Dump "D1:D3": Dump "E1:E3"`, ['1;3;5;7;', '5;5;5;', '45366;45367;45368;', 'Tổ 1;Tổ 2;Tổ 3;', '1;2;3;']);
check('Cells with a column letter is relative to its range', [], `Debug.Print Range("C5:F9").Cells(2, "B").Address`, ['$D$6']);
check('Hidden and MergeArea read the right cells', [[1]], `Columns(2).Hidden = True
Debug.Print Columns(2).Hidden & Columns(1).Hidden & Rows(1).Hidden
Range("C3:D4").Merge
Debug.Print Range("D4").MergeArea.Address & Range("A1").MergeArea.Address`, ['TrueFalseFalse', '$C$3:$D$4$A$1']);
check('Worksheet functions reachable through Application', [[3], [1], [2]], `Debug.Print Application.Large(Range("A1:A3"), 1) & Application.Median(Range("A1:A3")) & Application.Trim("  a  b ")
Application.AskToUpdateLinks = False
Debug.Print Application.AskToUpdateLinks`, ['32a b', 'False']);
check('a leading apostrophe writes text without the apostrophe', [], `Range("A1").Value = "'0123"
Range("B1:C1").Value = Array("'007", "7")
Debug.Print TypeName(Range("A1").Value) & Range("A1").Value & " " & TypeName(Range("B1").Value) & Range("B1").Value & " " & TypeName(Range("C1").Value) & " " & Range("A1").Text
Range("A1").Copy Range("A2")
Debug.Print Range("A2").Value`, ['String0123 String007 Long 0123', '0123']);
check('Copy and Cut carry merged cells', [['T', null, null, 'x']], `Range("A1:C1").Merge
Range("A1:D1").Copy Range("A3")
Debug.Print Range("A3").MergeArea.Address & Range("A3").Value & Range("D3").Value
Range("A1:D1").Cut Range("A5")
Debug.Print Range("A5").MergeArea.Address & Range("A5").Value & Range("A1").MergeArea.Address & IsEmpty(Range("A1").Value)`, ['$A$3:$C$3Tx', '$A$5:$C$5T$A$1True']);
check('an error in an If condition under Resume Next enters the branch', [[1]], `On Error Resume Next
If Worksheets("nope") Is Nothing Then Debug.Print "add sheet"
On Error GoTo 0
If Worksheets(1) Is Nothing Then Debug.Print "wrong"`, ['add sheet']);
