import { Direction, IUniverInstanceService, UniverInstanceType, type IAccessor, type ICellData, type Nullable, type Workbook } from '@univerjs/core';
import type { createUniver } from '@univerjs/presets';
import { AUTO_FILL_APPLY_TYPE, IAutoFillService, type IAutoFillRule } from '@univerjs/sheets';
import { shiftFormulaReferences } from './formulaShift';
import { copiedCell, smartTableRegion, type CellInput } from './sheetUiHelpers';

type UniverApi = ReturnType<typeof createUniver>['univerAPI'];
type Worksheet = NonNullable<ReturnType<NonNullable<ReturnType<UniverApi['getActiveWorkbook']>>['getActiveSheet']>>;
type RegionCells = Parameters<typeof smartTableRegion>[0];
type Box = { startRow: number; endRow: number; startColumn: number; endColumn: number };

export const copyCellContent = (worksheet: Worksheet, row: number, column: number): CellInput =>
  copiedCell(worksheet.getSheet().getCellRaw(row, column), worksheet.getRange(row, column, 1, 1).getRawValue(), true);

export function fillFromEdge(worksheet: Worksheet, box: Box, direction: 'down' | 'right') {
  const isDown = direction === 'down';
  const rows = box.endRow - box.startRow + 1;
  const columns = box.endColumn - box.startColumn + 1;
  if (isDown ? rows > 1 : columns > 1) {
    const edge = worksheet.getRange(box.startRow, box.startColumn, isDown ? 1 : rows, isDown ? columns : 1);
    void edge.autoFill(worksheet.getRange(box.startRow, box.startColumn, rows, columns), 'COPY' as Parameters<typeof edge.autoFill>[1]);
    return;
  }
  const rowOffset = isDown ? 1 : 0;
  const columnOffset = 1 - rowOffset;
  if (box.startRow < rowOffset || box.startColumn < columnOffset) return;
  for (let row = box.startRow; row <= box.endRow; row += 1) {
    for (let column = box.startColumn; column <= box.endColumn; column += 1) {
      const formula = worksheet.getRange(row - rowOffset, column - columnOffset, 1, 1).getFormula();
      worksheet.getRange(row, column, 1, 1).setValue(formula ? shiftFormulaReferences(formula, rowOffset, columnOffset) : copyCellContent(worksheet, row - rowOffset, column - columnOffset));
    }
  }
}

const WEEKDAYS = ['chủ nhật', 'thứ hai', 'thứ ba', 'thứ tư', 'thứ năm', 'thứ sáu', 'thứ bảy'];
const CYCLES = [
  WEEKDAYS,
  ['chủ nhật', 'thứ 2', 'thứ 3', 'thứ 4', 'thứ 5', 'thứ 6', 'thứ 7'],
  Array.from({ length: 12 }, (_, index) => `tháng ${index + 1}`),
  Array.from({ length: 4 }, (_, index) => `quý ${index + 1}`),
];

const cellText = (cell: Nullable<ICellData>) => (cell && !cell.f && !cell.si && !cell.p && typeof cell.v === 'string' ? cell.v.normalize('NFC').trim() : '');
const titled = (text: string) => text.replace(/(^|\s)(\p{L})/gu, (_, space: string, letter: string) => space + letter.toLocaleUpperCase('vi'));
const CASINGS = [
  (text: string) => text,
  (text: string) => text.toLocaleUpperCase('vi'),
  (text: string) => text.charAt(0).toLocaleUpperCase('vi') + text.slice(1),
  titled,
];

const cycleOf = (texts: string[]) => {
  const words = texts.map((text) => text.toLocaleLowerCase('vi'));
  return CYCLES.find((cycle) => words.every((word) => cycle.includes(word)));
};

const isVietnameseStep = (cell: Nullable<ICellData>) => Boolean(cycleOf([cellText(cell)]));

function continueCycle(cells: Nullable<ICellData>[], length: number, isBackward: boolean, known?: string[]): Nullable<ICellData>[] {
  const ordered = isBackward ? [...cells].reverse() : cells;
  const texts = ordered.map(cellText);
  const cycle = known ?? cycleOf(texts);
  if (!cycle) return Array.from({ length }, (_, index) => structuredClone(cells[index % cells.length]));
  const positions = texts.map((text) => cycle.indexOf(text.toLocaleLowerCase('vi')));
  const gap = (from: number, to: number) => (to - from + cycle.length) % cycle.length;
  const step = positions.length > 1 ? gap(positions[0], positions[1]) : isBackward ? cycle.length - 1 : 1;
  const isSteady = positions.every((position, index) => index === 0 || gap(positions[index - 1], position) === step);
  const casing = CASINGS.find((apply) => texts.every((text) => apply(text.toLocaleLowerCase('vi')) === text)) ?? CASINGS[2];
  const last = positions[positions.length - 1];
  const filled = Array.from({ length }, (_, index) => {
    const source = structuredClone(ordered[index % ordered.length]) ?? {};
    delete source.custom;
    const position = isSteady ? (last + step * (index + 1)) % cycle.length : positions[index % positions.length];
    return { ...source, v: casing(cycle[position]) };
  });
  return isBackward ? filled.reverse() : filled;
}

const SHORT_WEEKDAYS = ['cn', 't2', 't3', 't4', 't5', 't6', 't7'];
const shortLabel = (cell: Nullable<ICellData>) => {
  const text = cellText(cell).toLowerCase();
  return /^(?:cn|t\d+)$/.test(text) ? text : '';
};

export function shortWeekdayRuns<T extends Nullable<ICellData>>(lane: T[]): T[][] {
  const runs: T[][] = [[]];
  for (const cell of lane) {
    if (shortLabel(cell)) runs.at(-1)!.push(cell);
    else if (runs.at(-1)!.length) runs.push([]);
  }
  return runs.filter((run) => {
    const labels = run.map(shortLabel);
    return labels.every((label) => SHORT_WEEKDAYS.includes(label)) && (labels.length > 1 || labels[0] === 'cn');
  });
}

const weekdayCells = new WeakMap<object, Map<unknown, Nullable<ICellData>[]>>();

function weekdayRunOf(cell: Nullable<ICellData>, accessor: IAccessor): Nullable<ICellData>[] | undefined {
  const fill = accessor.get(IAutoFillService);
  const location = fill.autoFillLocation;
  if (!location) return undefined;
  let found = weekdayCells.get(location);
  if (!found) {
    found = new Map();
    const matrix = accessor.get(IUniverInstanceService).getUnit<Workbook>(location.unitId, UniverInstanceType.UNIVER_SHEET)?.getSheetBySheetId(location.subUnitId)?.getCellMatrix();
    const { rows, cols } = location.source;
    const isVertical = fill.direction === Direction.DOWN || fill.direction === Direction.UP;
    const lanes = isVertical ? cols.map((column) => rows.map((row) => matrix?.getValue(row, column))) : rows.map((row) => cols.map((column) => matrix?.getValue(row, column)));
    for (const run of lanes.flatMap(shortWeekdayRuns)) for (const member of run) found.set(member, run);
    weekdayCells.set(location, found);
  }
  return found.get(cell);
}

const shortWeekdayRule: IAutoFillRule = {
  type: 'shortWeekdays' as IAutoFillRule['type'],
  priority: 960,
  match: (cell, accessor) => Boolean(shortLabel(cell) && weekdayRunOf(cell, accessor)),
  isContinue: (previous) => (previous.type as string) === 'shortWeekdays',
  applyFunctions: {
    [AUTO_FILL_APPLY_TYPE.SERIES]: ({ data }, length, direction) => continueCycle(data, length, direction === Direction.UP || direction === Direction.LEFT, SHORT_WEEKDAYS),
  },
};

const vietnameseSeriesRule: IAutoFillRule = {
  type: 'vietnameseSeries' as IAutoFillRule['type'],
  priority: 950,
  match: isVietnameseStep,
  isContinue: (previous, current) => (previous.type as string) === 'vietnameseSeries' && Boolean(cycleOf([cellText(previous.cellData), cellText(current)])),
  applyFunctions: {
    [AUTO_FILL_APPLY_TYPE.SERIES]: ({ data }, length, direction) => continueCycle(data, length, direction === Direction.UP || direction === Direction.LEFT),
  },
};

export const registerVietnameseSeries = (univer: { __getInjector: () => { get: (id: typeof IAutoFillService) => IAutoFillService } }): void => {
  const service = univer.__getInjector().get(IAutoFillService);
  service.registerRule(vietnameseSeriesRule);
  service.registerRule(shortWeekdayRule);
};

export function selectionHasHeader(rows: unknown[][]): boolean {
  const [head, ...body] = rows;
  if (!head?.every((value) => typeof value === 'string' && value.trim() !== '')) return false;
  return head.some((_, column) => {
    const values = body.map((row) => row[column]).filter((value) => value !== null && value !== undefined && value !== '');
    return values.length > 0 && values.every((value) => typeof value === 'number');
  });
}

export function mergesBlockSort(box: Box, merges: Box[]): boolean {
  const touching = merges.filter((merge) => merge.startRow <= box.endRow && merge.endRow >= box.startRow && merge.startColumn <= box.endColumn && merge.endColumn >= box.startColumn);
  if (!touching.length) return false;
  const height = (area: Box) => area.endRow - area.startRow + 1;
  const width = (area: Box) => area.endColumn - area.startColumn + 1;
  const isInside = (area: Box) => area.startRow >= box.startRow && area.endRow <= box.endRow && area.startColumn >= box.startColumn && area.endColumn <= box.endColumn;
  const [first] = touching;
  if (!touching.every((merge) => isInside(merge) && height(merge) === height(first) && width(merge) === width(first))) return true;
  return touching.length * height(first) * width(first) !== height(box) * width(box);
}

export function sortExpansion(selection: Box, cells: RegionCells, merges: Box[]): Box | null {
  if (selection.startColumn !== selection.endColumn || selection.endRow === selection.startRow) return null;
  const column = selection.startColumn;
  const isFilled = (row: number) => {
    const cell = cells[row]?.[column];
    return Boolean(cell && (cell.f || (cell.v !== undefined && cell.v !== null && cell.v !== '')));
  };
  const first = Object.keys(cells).map(Number).sort((a, b) => a - b).find((row) => row >= selection.startRow && row <= selection.endRow && isFilled(row));
  const region = first === undefined ? null : smartTableRegion(cells, merges, first, column);
  return region && region.endColumn > region.startColumn && region.endRow > region.startRow ? region : null;
}

export function nextVisibleIndex(hidden: boolean[], index: number, step: 1 | -1): number {
  for (let at = index + step; at >= 0 && at < hidden.length; at += step) if (!hidden[at]) return at;
  return -1;
}

export const freezeSplitAt = (row: number, column: number): { rows: number; columns: number } => ({ rows: row || (column ? 0 : 1), columns: column });

export function numberSeries(box: Box, start: number, step: number, count: number): number[][] {
  const rows = box.endRow - box.startRow + 1;
  const columns = box.endColumn - box.startColumn + 1;
  const isAcross = rows === 1 && columns > 1;
  const total = isAcross ? columns : rows > 1 ? rows : count;
  const values = Array.from({ length: total }, (_, index) => Number((start + index * step).toPrecision(15)));
  return isAcross ? [values] : values.map((value) => [value]);
}
