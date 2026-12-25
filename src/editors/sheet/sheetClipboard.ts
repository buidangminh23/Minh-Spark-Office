import type { createUniver, ICellData } from '@univerjs/presets';
import { IUniverInstanceService, UniverInstanceType, type Workbook } from '@univerjs/core';
import { FormulaDataModel, ISheetClipboardService, PREDEFINED_HOOK_NAME } from '@univerjs/preset-sheets-core';
import { transposeFormulaReferences } from './formulaShift';
import { maxRowLength } from './sheetUiHelpers';

type Univer = ReturnType<typeof createUniver>['univer'];
type Position = { row: number; column: number };

export type PasteMode = 'all' | 'values' | 'formulas' | 'formats' | 'transpose';
export type TransposedCopy = { cells: ICellData[][]; source: { sheetId: string; rows: number[]; columns: number[]; isCut: boolean } };

const COPY_ID = /data-copy-id="([^"\s]+)"/;

const PASTE_TYPES = {
  all: PREDEFINED_HOOK_NAME.DEFAULT_PASTE,
  values: PREDEFINED_HOOK_NAME.SPECIAL_PASTE_VALUE,
  formulas: PREDEFINED_HOOK_NAME.SPECIAL_PASTE_FORMULA,
  formats: PREDEFINED_HOOK_NAME.SPECIAL_PASTE_FORMAT,
} as const;

type SystemClipboard = { text: string; html: string };

async function readSystemClipboard(): Promise<SystemClipboard | null> {
  try {
    const items = await navigator.clipboard.read();
    const content = async (type: string) => {
      const item = items.find(({ types }) => types.includes(type));
      return item ? (await item.getType(type)).text() : '';
    };
    return { text: await content('text/plain'), html: await content('text/html') };
  } catch {
    const text = await navigator.clipboard.readText().catch(() => null);
    return text === null ? null : { text, html: '' };
  }
}

export async function currentSheetCopy(univer: Univer): Promise<{ copyId: string | null; systemText: string | null }> {
  const system = await readSystemClipboard();
  const cache = univer.__getInjector().get(ISheetClipboardService).copyContentCache();
  const copyId = system ? COPY_ID.exec(system.html)?.[1] : cache.getLastCopyId();
  return { copyId: copyId && cache.get(copyId)?.matrix ? copyId : null, systemText: system?.text ?? null };
}

export async function pasteSheetCopy(univer: Univer, copyId: string, mode: Exclude<PasteMode, 'transpose'>): Promise<{ isPasted: boolean; keptCut: boolean }> {
  const clipboard = univer.__getInjector().get(ISheetClipboardService);
  const cached = clipboard.copyContentCache().get(copyId);
  const keptCut = mode !== 'all' && cached?.copyType === 'CUT';
  if (cached && keptCut) clipboard.copyContentCache().set(copyId, { ...cached, copyType: 'COPY' as typeof cached.copyType });
  return { isPasted: await clipboard.pasteByCopyId(copyId, PASTE_TYPES[mode] as string), keptCut };
}

export function transposedCopy(univer: Univer, copyId: string, target: Position): TransposedCopy | null {
  const injector = univer.__getInjector();
  const cached = injector.get(ISheetClipboardService).copyContentCache().get(copyId);
  const workbook = cached && injector.get(IUniverInstanceService).getUnit<Workbook>(cached.unitId, UniverInstanceType.UNIVER_SHEET);
  const worksheet = workbook?.getSheetBySheetId(cached!.subUnitId);
  if (!cached || !workbook || !worksheet) return null;
  const rows = cached.range.rows.filter((row, index) => index === 0 || row <= worksheet.getLastRowWithContent());
  const columns = cached.range.cols.filter((column, index) => index === 0 || column <= worksheet.getLastColumnWithContent());
  const isCut = cached.copyType === 'CUT';
  const formulas = injector.get(FormulaDataModel);
  const cells = columns.map((column, down) => rows.map((row, across): ICellData => {
    const raw = worksheet.getCellRaw(row, column);
    const style = workbook.getStyles().get(raw?.s) ?? null;
    const formula = formulas.getFormulaStringByCell(row, column, cached.subUnitId, cached.unitId);
    if (!formula) return { v: raw?.v ?? null, t: raw?.t ?? null, p: raw?.p ?? null, f: null, si: null, s: style };
    const to = { row: target.row + down, column: target.column + across };
    return { v: null, t: null, p: null, si: null, f: isCut ? formula : transposeFormulaReferences(formula, { row, column }, to), s: style };
  }));
  return { cells, source: { sheetId: cached.subUnitId, rows, columns, isCut } };
}

export function transposedText<T>(grid: T[][]): T[][] {
  return Array.from({ length: maxRowLength(grid) }, (_, column) => grid.map((row) => row[column]));
}
