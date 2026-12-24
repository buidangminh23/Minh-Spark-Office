import type { createUniver } from '@univerjs/presets';
import { CommandType, ICommandService, IUndoRedoService } from '@univerjs/core';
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
  SheetInterceptorService,
  handleDefaultRangeChangeWithEffectRefCommands,
} from '@univerjs/sheets';
import { renameTablesInFormula } from '../../lib/sheetTables';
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
  const used = new Set([...tables.map((table) => table.name), ...reserved].map((name) => name.toLowerCase()));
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
