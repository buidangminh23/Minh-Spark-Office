import type { SheetData } from './sheetTypes';
import { MAX_SHEET_COLUMN, MAX_SHEET_ROW, columnName, formatArea, joinFormula, offsetFormula, parseArea, tokenizeFormula, type ReferenceArea } from './xlsxFormula';

export const ORIGIN_KEY = 'office23At';

type Tagged = Record<number, { custom?: Record<string, unknown> } | undefined>;
export type Axis = {
  identity: boolean;
  exact: (index: number) => number | null;
  start: (index: number) => number | null;
  end: (index: number) => number | null;
  origin: (index: number) => number | null;
};
export type SheetAxes = { rows: Axis; columns: Axis };
export type ShiftTarget = SheetAxes & { name: string };
export type ShiftContext = { own: ShiftTarget; find: (name: string) => ShiftTarget | null | undefined };

export function tagAxis(entries: Tagged, count: number) {
  for (let index = 0; index < count; index += 1) {
    const entry = entries[index] ?? {};
    entries[index] = { ...entry, custom: { ...entry.custom, [ORIGIN_KEY]: index } };
  }
}

const identityAxis = (limit: number): Axis => {
  const keep = (index: number) => (index >= 0 && index <= limit ? index : null);
  return { identity: true, exact: keep, start: keep, end: keep, origin: keep };
};

export function readAxis(entries: Tagged | undefined, count: number, limit: number): Axis {
  if (!count) return identityAxis(limit);
  const moved = new Map<number, number>();
  const origins = new Map<number, number>();
  for (const [key, entry] of Object.entries(entries ?? {})) {
    const origin = entry?.custom?.[ORIGIN_KEY];
    if (typeof origin !== 'number' || moved.has(origin)) continue;
    moved.set(origin, Number(key));
    origins.set(Number(key), origin);
  }
  if (!moved.size) return identityAxis(limit);
  let last = count - 1;
  while (last > 0 && !moved.has(last)) last -= 1;
  const tail = (moved.get(last) ?? 0) - count + 1;
  let identity = moved.size === count;
  if (identity) for (const [origin, index] of moved) if (origin !== index) { identity = false; break; }
  if (identity) return identityAxis(limit);
  const within = (index: number) => (index >= 0 && index <= limit ? index : null);
  const exact = (index: number) => (index >= count ? within(index + tail) : moved.get(index) ?? null);
  const start = (index: number) => {
    for (let at = index; at < count; at += 1) if (moved.has(at)) return moved.get(at)!;
    return within(Math.max(index, count) + tail);
  };
  const end = (index: number) => {
    if (index === limit) return limit;
    if (index >= count) return Math.min(limit, index + tail);
    for (let at = index; at >= 0; at -= 1) if (moved.has(at)) return moved.get(at)!;
    return null;
  };
  return { identity, exact, start, end, origin: (index) => origins.get(index) ?? (index > moved.get(last)! ? within(index - tail) : null) };
}

export const sheetAxes = (sheet: SheetData, tagged: readonly [number, number] | undefined): SheetAxes => ({
  rows: readAxis(sheet.rowData as Tagged, tagged?.[0] ?? 0, MAX_SHEET_ROW),
  columns: readAxis(sheet.columnData as Tagged, tagged?.[1] ?? 0, MAX_SHEET_COLUMN),
});

export const unmoved = (axes: SheetAxes) => axes.rows.identity && axes.columns.identity;

function moveSpan(axis: Axis, from: number, to: number, limit: number): [number, number] | null {
  if (from === 0 && to === limit) return [0, limit];
  const start = axis.start(from);
  const end = axis.end(to);
  if (start === null || end === null) return null;
  if (start <= end) return [start, end];
  const exactStart = axis.exact(from);
  const exactEnd = axis.exact(to);
  return exactStart !== null && exactEnd !== null ? [exactEnd, exactStart] : null;
}

function moveArea(area: ReferenceArea, axes: SheetAxes): ReferenceArea | null {
  const rows = moveSpan(axes.rows, area.start.row, area.end.row, MAX_SHEET_ROW);
  const columns = moveSpan(axes.columns, area.start.column, area.end.column, MAX_SHEET_COLUMN);
  if (!rows || !columns) return null;
  return {
    ...area,
    start: { ...area.start, row: rows[0], column: columns[0] },
    end: { ...area.end, row: rows[1], column: columns[1] },
  };
}

export function shiftRange(range: string, axes: SheetAxes): string | null {
  const area = parseArea(range);
  const moved = area && moveArea(area, axes);
  return moved ? formatArea(moved) : null;
}

export const shiftSqref = (sqref: string, axes: SheetAxes) =>
  sqref.split(/\s+/).filter(Boolean).map((part) => shiftRange(part, axes)).filter((part): part is string => !!part).join(' ');

export const quoteSheetName = (name: string) => (/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) && !/^(?:[A-Za-z]{1,3}\d+|[Rr]\d*[Cc]\d*|[RrCc]|true|false)$/i.test(name) ? name : `'${name.replaceAll("'", "''")}'`);

const prefixName = (prefix: string) => {
  const body = prefix.slice(0, -1);
  return body.startsWith("'") ? body.slice(1, -1).replaceAll("''", "'") : body;
};

export function shiftFormula(formula: string, context: ShiftContext): string {
  const tokens = tokenizeFormula(formula);
  for (const token of tokens) {
    if (token.kind !== 'ref') continue;
    const prefix = token.prefix!;
    let target: ShiftTarget | null | undefined = context.own;
    let lead = prefix;
    if (prefix) {
      const name = prefixName(prefix);
      target = name.includes('[') ? undefined : context.find(name);
      if (target === undefined) continue;
      if (target === null) { token.text = '#REF!'; continue; }
      if (target.name !== name) lead = `${quoteSheetName(target.name)}!`;
    }
    const area = parseArea(token.text.slice(prefix.length));
    if (!area) continue;
    const moved = moveArea(area, target);
    token.text = lead + (moved ? formatArea(moved) : '#REF!');
  }
  return joinFormula(tokens);
}

export function relativeFormulaShift(sqref: string, context: ShiftContext): (formula: string) => string {
  const first = parseArea(sqref.split(/\s+/)[0] ?? '');
  let rows = 0;
  let columns = 0;
  if (first) {
    while (first.start.row + rows < first.end.row && context.own.rows.exact(first.start.row + rows) === null) rows += 1;
    while (first.start.column + columns < first.end.column && context.own.columns.exact(first.start.column + columns) === null) columns += 1;
  }
  return (formula) => shiftFormula(offsetFormula(formula, rows, columns), context);
}

export const cellName = (row: number, column: number) => `${columnName(column)}${row + 1}`;
