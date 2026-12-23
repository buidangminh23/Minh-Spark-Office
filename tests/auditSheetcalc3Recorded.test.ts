import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { LocaleType, Univer, UniverInstanceType } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import { UniverSheetsNumfmtPlugin } from '@univerjs/sheets-numfmt';
import { UniverSheetsFilterPlugin } from '@univerjs/sheets-filter';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import '@univerjs/sheets-numfmt/facade';
import '@univerjs/sheets-filter/facade';
import { emptyWorkbook } from '../src/lib/workbookBasics';
import { VbaSession } from '../src/editors/sheet/vba/runVba';

const engines: Univer[] = [];
after(() => {
  engines.forEach((engine) => engine.dispose());
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
});

function openWorkbook(rows: Array<Array<string | number | null>> = []) {
  const engine = new Univer({ locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: {} as never } });
  engines.push(engine);
  for (const plugin of [UniverFormulaEnginePlugin, UniverSheetsPlugin, UniverSheetsFormulaPlugin, UniverSheetsNumfmtPlugin, UniverSheetsFilterPlugin]) engine.registerPlugin(plugin as never);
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

const ROWS = [[1, 2, 't1'], [2, 4, 't2'], [3, 6, 't3'], [4, 8, 't4'], [5, 10, 't5']];

const check = (name: string, body: string, expected: string[]) =>
  test(name, async () => {
    const { vba, out } = session(openWorkbook(ROWS), `Sub Main()\n${body}\nEnd Sub`);
    assert.deepEqual(await vba.run('M.Main'), { ok: true });
    assert.deepEqual(out, expected);
  });

check('MergeCells is true for a cell inside a merged area', `Range("A7:C7").Merge
Debug.Print Range("A7").MergeCells & Range("A7:C7").MergeCells & Range("A7:D7").MergeCells
Range("A7:C7").MergeCells = False
Debug.Print Range("A7").MergeCells`, ['TrueTrueFalse', 'False']);

check('the Sort object recorded by Excel sorts rows and row formulas', `Range("D1:D5").Formula = "=A1*10"
ActiveWorkbook.Worksheets(1).Sort.SortFields.Clear
ActiveWorkbook.Worksheets(1).Sort.SortFields.Add2 Key:=Range("B1:B5"), SortOn:=xlSortOnValues, Order:=xlDescending, DataOption:=xlSortNormal
With ActiveWorkbook.Worksheets(1).Sort
.SetRange Range("A1:D5")
.Header = xlNo
.MatchCase = False
.Orientation = xlTopToBottom
.SortMethod = xlPinYin
.Apply
End With
Debug.Print Range("A1").Value & "|" & Range("D1").Value & "|" & Range("C5").Value & "|" & (Range("D1").Formula = "=A1*10")`, ['5|50|t1|True']);

check('Range.Replace edits formulas and text without touching replacement symbols', `Range("F1").Formula = "=A1+A2"
Range("F2").Value = "a.b"
Range("F3").Value = "1x"
Range("F1:F3").Replace "A2", "A3", xlPart
Debug.Print Range("F1").Value
Range("F2").Replace What:=".", Replacement:="$&", LookAt:=xlPart
Debug.Print Range("F2").Value
Range("F3").Replace "x", "", xlPart
Debug.Print TypeName(Range("F3").Value) = "String"
Range("F2").Replace "a", "", xlWhole
Debug.Print Range("F2").Value`, ['4', 'a$&b', 'False', 'a$&b']);

check('the full recorded Font block runs and keeps underline', `With Range("A1").Font
.Name = "Arial"
.Size = 14
.Underline = xlUnderlineStyleSingle
.Strikethrough = False
.Superscript = False
.Subscript = True
.OutlineFont = False
.Shadow = False
.ThemeColor = xlThemeColorAccent1
.TintAndShade = 0
.ThemeFont = xlThemeFontNone
End With
With Range("A1").Font
Debug.Print .Underline & "|" & .Strikethrough & "|" & .Superscript & "|" & .Subscript & "|" & Hex(.Color)
End With
Range("A2").Interior.ThemeColor = xlThemeColorAccent2
Debug.Print Hex(Range("A2").Interior.Color)`, ['2|False|False|True|C47244', '317DED']);

check('FreezePanes follows SplitRow and SplitColumn', `With ActiveWindow
.SplitColumn = 0
.SplitRow = 1
End With
Range("C5").Select
ActiveWindow.FreezePanes = True
Debug.Print ActiveWindow.FreezePanes & "|" & ActiveWindow.SplitRow
ActiveWindow.FreezePanes = False
Debug.Print ActiveWindow.FreezePanes`, ['True|1', 'False']);

check('FormulaR1C1 reads back as R1C1', `Range("E2").Formula = "=$A$1+A2+B$3+LOG10(100)&""A1"""
Debug.Print Range("E2").FormulaR1C1
Range("E3").FormulaR1C1 = Range("E2").FormulaR1C1
Debug.Print Range("E3").Formula`, ['=R1C1+RC[-4]+R3C[-3]+LOG10(100)&"A1"', '=$A$1+A3+B$3+LOG10(100)&"A1"']);

check('page setup units and the percent style are accepted', `ActiveSheet.PageSetup.LeftMargin = Application.InchesToPoints(0.5)
Debug.Print Application.InchesToPoints(0.5) & "|" & Application.CentimetersToPoints(2.54)
Range("B1").Style = "Percent"
Debug.Print Range("B1").NumberFormat`, ['36|72', '0%']);

check('a With member can be the argument of a statement call', `With ActiveSheet
.Range(.Cells(1, 1), .Cells(2, 2)).Copy .Range("H1")
.Range("A1").Copy Destination:=.Range("J1")
Debug.Print .Range("I2").Value & "|" & .Range("J1").Value
Dim r
Set r = .Range("A1") _
  .Offset(1, 0) _
  .Resize(1, 2)
Debug.Print r.Address
End With`, ['4|1', '$A$2:$B$2']);

check('rows removed by an AutoFilter report Hidden = True', `Range("A1").Value = 0
ActiveSheet.Range("$A$1:$C$5").AutoFilter Field:=1, Criteria1:=">=4"
Debug.Print Rows(2).Hidden & "|" & Rows(5).Hidden
ActiveSheet.AutoFilterMode = False
Debug.Print Rows(2).Hidden`, ['True|False', 'False']);
