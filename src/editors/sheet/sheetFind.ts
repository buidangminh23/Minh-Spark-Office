import { CellValueType, replaceInDocumentBody, type ICellData, type Nullable, type Worksheet } from '@univerjs/core';
import { plainNumberText, type CellInput } from './sheetUiHelpers';

type Box = { startRow: number; endRow: number; startColumn: number; endColumn: number };
export type FindOptions = { matchCase: boolean; wholeCell: boolean };
export type FoundCell = { row: number; column: number; preview: string };
type FormulaAt = (row: number, column: number) => string;
export type FindTarget = { worksheet: Worksheet; formulaAt: FormulaAt; isVietnamese: boolean; scope: readonly Box[] };

const richText = (cell: Nullable<ICellData>) => cell?.p?.body?.dataStream?.replace(/[\r\n]+$/, '');
const hasFormula = (cell: Nullable<ICellData>) => Boolean(cell?.f || cell?.si);

const plainText = (cell: Nullable<ICellData>, isVietnamese: boolean): string => {
  const rich = richText(cell);
  if (rich !== undefined) return rich;
  if (typeof cell?.v === 'boolean' || cell?.t === CellValueType.BOOLEAN) return cell.v ? 'TRUE' : 'FALSE';
  return plainNumberText(cell?.v, isVietnamese);
};

export function textMatches(text: string, query: string, { matchCase, wholeCell }: FindOptions): boolean {
  const [source, wanted] = matchCase ? [text, query] : [text.toLowerCase(), query.toLowerCase()];
  return wholeCell ? source === wanted : source.includes(wanted);
}

export function replaceMatches(text: string, query: string, replacement: string, options: FindOptions): string {
  if (!textMatches(text, query, options)) return text;
  if (options.wholeCell) return replacement;
  return text.replace(new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), options.matchCase ? 'gu' : 'giu'), () => replacement);
}

const isInScope = (scope: readonly Box[], row: number, column: number) =>
  !scope.length || scope.some((box) => row >= box.startRow && row <= box.endRow && column >= box.startColumn && column <= box.endColumn);

export function findCells({ worksheet, formulaAt, isVietnamese, scope }: FindTarget, query: string, options: FindOptions): FoundCell[] {
  const found: FoundCell[] = [];
  worksheet.getCellMatrix().forValue((row, column, cell) => {
    if (!cell || !isInScope(scope, row, column) || worksheet.getRowFiltered(row)) return;
    const formula = hasFormula(cell) ? formulaAt(row, column) : '';
    const shown = plainText(worksheet.getCell(row, column), isVietnamese);
    const matched = [formula, plainText(cell, isVietnamese), shown].find((text) => text !== '' && textMatches(text, query, options));
    if (matched !== undefined) found.push({ row, column, preview: matched });
  });
  return found.sort((a, b) => a.row - b.row || a.column - b.column);
}

export function replacedCell({ worksheet, formulaAt, isVietnamese }: FindTarget, { row, column }: FoundCell, query: string, replacement: string, options: FindOptions, typed: (row: number, column: number, text: string) => CellInput): ICellData | null {
  const cell = worksheet.getCellRaw(row, column);
  if (hasFormula(cell)) {
    const formula = formulaAt(row, column);
    const next = replaceMatches(formula, query, replacement, options);
    if (next === formula) return null;
    return next.startsWith('=') ? { f: next, si: null, v: null, p: null } : cellFrom(typed(row, column, next));
  }
  const text = plainText(cell, isVietnamese);
  const next = replaceMatches(text, query, replacement, options);
  if (next === text) return null;
  if (cell?.p?.body) {
    const p = structuredClone(cell.p);
    replaceInDocumentBody(p.body!, options.matchCase ? query : query.toLowerCase(), replacement, options.matchCase);
    return { p };
  }
  if (cell?.t === CellValueType.FORCE_STRING) return { v: next, t: CellValueType.FORCE_STRING };
  return cellFrom(typed(row, column, next));
}

function cellFrom(value: CellInput): ICellData {
  if (value !== null && typeof value === 'object') return value;
  return typeof value === 'string' && value.startsWith('=') && value.length > 1 ? { f: value, v: null, si: null, p: null } : { v: value === '' ? null : value, f: null, si: null, p: null };
}
