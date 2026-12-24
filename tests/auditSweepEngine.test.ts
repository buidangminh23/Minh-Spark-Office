import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { IUniverInstanceService, LocaleType, Univer, UniverInstanceType } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import { EXTRA_FUNCTIONS, FUNCTION_OVERRIDES } from '../src/editors/sheet/extraFunctions';
import { shiftBreaks, shiftGroups, structureShift } from '../src/editors/sheet/sheetOutline';
import { emptyWorkbook } from '../src/lib/workbookBasics';

const engine = new Univer({ locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: {} as never } });
engine.registerPlugin(UniverFormulaEnginePlugin as never, { function: [...EXTRA_FUNCTIONS, ...FUNCTION_OVERRIDES] } as never);
engine.registerPlugin(UniverSheetsPlugin as never);
engine.registerPlugin(UniverSheetsFormulaPlugin as never);
after(() => {
  engine.dispose();
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
});
const api = FUniver.newAPI(engine);
engine.createUnit(UniverInstanceType.UNIVER_SHEET, structuredClone(emptyWorkbook('t')) as never);
engine.__getInjector().get(IUniverInstanceService).focusUnit(api.getActiveWorkbook()!.getId());
const workbook = api.getActiveWorkbook()!;
const sheet = workbook.getActiveSheet();

async function evaluate(formulas: string[]) {
  sheet.getRange(0, 0, formulas.length, 1).setValues(formulas.map((formula) => [{ f: formula }]));
  const formula = api.getFormula();
  const done = new Promise<void>((resolve) => formula.calculationEnd(() => resolve()));
  formula.executeCalculation();
  await done;
  await new Promise((resolve) => setTimeout(resolve, 50));
  return sheet.getRange(0, 0, formulas.length, 1).getValues().flat();
}

test('SEARCH understands wildcards and EDATE reads text dates', async () => {
  assert.deepEqual(
    await evaluate(['=SEARCH("b?d","abcbXd")', '=SEARCH("a*e","xxabcde")', '=SEARCH("~*","ab*c")', '=SEARCH("B","abcb",3)', '=SEARCH("a.*","abc")', '=SEARCH("?b","abab",2)', '=EDATE("2026-01-31",1)', '=EDATE(46053,1)', '=EDATE("abc",1)', '=SEARCH("(?","f(x)")']),
    [4, 3, 3, 4, '#VALUE!', 3, 46081, 46081, '#VALUE!', 2]
  );
});

test('row and column changes, including undo and redo, move outline groups and page breaks', async () => {
  let groups = [{ start: 4, end: 6, collapsed: false }];
  let breaks = [8];
  const seen: string[] = [];
  const listener = workbook.onCommandExecuted((command) => {
    const shift = structureShift(command.id, command.params);
    if (!shift) return;
    assert.equal(shift.sheetId, sheet.getSheetId());
    seen.push(`${shift.axis}@${shift.at}:${shift.delta}`);
    if (shift.axis !== 'rows') return;
    groups = shiftGroups(groups, shift.at, shift.delta);
    breaks = shiftBreaks(breaks, shift.at, shift.delta);
  });
  sheet.insertRowsBefore(1, 2);
  assert.deepEqual([groups[0].start, groups[0].end, breaks[0]], [6, 8, 10]);
  await api.executeCommand('univer.command.undo');
  assert.deepEqual([groups[0].start, groups[0].end, breaks[0]], [4, 6, 8]);
  await api.executeCommand('univer.command.redo');
  assert.deepEqual([groups[0].start, groups[0].end, breaks[0]], [6, 8, 10]);
  sheet.deleteRows(0, 1);
  sheet.insertColumnsBefore(2, 1);
  sheet.deleteColumns(2, 1);
  listener.dispose();
  assert.deepEqual(seen, ['rows@1:2', 'rows@1:-2', 'rows@1:2', 'rows@0:-1', 'cols@2:1', 'cols@2:-1']);
  assert.equal(structureShift('sheet.mutation.set-range-values', {}), null);
});
