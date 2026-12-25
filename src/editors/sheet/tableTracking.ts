import type { createUniver } from '@univerjs/presets';
import { CommandType, ICommandService, IUndoRedoService, IUniverInstanceService, UniverInstanceType, type ICellData, type IMutationInfo, type Workbook } from '@univerjs/core';
import { AddDataValidationMutation, DataValidationModel, UpdateDataValidationMutation, UpdateRuleType, getRuleSetting } from '@univerjs/data-validation';
import { IDefinedNamesService, SetDefinedNameMutation } from '@univerjs/engine-formula';
import {
  DeleteRangeMoveLeftCommand,
  DeleteRangeMoveUpCommand,
  InsertSheetMutation,
  InsertRangeMoveDownCommand,
  InsertRangeMoveRightCommand,
  MoveColsCommand,
  MoveRangeCommand,
  MoveRowsCommand,
  RemoveSheetCommand,
  SetRangeValuesMutation,
  SetRangeValuesUndoMutationFactory,
  SheetInterceptorService,
  handleDefaultRangeChangeWithEffectRefCommands,
} from '@univerjs/sheets';
import { renameTablesInFormula, takenTableNames } from '../../lib/sheetTables';
import type { SheetNamedTable } from '../../lib/sheetTypes';
import { formatA1Range, parseA1Range } from './sheetUtils';

type Box = { startRow: number; endRow: number; startColumn: number; endColumn: number };
type Command = { id: string; params?: unknown };
type MoveParams = { subUnitId?: string; range?: Box; fromRange?: Box; toRange?: Box; fromSubUnitId?: string; toSubUnitId?: string };
type Univer = ReturnType<typeof createUniver>['univer'];

export type TableChange = { from?: SheetNamedTable; to?: SheetNamedTable };
export type TableStore = { read: () => SheetNamedTable[]; write: (tables: SheetNamedTable[]) => void };

export const SET_TABLES_MUTATION = 'sheet.mutation.set-named-tables';

const SHIFTS = new Set<string>([DeleteRangeMoveLeftCommand.id, DeleteRangeMoveUpCommand.id, InsertRangeMoveDownCommand.id, InsertRangeMoveRightCommand.id, MoveColsCommand.id, MoveRowsCommand.id]);

const COPY_SHEET_COMMAND = 'sheet.command.copy-sheet';

const contains = (outer: Box, inner: Box) =>
  outer.startRow <= inner.startRow && outer.endRow >= inner.endRow && outer.startColumn <= inner.startColumn && outer.endColumn >= inner.endColumn;

const reversed = (changes: readonly TableChange[]): TableChange[] => changes.map(({ from, to }) => ({ from: to, to: from })).reverse();

export function tableChangesBetween(before: readonly SheetNamedTable[], after: readonly SheetNamedTable[]): TableChange[] {
  const named = (tables: readonly SheetNamedTable[], name: string) => tables.find((table) => table.name === name);
  return [
    ...before.flatMap((from) => { const to = named(after, from.name); return to === from ? [] : [{ from, ...(to && { to }) }]; }),
    ...after.filter((table) => !named(before, table.name)).map((to) => ({ to })),
  ];
}

export function applyTableChanges(tables: readonly SheetNamedTable[], changes: readonly TableChange[]): SheetNamedTable[] {
  return changes.reduce<SheetNamedTable[]>((list, { from, to }) => {
    if (!from) return to && !list.some((table) => table.name === to.name) ? [...list, to] : list;
    const current = list.find((table) => table.name === from.name) ?? list.find((table) => table.sheetId === from.sheetId && table.range === from.range);
    if (!current) return list;
    return list.flatMap((table) => (table !== current ? [table] : to ? [{ ...to, name: current.name }] : []));
  }, [...tables]);
}

function movedTable(table: SheetNamedTable, box: Box, command: Command, activeSheetId: string): { sheetId: string; box: Box } | null {
  const params = (command.params ?? {}) as MoveParams;
  const stays = { sheetId: table.sheetId, box };
  if (command.id === MoveRangeCommand.id) {
    const source = params.fromSubUnitId ?? activeSheetId;
    const target = params.toSubUnitId ?? source;
    if (!params.fromRange || !params.toRange) return stays;
    if (source === table.sheetId && contains(params.fromRange, box)) {
      const rows = params.toRange.startRow - params.fromRange.startRow;
      const columns = params.toRange.startColumn - params.fromRange.startColumn;
      return { sheetId: target, box: { startRow: box.startRow + rows, endRow: box.endRow + rows, startColumn: box.startColumn + columns, endColumn: box.endColumn + columns } };
    }
    return target === table.sheetId && contains(params.toRange, box) ? null : stays;
  }
  if (!SHIFTS.has(command.id) || (params.subUnitId ?? activeSheetId) !== table.sheetId) return stays;
  if (command.id === DeleteRangeMoveUpCommand.id && params.range && contains(params.range, { ...box, endRow: box.startRow })) return null;
  const next = handleDefaultRangeChangeWithEffectRefCommands(box, command as never);
  return next && { sheetId: table.sheetId, box: next };
}

export function trackedTableChanges(tables: readonly SheetNamedTable[], command: Command, activeSheetId: string): TableChange[] {
  if (command.id !== MoveRangeCommand.id && !SHIFTS.has(command.id)) return [];
  return tables.flatMap((from) => {
    const box = parseA1Range(from.range);
    if (!box) return [];
    const next = movedTable(from, box, command, activeSheetId);
    if (!next) return [{ from }];
    const range = formatA1Range(next.box.startRow, next.box.startColumn, next.box.endRow, next.box.endColumn);
    if (range === from.range.replaceAll('$', '') && next.sheetId === from.sheetId) return [];
    const { totals, ...rest } = from;
    const removed = command.id === DeleteRangeMoveUpCommand.id ? (command.params as MoveParams).range : undefined;
    const keepsTotals = totals && !(removed && contains(removed, { ...box, startRow: box.endRow }));
    return [{ from, to: { ...rest, sheetId: next.sheetId, range, ...(keepsTotals && { totals }), ...(from.source && { resized: true }) } }];
  });
}

export function copiedTables(tables: readonly SheetNamedTable[], sheetId: string, targetId: string, reserved: readonly string[] = []): { changes: TableChange[]; renames: Map<string, string> } {
  const used = new Set([...takenTableNames(tables), ...reserved.map((name) => name.toLowerCase())]);
  const renames = new Map<string, string>();
  const changes = tables.filter((table) => table.sheetId === sheetId).map(({ source: _source, resized: _resized, ...table }) => {
    const base = table.name.replace(/\d+$/, '') || table.name;
    let number = 1;
    while (used.has(`${base}${number}`.toLowerCase())) number += 1;
    const name = `${base}${number}`;
    used.add(name.toLowerCase());
    renames.set(table.name.toLowerCase(), name);
    return { to: { ...table, name, sheetId: targetId } };
  });
  return { changes, renames };
}

type FormulaCells = Record<string, Record<string, { f?: string | null } | null | undefined> | undefined>;

function renameTablesInCells(cells: FormulaCells | undefined, renames: ReadonlyMap<string, string>) {
  for (const row of Object.values(cells ?? {})) {
    for (const cell of Object.values(row ?? {})) if (cell?.f) cell.f = renameTablesInFormula(cell.f, renames);
  }
}

type RuleFormulas = { formula1?: string; formula2?: string };

const renameTablesInRule = <T extends RuleFormulas>(rule: T, renames: ReadonlyMap<string, string>): T => {
  const renamed = (formula?: string) => formula && renameTablesInFormula(formula, renames);
  return { ...rule, formula1: renamed(rule.formula1), formula2: renamed(rule.formula2) };
};

const mutation = (unitId: string, changes: TableChange[]) => ({ id: SET_TABLES_MUTATION, params: { unitId, changes } });

export function trackTables(univer: Univer, store: TableStore, activeSheet: () => { unitId: string; sheetId: string } | null, reservedNames: () => string[] = () => []) {
  const injector = univer.__getInjector();
  const copies = new Map<string, Map<string, string>>();
  const sheetTableChanges = (command: Command, activeSheetId: string): TableChange[] => {
    const { subUnitId = activeSheetId, targetSubUnitId } = (command.params ?? {}) as { subUnitId?: string; targetSubUnitId?: string };
    if (command.id === RemoveSheetCommand.id) return store.read().filter((table) => table.sheetId === subUnitId).map((from) => ({ from }));
    if (command.id !== COPY_SHEET_COMMAND) return trackedTableChanges(store.read(), command, activeSheetId);
    if (!targetSubUnitId) return [];
    const { changes, renames } = copiedTables(store.read(), subUnitId, targetSubUnitId, reservedNames());
    if (renames.size) copies.set(targetSubUnitId, renames);
    return changes;
  };
  const renaming = injector.get(ICommandService).beforeCommandExecuted((command, options) => {
    if (command.id === InsertSheetMutation.id) {
      const { sheet } = command.params as { sheet: { id?: string; cellData?: unknown } };
      const renames = copies.get(sheet.id ?? '');
      if (renames) renameTablesInCells(sheet.cellData as FormulaCells, renames);
    } else if (command.id === SetRangeValuesMutation.id && (options?.syncOnly || options?.onlyLocal)) {
      const { subUnitId, cellValue } = command.params as { subUnitId: string; cellValue?: unknown };
      const renames = copies.get(subUnitId);
      if (renames) renameTablesInCells(cellValue as FormulaCells, renames);
    } else if (command.id === AddDataValidationMutation.id) {
      const params = command.params as { subUnitId: string; rule: RuleFormulas | RuleFormulas[] };
      const renames = copies.get(params.subUnitId);
      if (renames) params.rule = Array.isArray(params.rule) ? params.rule.map((rule) => renameTablesInRule(rule, renames)) : renameTablesInRule(params.rule, renames);
    }
  });
  const registration = injector.get(ICommandService).registerCommand({
    id: SET_TABLES_MUTATION,
    type: CommandType.MUTATION,
    handler: (_accessor, params?: object) => {
      store.write(applyTableChanges(store.read(), (params as { changes?: TableChange[] } | undefined)?.changes ?? []));
      return true;
    },
  });
  const interception = injector.get(SheetInterceptorService).interceptCommand({
    getMutations: (command) => {
      const active = activeSheet();
      const changes = active ? sheetTableChanges(command, active.sheetId) : [];
      if (!active || !changes.length) return { redos: [], undos: [] };
      return { redos: [mutation(active.unitId, changes)], undos: [mutation(active.unitId, reversed(changes))] };
    },
  });
  return { dispose: () => { registration.dispose(); renaming.dispose(); interception.dispose(); } };
}

export function commitTables(univer: Univer, unitId: string, before: readonly SheetNamedTable[], after: readonly SheetNamedTable[]) {
  const changes = tableChangesBetween(before, after);
  if (!changes.length) return;
  const injector = univer.__getInjector();
  const redo = mutation(unitId, changes);
  if (!injector.get(ICommandService).syncExecuteCommand(redo.id, redo.params)) return;
  injector.get(IUndoRedoService).pushUndoRedo({ unitID: unitId, redoMutations: [redo], undoMutations: [mutation(unitId, reversed(changes))] });
}

type Reversible = { redo: IMutationInfo<object>; undo: IMutationInfo<object> };

function renamesInNames(univer: Univer, unitId: string, renames: ReadonlyMap<string, string>): Reversible[] {
  const names = univer.__getInjector().get(IDefinedNamesService).getDefinedNameMap(unitId) ?? {};
  return Object.values(names).flatMap((item) => {
    const formulaOrRefString = renameTablesInFormula(item.formulaOrRefString, renames);
    if (formulaOrRefString === item.formulaOrRefString) return [];
    const prefixed = item.formulaOrRefStringWithPrefix;
    const next = { ...item, formulaOrRefString, ...(prefixed && { formulaOrRefStringWithPrefix: renameTablesInFormula(prefixed, renames) }) };
    const change = (value: typeof item) => ({ id: SetDefinedNameMutation.id, params: { ...value, unitId } });
    return [{ redo: change(next), undo: change(item) }];
  });
}

function renamesInRules(univer: Univer, unitId: string, renames: ReadonlyMap<string, string>): Reversible[] {
  const injector = univer.__getInjector();
  if (!injector.has(DataValidationModel)) return [];
  const model = injector.get(DataValidationModel);
  return model.getSubUnitIds(unitId).flatMap((subUnitId) => model.getRules(unitId, subUnitId).flatMap((rule) => {
    const before = getRuleSetting(rule);
    const after = renameTablesInRule(before, renames);
    if (after.formula1 === before.formula1 && after.formula2 === before.formula2) return [];
    const change = (payload: typeof before) => ({ id: UpdateDataValidationMutation.id, params: { unitId, subUnitId, ruleId: rule.uid, payload: { type: UpdateRuleType.SETTING, payload } } });
    return [{ redo: change(after), undo: change(before) }];
  }));
}

export function renameTable(univer: Univer, unitId: string, tables: readonly SheetNamedTable[], table: SheetNamedTable, name: string) {
  const injector = univer.__getInjector();
  const commands = injector.get(ICommandService);
  const changes = tableChangesBetween(tables, tables.map((item) => (item === table ? { ...table, name } : item)));
  const redoMutations: IMutationInfo<object>[] = [mutation(unitId, changes)];
  const undoMutations: IMutationInfo<object>[] = [mutation(unitId, reversed(changes))];
  const renames = new Map([table.name, table.source ?? table.name].map((old) => [old.toLowerCase(), name]));
  const linked = [...renamesInNames(univer, unitId, renames), ...renamesInRules(univer, unitId, renames)];
  redoMutations.push(...linked.map(({ redo }) => redo));
  undoMutations.unshift(...linked.map(({ undo }) => undo));
  for (const sheet of injector.get(IUniverInstanceService).getUnit<Workbook>(unitId, UniverInstanceType.UNIVER_SHEET)?.getSheets() ?? []) {
    const cellValue: Record<number, Record<number, ICellData>> = {};
    sheet.getCellMatrix().forValue((row, column, cell) => {
      if (!cell?.f) return;
      const f = renameTablesInFormula(cell.f, renames);
      if (f !== cell.f) (cellValue[row] ??= {})[column] = { f, si: cell.si, v: cell.v, t: cell.t };
    });
    if (!Object.keys(cellValue).length) continue;
    const params = { unitId, subUnitId: sheet.getSheetId(), cellValue };
    redoMutations.push({ id: SetRangeValuesMutation.id, params });
    undoMutations.unshift({ id: SetRangeValuesMutation.id, params: injector.invoke((accessor) => SetRangeValuesUndoMutationFactory(accessor, params)) });
  }
  for (const { id, params } of redoMutations) commands.syncExecuteCommand(id, params);
  injector.get(IUndoRedoService).pushUndoRedo({ unitID: unitId, redoMutations, undoMutations });
}
