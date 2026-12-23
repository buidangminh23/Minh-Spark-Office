import type { CellValue, SheetData, WorkbookData } from './sheetTypes';
import { uid } from './workbookBasics';
import { definedNamesOf } from './xlsxExtras';
import { tokenizeFormula } from './xlsxFormula';

type Matrix<T> = Record<number, Record<number, T | null> | null>;
export type SheetSpills = {
  ranges?: Matrix<{ startRow: number; startColumn: number; endRow: number; endColumn: number }> | null;
  cells?: Matrix<Pick<CellValue, 'v' | 't'>> | null;
};

const sheetOfPrefix = (prefix: string) => {
  const sheet = prefix.slice(0, -1);
  return (sheet.startsWith("'") ? sheet.slice(1, -1).replaceAll("''", "'") : sheet).toLowerCase();
};

function dependsOnOthers(workbook: WorkbookData, sheetId: string) {
  const removed = new Set(workbook.sheetOrder.filter((id) => id !== sheetId).map((id) => workbook.sheets[id]?.name.toLowerCase()));
  const names = new Map<string, string>();
  for (const entry of definedNamesOf(workbook)) {
    const key = entry.name.toLowerCase();
    if (entry.localSheetId === sheetId || (!entry.localSheetId && !names.has(key))) names.set(key, entry.formulaOrRefString);
  }
  const onRemovedSheet = (prefix: string) => {
    const sheet = sheetOfPrefix(prefix);
    return removed.has(sheet) || sheet.split(':').some((part) => sheet.includes(':') && removed.has(part));
  };
  const check = (formula: string, seen: ReadonlySet<string>): boolean => tokenizeFormula(formula).some((token) => {
    if (token.kind === 'ref') return !!token.prefix && onRemovedSheet(token.prefix);
    if (token.kind !== 'name' && token.kind !== 'func') return false;
    const split = token.text.lastIndexOf('!') + 1;
    if (split && onRemovedSheet(token.text.slice(0, split))) return true;
    const key = token.text.slice(split).toLowerCase();
    const target = names.get(key);
    return target !== undefined && !seen.has(key) && check(target, new Set([...seen, key]));
  });
  return (formula: string) => check(formula, new Set());
}

export function withSpilledValues(workbook: WorkbookData, spillsOf: (sheetId: string) => SheetSpills | undefined): WorkbookData {
  const sheets = { ...workbook.sheets };
  for (const [sheetId, sheet] of Object.entries(sheets)) {
    const spilled = spillsOf(sheetId)?.cells;
    if (!spilled) continue;
    const cellData = { ...sheet.cellData };
    for (const [rowKey, columns] of Object.entries(spilled)) {
      const row = { ...cellData[Number(rowKey)] };
      for (const [columnKey, cell] of Object.entries(columns ?? {})) {
        const present = row[Number(columnKey)];
        if (cell?.v === undefined || cell.v === null || present?.f || (present?.v !== undefined && present.v !== null)) continue;
        row[Number(columnKey)] = { ...present, v: cell.v, ...(cell.t && { t: cell.t }) };
      }
      cellData[Number(rowKey)] = row;
    }
    sheets[sheetId] = { ...sheet, cellData };
  }
  return { ...workbook, sheets };
}

export function detachSheet(workbook: WorkbookData, sheetId: string, spills: SheetSpills = {}): WorkbookData {
  const target = workbook.sheets[sheetId];
  const dependent = dependsOnOthers(workbook, sheetId);
  const cellData: SheetData['cellData'] = {};
  const shared = new Set<string>();
  const frozen: [number, number][] = [];
  for (const [rowKey, columns] of Object.entries(target.cellData ?? {})) {
    for (const [columnKey, cell] of Object.entries(columns ?? {})) {
      if (!cell?.f || !dependent(cell.f)) continue;
      if (cell.si) shared.add(cell.si);
      frozen.push([Number(rowKey), Number(columnKey)]);
    }
  }
  for (const [rowKey, columns] of Object.entries(target.cellData ?? {})) {
    const row: Record<number, CellValue> = {};
    for (const [columnKey, cell] of Object.entries(columns ?? {})) {
      if (!cell) continue;
      const { f, si, ...value } = cell;
      row[Number(columnKey)] = (si && shared.has(si)) || (f && dependent(f)) ? value : cell;
    }
    cellData[Number(rowKey)] = row;
  }
  for (const [row, column] of frozen) {
    const range = spills.ranges?.[row]?.[column];
    if (!range) continue;
    for (let r = range.startRow; r <= range.endRow; r += 1) {
      for (let c = range.startColumn; c <= range.endColumn; c += 1) {
        const spilled = spills.cells?.[r]?.[c];
        if ((r === row && c === column) || spilled?.v === undefined || spilled.v === null) continue;
        const { v, t } = spilled;
        (cellData[r] ??= {})[c] = { ...cellData[r]?.[c], v, ...(t && { t }) };
      }
    }
  }
  return { ...workbook, id: uid('wb'), name: target.name, sheetOrder: [sheetId], sheets: { [sheetId]: { ...target, cellData } } };
}
