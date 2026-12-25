import type { SheetPrintSettings } from '../../lib/storage';
import type { WorkbookData } from '../../lib/sheetTypes';
import { shiftSpan } from '../../lib/sheetTables';
import { formatA1Range, parseA1Range } from './sheetUtils';

type SheetShift = { sheetId: string; axis: 'rows' | 'cols'; at: number; delta: number };
export type PrintAreaRemoval = { key: string; before: string; after: string };

export const printAreaOf = (settings: SheetPrintSettings, sheetId: string): string => settings.printAreas?.[sheetId] ?? '';

export const withPrintArea = (settings: SheetPrintSettings, sheetId: string, area: string): SheetPrintSettings => ({
  ...settings,
  printArea: area,
  printAreas: { ...settings.printAreas, [sheetId]: area },
});

export function openingSheetId(workbook: WorkbookData | undefined): string | undefined {
  const visible = workbook?.sheetOrder.filter((id) => workbook.sheets[id] && !workbook.sheets[id].hidden) ?? [];
  return visible.find((id) => (workbook!.sheets[id] as { status?: number }).status === 1) ?? visible[0];
}

export function adoptPrintAreas(settings: SheetPrintSettings, sheetId: string | undefined): SheetPrintSettings {
  const legacy = settings.printArea;
  if (!legacy || !sheetId || Object.values(settings.printAreas ?? {}).includes(legacy)) return settings;
  return withPrintArea(settings, sheetId, legacy);
}

export function copyPrintArea(settings: SheetPrintSettings, fromId: string, toId: string): SheetPrintSettings {
  const area = printAreaOf(settings, fromId);
  return area ? { ...settings, printAreas: { ...settings.printAreas, [toId]: area } } : settings;
}

function shiftArea(area: string, { axis, at, delta }: SheetShift): string {
  const box = parseA1Range(area);
  if (!box) return area;
  const isRows = axis === 'rows';
  const span = shiftSpan(isRows ? { start: box.startRow, end: box.endRow } : { start: box.startColumn, end: box.endColumn }, at, delta);
  if (!span) return '';
  return isRows ? formatA1Range(span.start, box.startColumn, span.end, box.endColumn) : formatA1Range(box.startRow, span.start, box.endRow, span.end);
}

export function trackPrintAreaShift(settings: SheetPrintSettings, removals: readonly PrintAreaRemoval[], shift: SheetShift, isUndoing: boolean): { settings: SheetPrintSettings; removals: readonly PrintAreaRemoval[] } {
  const { sheetId, axis, at, delta } = shift;
  const before = printAreaOf(settings, sheetId);
  const key = `${sheetId}|${axis}|${at}|${Math.abs(delta)}`;
  const last = removals.at(-1);
  const isRestoring = isUndoing && delta > 0 && last?.key === key;
  const after = isRestoring && last.after === before ? last.before : shiftArea(before, shift);
  const nextRemovals = isRestoring ? removals.slice(0, -1) : !isUndoing && delta < 0 ? [...removals.slice(-49), { key, before, after }] : removals;
  if (after === before) return { settings, removals: nextRemovals };
  return {
    settings: { ...settings, ...(settings.printArea === before && { printArea: after }), printAreas: { ...settings.printAreas, [sheetId]: after } },
    removals: nextRemovals,
  };
}
