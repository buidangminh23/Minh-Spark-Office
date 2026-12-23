import { BorderStyleTypes, BorderType, Dimension } from '@univerjs/presets';
import {
  NOTHING,
  VbaArray,
  VbaDate,
  VbaError,
  VbaErrorValue,
  VbaObject,
  arg,
  colorIndexToHex,
  compareValues,
  hexToVbaColor,
  isMissing,
  scalar,
  toBool,
  toInteger,
  toNumber,
  toStr,
  tryNumber,
  vbaColorToHex,
  type VbaArgs,
  type VbaValue,
} from './vbaRuntime';
import { vbaFormat } from './vbaBuiltins';
import { CalculationGate, type CalculationHooks } from './vbaCalculation';
import { shiftFormulaReferences } from '../formulaShift';
import { subtractRect, type CellRect } from '../sheetUtils';
import { isDateTimePattern } from '../../../lib/xlsxConvert';
import { cellFontCss, measureTextWithCanvas, CELL_TEXT_PADDING_PX, DEFAULT_CELL_FONT_FAMILY, DEFAULT_CELL_FONT_SIZE_PT } from '../autoFitColumn';

type Facade = any;

export interface Box4 {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

export interface ExcelHostCallbacks {
  msgBox(prompt: string, buttons: number, title: string): number;
  inputBox(prompt: string, title: string, defaultValue: string): string;
  statusBar(text: string): void;
  save(): void;
  printSheet?(): void;
  shapes?: ShapeStore;
  calculation?: CalculationHooks;
}

export type ShapeInfo = { id: string; name: string; kind: 'button' | 'text' | 'picture'; visible: boolean };

export interface ShapeStore {
  list(sheetId: string): ShapeInfo[];
  setVisible(sheetId: string, id: string, visible: boolean): void;
  remove(sheetId: string, id: string): void;
}

const XL_CALCULATION_MANUAL = -4135;
const SHAPE_TYPE_CODES: Record<ShapeInfo['kind'], number> = { button: 8, picture: 13, text: 17 };

const MAX_SCAN = 200_000;
const ALIGN_TO_UNIVER: Record<number, number> = { [-4131]: 1, [-4108]: 2, [-4152]: 3, 1: 0, [-4130]: 4, 7: 2 };
const ALIGN_FROM_UNIVER: Record<number, number> = { 0: 1, 1: -4131, 2: -4108, 3: -4152, 4: -4130 };
const VALIGN_TO_UNIVER: Record<number, number> = { [-4160]: 1, [-4108]: 2, [-4107]: 3 };
const VALIGN_FROM_UNIVER: Record<number, number> = { 0: -4107, 1: -4160, 2: -4108, 3: -4107 };

export const colLabel = (index: number): string => {
  let text = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) text = String.fromCharCode(65 + ((value - 1) % 26)) + text;
  return text;
};

const colIndex = (letters: string): number => {
  let result = 0;
  for (const char of letters.toUpperCase()) result = result * 26 + (char.charCodeAt(0) - 64);
  return result - 1;
};

export function parseAddress(text: string, maxRows: number, maxColumns: number): { sheet?: string; box: Box4 } | null {
  let raw = text.trim();
  let sheet: string | undefined;
  const bang = raw.lastIndexOf('!');
  if (bang > 0) {
    sheet = raw.slice(0, bang).replace(/^'|'$/g, '');
    raw = raw.slice(bang + 1);
  }
  raw = raw.split(',')[0].replace(/\$/g, '').toUpperCase().trim();
  const parts = raw.split(':');
  if (parts.length > 2) return null;
  const parsePart = (part: string) => {
    const cell = /^([A-Z]{1,3})(\d+)$/.exec(part);
    if (cell) return { r: Number(cell[2]) - 1, c: colIndex(cell[1]), kind: 'cell' as const };
    if (/^[A-Z]{1,3}$/.test(part)) return { r: -1, c: colIndex(part), kind: 'col' as const };
    if (/^\d+$/.test(part)) return { r: Number(part) - 1, c: -1, kind: 'row' as const };
    return null;
  };
  const first = parsePart(parts[0]);
  const second = parts[1] ? parsePart(parts[1]) : first;
  if (!first || !second || first.kind !== second.kind) return null;
  if (first.kind === 'col') return { sheet, box: { r0: 0, r1: maxRows - 1, c0: Math.min(first.c, second.c), c1: Math.max(first.c, second.c) } };
  if (first.kind === 'row') return { sheet, box: { r0: Math.min(first.r, second.r), r1: Math.max(first.r, second.r), c0: 0, c1: maxColumns - 1 } };
  return { sheet, box: { r0: Math.min(first.r, second.r), r1: Math.max(first.r, second.r), c0: Math.min(first.c, second.c), c1: Math.max(first.c, second.c) } };
}

export function boxAddress(box: Box4, rowAbsolute = true, columnAbsolute = true): string {
  const cell = (r: number, c: number) => `${columnAbsolute ? '$' : ''}${colLabel(c)}${rowAbsolute ? '$' : ''}${r + 1}`;
  const start = cell(box.r0, box.c0);
  return box.r0 === box.r1 && box.c0 === box.c1 ? start : `${start}:${cell(box.r1, box.c1)}`;
}

const ERROR_TEXTS: Record<number, string> = { 2000: '#NULL!', 2007: '#DIV/0!', 2015: '#VALUE!', 2023: '#REF!', 2029: '#NAME?', 2036: '#NUM!', 2042: '#N/A', 2045: '#SPILL!', 2050: '#CALC!' };
const ERROR_CODES = new Map(Object.entries(ERROR_TEXTS).map(([code, text]) => [text, Number(code)]));
const cellText = (value: VbaValue): string => (value instanceof VbaErrorValue ? (ERROR_TEXTS[value.code] ?? '#VALUE!') : toStr(value ?? ''));

const worksheetError = (message: string, code = 2042): VbaError => {
  const error = new VbaError(1004, message);
  error.cellError = code;
  return error;
};

const toCellInput = (value: VbaValue): unknown => {
  const v = scalar(value);
  if (v === undefined || v === null) return { v: null, f: null, p: null };
  if (v instanceof VbaDate) return v.serial;
  if (v instanceof VbaErrorValue) return cellText(v);
  if (typeof v === 'string' && v.startsWith('=') && v.length > 1) return { f: v };
  if (typeof v === 'string' && v[0] === "'") return { v: v.slice(1), t: 4, f: null, p: null };
  return v;
};

const fromCell = (value: unknown): VbaValue => {
  if (value === null || value === undefined || value === '') return undefined;
  if (typeof value === 'string' && value[0] === '#') {
    const code = ERROR_CODES.get(value);
    if (code !== undefined) return new VbaErrorValue(code);
  }
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value;
  return String(value);
};

const toRect = (box: Box4): CellRect => ({ startRow: box.r0, endRow: box.r1, startColumn: box.c0, endColumn: box.c1 });
const fromRect = (rect: CellRect): Box4 => ({ r0: rect.startRow, r1: rect.endRow, c0: rect.startColumn, c1: rect.endColumn });

export function mergeAreas(boxes: Box4[]): Box4[] {
  const areas: Box4[] = [];
  for (const box of boxes) {
    let pieces = [toRect(box)];
    for (const area of areas) {
      if (!pieces.length) break;
      if (area.r0 > box.r1 || area.r1 < box.r0 || area.c0 > box.c1 || area.c1 < box.c0) continue;
      pieces = pieces.flatMap((piece) => subtractRect(piece, toRect(area)));
    }
    for (const piece of pieces.map(fromRect)) {
      const last = areas[areas.length - 1];
      if (last && last.c0 === piece.c0 && last.c1 === piece.c1 && last.r1 + 1 === piece.r0) last.r1 = piece.r1;
      else if (last && last.r0 === piece.r0 && last.r1 === piece.r1 && last.c1 + 1 === piece.c0) last.c1 = piece.c1;
      else areas.push({ ...piece });
    }
  }
  return areas;
}

const fromRaw = (cell: any): VbaValue => (cell?.t === 3 ? cell.v === true || cell.v === 1 || cell.v === 'TRUE' : fromCell(cell?.v));

type FindRequest = { matches: (text: string) => boolean; isFormula: boolean; isByColumns: boolean };

export class ExcelModel {
  readonly api: Facade;
  readonly callbacks: ExcelHostCallbacks;
  readonly application: ApplicationObject;
  readonly calculation: CalculationGate;
  clipboard: { ws: Facade; box: Box4; isCut?: boolean } | null = null;
  lastFind: FindRequest | null = null;

  constructor(api: Facade, callbacks: ExcelHostCallbacks) {
    this.api = api;
    this.callbacks = callbacks;
    this.calculation = new CalculationGate(api, callbacks.calculation);
    this.application = new ApplicationObject(this);
  }

  private readonly pendingRowVisibility = new Map<string, { sheet: Facade; rows: Map<number, boolean> }>();

  queueRowVisibility(sheet: Facade, start: number, count: number, isHidden: boolean) {
    const key = String(sheet.getSheetId());
    const entry = this.pendingRowVisibility.get(key) ?? { sheet, rows: new Map<number, boolean>() };
    for (let row = start; row < start + count; row++) entry.rows.set(row, isHidden);
    this.pendingRowVisibility.set(key, entry);
  }

  isRowHidden(sheet: Facade, row: number): boolean {
    const pending = this.pendingRowVisibility.get(String(sheet.getSheetId()))?.rows.get(row);
    return pending ?? (this.isRowHiddenNow(sheet, row) || sheet.getSheet?.()?.getRowFiltered?.(row) === true);
  }

  private isRowHiddenNow(sheet: Facade, row: number): boolean {
    const isVisible = sheet.getSheet?.()?.getRowRawVisible?.(row);
    return typeof isVisible === 'boolean' ? !isVisible : sheet.getRowHeight(row) === 0;
  }

  flushRowVisibility() {
    const entries = [...this.pendingRowVisibility.values()];
    this.pendingRowVisibility.clear();
    for (const { sheet, rows } of entries) {
      const ordered = [...rows.entries()].filter(([row, isHidden]) => this.isRowHiddenNow(sheet, row) !== isHidden).sort((a, b) => a[0] - b[0]);
      let index = 0;
      while (index < ordered.length) {
        const [start, isHidden] = ordered[index];
        let length = 1;
        while (index + length < ordered.length && ordered[index + length][0] === start + length && ordered[index + length][1] === isHidden) length += 1;
        if (isHidden) sheet.hideRows(start, length);
        else sheet.showRows(start, length);
        index += length;
      }
    }
  }

  private readonly windowSplits = new Map<string, { splitrow: number; splitcolumn: number }>();
  private readonly sorts = new Map<string, SortObject>();

  windowSplit(sheetId: string): { splitrow: number; splitcolumn: number } {
    const split = this.windowSplits.get(sheetId) ?? { splitrow: 0, splitcolumn: 0 };
    this.windowSplits.set(sheetId, split);
    return split;
  }

  sortOf(sheetId: string): SortObject {
    const sort = this.sorts.get(sheetId) ?? new SortObject();
    this.sorts.set(sheetId, sort);
    return sort;
  }

  workbook(): Facade {
    const workbook = this.api.getActiveWorkbook();
    if (!workbook) throw new VbaError(1004, 'Không có bảng tính đang mở');
    return workbook;
  }

  activeSheet(): WorksheetObject {
    return new WorksheetObject(this, this.workbook().getActiveSheet());
  }

  sheetById(sheetId: string): WorksheetObject | null {
    const sheet = (this.workbook().getSheets() as Facade[]).find((item) => item.getSheetId() === sheetId);
    return sheet ? new WorksheetObject(this, sheet) : null;
  }

  rangeOn(sheetId: string, box: Box4): RangeObject | null {
    const sheet = this.sheetById(sheetId);
    return sheet ? new RangeObject(this, sheet.sheet, box) : null;
  }

  sheetByKey(key: VbaValue): WorksheetObject {
    const workbook = this.workbook();
    const sheets: Facade[] = workbook.getSheets();
    const v = scalar(key);
    if (typeof v === 'number') {
      const sheet = sheets[toInteger(v) - 1];
      if (!sheet) throw new VbaError(9, `Không có trang tính thứ ${v}`);
      return new WorksheetObject(this, sheet);
    }
    const name = toStr(v).toLowerCase();
    const sheet = sheets.find((item) => String(item.getSheetName()).toLowerCase() === name);
    if (!sheet) throw new VbaError(9, `Không có trang tính tên "${toStr(v)}"`);
    return new WorksheetObject(this, sheet);
  }

  rangeFromAddress(text: string, fallback: WorksheetObject): RangeObject {
    const sheet = fallback.sheet;
    if (text.includes(',') && !text.includes("'")) {
      const parts = text.split(',').map((part) => this.rangeFromAddress(part, fallback));
      return new RangeObject(this, parts[0].sheet, parts[0].box, 'cells', parts.flatMap((part) => part.areas));
    }
    const parsed = parseAddress(text, sheet.getMaxRows(), sheet.getMaxColumns());
    if (!parsed) {
      const named = this.definedName(text);
      if (named) return named;
      throw new VbaError(1004, `Địa chỉ "${text}" không hợp lệ`);
    }
    const target = parsed.sheet ? this.sheetByKey(parsed.sheet) : fallback;
    return new RangeObject(this, target.sheet, parsed.box);
  }

  private definedName(name: string): RangeObject | null {
    try {
      const formula: string | undefined = this.workbook().getDefinedName?.(name)?.getFormulaOrRefString?.();
      if (!formula) return null;
      const clean = formula.replace(/^=/, '');
      const parsed = parseAddress(clean, 1_048_576, 16_384);
      if (!parsed) return null;
      const target = parsed.sheet ? this.sheetByKey(parsed.sheet) : this.activeSheet();
      return new RangeObject(this, target.sheet, parsed.box);
    } catch {
      return null;
    }
  }

  rangeFromArgs(args: VbaArgs, sheet: WorksheetObject): RangeObject {
    const first = arg(args, 0, 'cell1');
    const second = arg(args, 1, 'cell2');
    const firstRange = first instanceof RangeObject ? first : this.rangeFromAddress(toStr(first), sheet);
    if (isMissing(second)) return firstRange;
    const secondRange = second instanceof RangeObject ? second : this.rangeFromAddress(toStr(second), sheet);
    return new RangeObject(this, firstRange.sheet, {
      r0: Math.min(firstRange.box.r0, secondRange.box.r0),
      c0: Math.min(firstRange.box.c0, secondRange.box.c0),
      r1: Math.max(firstRange.box.r1, secondRange.box.r1),
      c1: Math.max(firstRange.box.c1, secondRange.box.c1),
    });
  }

  cellsOf(sheet: Facade, base: Box4, args: VbaArgs): RangeObject {
    if (!args.values.length) return new RangeObject(this, sheet, base);
    const rowValue = arg(args, 0, 'rowindex');
    const columnValue = arg(args, 1, 'columnindex');
    const width = base.c1 - base.c0 + 1;
    if (isMissing(columnValue)) {
      const index = toInteger(rowValue) - 1;
      const r = base.r0 + Math.floor(index / width);
      const c = base.c0 + (index % width);
      return new RangeObject(this, sheet, { r0: r, r1: r, c0: c, c1: c });
    }
    const r = base.r0 + toInteger(rowValue) - 1;
    const columnScalar = scalar(columnValue);
    const c = typeof columnScalar === 'string' && /^[a-z]+$/i.test(columnScalar) ? base.c0 + colIndex(columnScalar) : base.c0 + toInteger(columnScalar) - 1;
    if (r < 0 || c < 0) throw new VbaError(1004, 'Chỉ số hàng hoặc cột phải từ 1 trở lên');
    return new RangeObject(this, sheet, { r0: r, r1: r, c0: c, c1: c });
  }

  selectionRange(): RangeObject {
    const sheet = this.workbook().getActiveSheet();
    const active = sheet.getSelection()?.getActiveRange()?.getRange();
    if (!active) return new RangeObject(this, sheet, { r0: 0, c0: 0, r1: 0, c1: 0 });
    return new RangeObject(this, sheet, { r0: active.startRow, c0: active.startColumn, r1: active.endRow, c1: active.endColumn });
  }

  activeCell(): RangeObject {
    const sheet = this.workbook().getActiveSheet();
    const selection = sheet.getSelection();
    const current = selection?.getCurrentCell?.();
    if (current && typeof current.actualRow === 'number') {
      return new RangeObject(this, sheet, { r0: current.actualRow, r1: current.actualRow, c0: current.actualColumn, c1: current.actualColumn });
    }
    const range = this.selectionRange();
    return new RangeObject(this, sheet, { r0: range.box.r0, r1: range.box.r0, c0: range.box.c0, c1: range.box.c0 });
  }
}

class PassiveObject extends VbaObject {
  readonly typeName: string;
  private readonly onCall: (() => void) | undefined;
  constructor(typeName: string, onCall?: () => void) {
    super();
    this.typeName = typeName;
    this.onCall = onCall;
  }
  get(): VbaValue {
    this.onCall?.();
    return undefined;
  }
  set(): boolean {
    return true;
  }
  defaultGet(): VbaValue {
    return this;
  }
}

const R1C1_REFERENCE = /(?<![A-Za-z0-9_.!$])R(\[-?\d+\]|\d+)?C(\[-?\d+\]|\d+)?(?![A-Za-z0-9_(])/g;

function r1c1Part(part: string | undefined, origin: number, toText: (index: number) => string): string | null {
  if (!part) return toText(origin);
  const index = part.startsWith('[') ? origin + Number(part.slice(1, -1)) : Number(part) - 1;
  if (index < 0) return null;
  return part.startsWith('[') ? toText(index) : `$${toText(index)}`;
}

export function r1c1ToA1(formula: string, row: number, column: number): string {
  return formula
    .split('"')
    .map((segment, index) =>
      index % 2
        ? segment
        : segment.replace(R1C1_REFERENCE, (whole, rowPart: string | undefined, columnPart: string | undefined) => {
            const rowText = r1c1Part(rowPart, row, (value) => String(value + 1));
            const columnText = r1c1Part(columnPart, column, colLabel);
            return rowText === null || columnText === null ? whole : `${columnText}${rowText}`;
          }),
    )
    .join('"');
}

const A1_REFERENCE = /(?<![A-Za-z0-9_.$])(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d{0,6})(?![A-Za-z0-9_(.!])/g;

export function a1ToR1c1(formula: string, row: number, column: number): string {
  const part = (letter: string, isAbsolute: boolean, index: number, origin: number) => (isAbsolute ? `${letter}${index + 1}` : index === origin ? letter : `${letter}[${index - origin}]`);
  return formula
    .split(/("[^"]*"|'[^']*')/)
    .map((segment, index) =>
      index % 2
        ? segment
        : segment.replace(A1_REFERENCE, (_whole, columnMark: string, letters: string, rowMark: string, digits: string) => `${part('R', !!rowMark, Number(digits) - 1, row)}${part('C', !!columnMark, colIndex(letters), column)}`),
    )
    .join('');
}

const THEME_COLORS = ['#FFFFFF', '#000000', '#E7E6E6', '#44546A', '#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47', '#0563C1', '#954F72'];

const tintColor = (hex: string, tint: number): string => {
  const mix = (channel: number) => Math.round(tint < 0 ? channel * (1 + tint) : channel + (255 - channel) * tint);
  return `#${[1, 3, 5].map((at) => mix(parseInt(hex.slice(at, at + 2), 16)).toString(16).padStart(2, '0')).join('')}`;
};

class PropertyBag extends VbaObject {
  readonly typeName: string;
  private readonly values = new Map<string, VbaValue>();
  constructor(typeName: string, initial: Record<string, VbaValue> = {}) {
    super();
    this.typeName = typeName;
    for (const [key, value] of Object.entries(initial)) this.values.set(key, value);
  }
  get(name: string, args: VbaArgs): VbaValue {
    if (this.values.has(name)) return this.values.get(name);
    return super.get(name, args);
  }
  set(name: string, _args: VbaArgs, value: VbaValue): boolean {
    this.values.set(name, value);
    return true;
  }
}

const aggregateValues = (args: VbaArgs): VbaValue[] =>
  args.values.flatMap((value) => {
    if (value instanceof RangeObject) return value.valueList();
    if (value instanceof VbaArray) return value.data;
    if (isMissing(value)) return [];
    return [scalar(value)];
  });

const listedNumbers = (args: VbaArgs): number[] => aggregateValues(args).flatMap((value) => (typeof value === 'number' ? [value] : value instanceof VbaDate ? [value.serial] : []));

const numbersOf = (args: VbaArgs): number[] => {
  const failed = aggregateValues(args).find((value) => value instanceof VbaErrorValue);
  if (failed instanceof VbaErrorValue) throw worksheetError(`Vùng tính có ô lỗi ${cellText(failed)}`, failed.code);
  return listedNumbers(args);
};

const wildcardPattern = (text: string, isWhole = true, isCaseSensitive = false): RegExp => {
  const source = text.replace(/~([*?~])|([*?])|([.+^${}()|[\]\\~])/g, (_all, escaped: string | undefined, wildcard: string | undefined, special: string | undefined) => {
    if (wildcard) return wildcard === '*' ? '[\\s\\S]*' : '[\\s\\S]';
    return `\\${escaped ?? special}`;
  });
  return new RegExp(isWhole ? `^${source}$` : source, isCaseSensitive ? '' : 'i');
};

const valueKind = (value: VbaValue): string => (value instanceof VbaDate ? 'number' : value instanceof VbaErrorValue ? 'error' : typeof value);

const exactMatcher = (lookup: VbaValue): ((value: VbaValue) => boolean) => {
  if (typeof lookup === 'string' && /[*?~]/.test(lookup)) {
    const pattern = wildcardPattern(lookup);
    return (value) => typeof value === 'string' && pattern.test(value);
  }
  return (value) => value !== undefined && valueKind(value) !== 'error' && compareValues(value, lookup, true) === 0;
};

const approximateIndex = (list: VbaValue[], lookup: VbaValue, isAscending: boolean): number => {
  const kind = valueKind(lookup);
  let index = -1;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === undefined || list[i] === '' || valueKind(list[i]) !== kind) continue;
    const order = compareValues(list[i], lookup, true);
    if (isAscending ? order > 0 : order < 0) break;
    index = i;
  }
  return index;
};

const lookupValue = (value: VbaValue): VbaValue => {
  const lookup = scalar(value);
  if (lookup instanceof VbaErrorValue) throw worksheetError(`Giá trị tra cứu là lỗi ${cellText(lookup)}`, lookup.code);
  return lookup;
};

const cleanNumber = (value: number): number => (Number.isFinite(value) ? Number(value.toPrecision(15)) : value);
const roundHalfAway = (value: number): number => Math.sign(value) * Math.round(cleanNumber(Math.abs(value)));
const scaleBy = (value: number, digits: number): number => cleanNumber(value * 10 ** digits);
const extremum = (values: number[], pick: (a: number, b: number) => number, empty: number): number => (values.length ? values.reduce(pick) : empty);

const criteriaMatcher = (criteria: VbaValue): ((value: VbaValue) => boolean) => {
  const text = cellText(scalar(criteria));
  const match = /^(<=|>=|<>|=|<|>)(.*)$/.exec(text);
  if (match) {
    const operand = match[2];
    if ((match[1] === '=' || match[1] === '<>') && /[*?~]/.test(operand)) {
      const pattern = wildcardPattern(operand);
      const isEqual = match[1] === '=';
      return (value) => (typeof value === 'string' && pattern.test(value)) === isEqual;
    }
    const numeric = tryNumber(operand);
    return (value) => {
      if (numeric !== null && typeof value !== 'number' && operand.trim() !== '') {
        const isSame = typeof value === 'string' && tryNumber(value) === numeric;
        return match[1] === '=' ? isSame : match[1] === '<>' && !isSame;
      }
      const comparison = numeric !== null && typeof value === 'number' ? compareValues(value, numeric, true) : compareValues(cellText(value), operand, true);
      switch (match[1]) {
        case '=':
          return comparison === 0;
        case '<>':
          return comparison !== 0;
        case '<':
          return comparison < 0;
        case '>':
          return comparison > 0;
        case '<=':
          return comparison <= 0;
        default:
          return comparison >= 0;
      }
    };
  }
  if (/[*?~]/.test(text)) {
    const pattern = wildcardPattern(text);
    return (value) => typeof value === 'string' && pattern.test(value);
  }
  if (ERROR_CODES.has(text)) return (value) => value instanceof VbaErrorValue && cellText(value) === text;
  return (value) => compareValues(value ?? '', criteria, true) === 0;
};

export class WorksheetFunctionObject extends VbaObject {
  readonly typeName = 'WorksheetFunction';
  get(name: string, args: VbaArgs): VbaValue {
    switch (name) {
      case 'sum':
        return numbersOf(args).reduce((total, value) => total + value, 0);
      case 'average': {
        const values = numbersOf(args);
        if (!values.length) throw worksheetError('Average: không có số nào', 2007);
        return values.reduce((total, value) => total + value, 0) / values.length;
      }
      case 'max':
        return extremum(numbersOf(args), (a, b) => Math.max(a, b), 0);
      case 'min':
        return extremum(numbersOf(args), (a, b) => Math.min(a, b), 0);
      case 'count':
        return listedNumbers(args).length;
      case 'counta':
        return aggregateValues(args).filter((value) => value !== undefined && value !== '').length;
      case 'countblank':
        return aggregateValues(args).filter((value) => value === undefined || value === '').length;
      case 'median': {
        const values = numbersOf(args).sort((a, b) => a - b);
        if (!values.length) throw worksheetError('Median: không có số nào', 2036);
        const middle = Math.floor(values.length / 2);
        return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
      }
      case 'large':
      case 'small': {
        const values = numbersOf({ values: [args.values[0]], names: [undefined] }).sort((a, b) => (name === 'large' ? b - a : a - b));
        const k = toInteger(arg(args, 1));
        if (k < 1 || k > values.length) throw worksheetError(`${name}: k ngoài phạm vi`, 2036);
        return values[k - 1];
      }
      case 'countif': {
        const matcher = criteriaMatcher(arg(args, 1));
        return aggregateValues({ values: [args.values[0]], names: [undefined] }).filter((value) => matcher(value)).length;
      }
      case 'sumif': {
        const matcher = criteriaMatcher(arg(args, 1));
        const criteriaValues = aggregateValues({ values: [args.values[0]], names: [undefined] });
        const sumSource = isMissing(arg(args, 2)) ? criteriaValues : aggregateValues({ values: [args.values[2]], names: [undefined] });
        return criteriaValues.reduce<number>((total, value, index) => total + (matcher(value) ? tryNumber(sumSource[index] ?? 0) ?? 0 : 0), 0);
      }
      case 'match': {
        const lookup = lookupValue(arg(args, 0));
        const list = aggregateValues({ values: [args.values[1]], names: [undefined] });
        const matchType = isMissing(arg(args, 2)) ? 1 : toInteger(arg(args, 2));
        const index = matchType === 0 ? list.findIndex(exactMatcher(lookup)) : approximateIndex(list, lookup, matchType > 0);
        if (index < 0) throw worksheetError(`Match: không tìm thấy "${toStr(lookup)}"`);
        return index + 1;
      }
      case 'vlookup': {
        const lookup = lookupValue(arg(args, 0));
        const table = arg(args, 1);
        const column = toInteger(arg(args, 2));
        const rows = table instanceof RangeObject ? table.valueRows() : table instanceof VbaArray ? table.rows() : [];
        const approximate = isMissing(arg(args, 3)) ? true : toBool(arg(args, 3));
        const keys = rows.map((item) => item[0]);
        const row = rows[approximate ? approximateIndex(keys, lookup, true) : keys.findIndex(exactMatcher(lookup))];
        if (!row) throw worksheetError(`VLookup: không tìm thấy "${toStr(lookup)}"`);
        if (column < 1 || column > row.length) throw worksheetError('VLookup: chỉ số cột nằm ngoài bảng', 2023);
        return row[column - 1];
      }
      case 'index': {
        const source = arg(args, 0);
        const rows = source instanceof RangeObject ? source.valueRows() : source instanceof VbaArray ? source.rows() : [];
        const hasColumn = !isMissing(arg(args, 2));
        const first = isMissing(arg(args, 1)) ? 0 : toInteger(arg(args, 1));
        const isRowVector = rows.length === 1 && !hasColumn;
        const r = isRowVector ? 1 : first;
        const width = rows[0]?.length ?? 0;
        const c = isRowVector ? first : hasColumn ? toInteger(arg(args, 2)) : width === 1 ? 1 : 0;
        if (r < 0 || c < 0 || r > rows.length || c > width) throw worksheetError('Index: vượt phạm vi', 2023);
        if (r && c) return rows[r - 1][c - 1];
        const picked = (r ? [rows[r - 1]] : rows).map((item): VbaValue[] => (c ? [item[c - 1]] : item));
        return r ? VbaArray.fromList(picked[0], 1) : VbaArray.fromGrid(picked);
      }
      case 'round':
        return cleanNumber(roundHalfAway(scaleBy(toNumber(arg(args, 0)), toInteger(arg(args, 1)))) / 10 ** toInteger(arg(args, 1)));
      case 'roundup': {
        const digits = toInteger(arg(args, 1));
        const value = toNumber(arg(args, 0));
        return cleanNumber((Math.sign(value) * Math.ceil(Math.abs(scaleBy(value, digits)))) / 10 ** digits);
      }
      case 'rounddown': {
        const digits = toInteger(arg(args, 1));
        const value = toNumber(arg(args, 0));
        return cleanNumber((Math.sign(value) * Math.floor(Math.abs(scaleBy(value, digits)))) / 10 ** digits);
      }
      case 'ceiling':
      case 'ceiling_math': {
        const step = isMissing(arg(args, 1)) ? 1 : toNumber(arg(args, 1));
        if (step === 0) return 0;
        return cleanNumber(Math.ceil(cleanNumber(toNumber(arg(args, 0)) / step)) * step);
      }
      case 'floor':
      case 'floor_math': {
        const step = isMissing(arg(args, 1)) ? 1 : toNumber(arg(args, 1));
        if (step === 0) throw worksheetError('Floor: bội số phải khác 0', 2007);
        return cleanNumber(Math.floor(cleanNumber(toNumber(arg(args, 0)) / step)) * step);
      }
      case 'power':
        return toNumber(arg(args, 0)) ** toNumber(arg(args, 1));
      case 'text':
        return vbaFormat(arg(args, 0), toStr(arg(args, 1)));
      case 'trim':
        return toStr(arg(args, 0)).trim().replace(/\s+/g, ' ');
      case 'proper':
        return toStr(arg(args, 0)).toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase());
      case 'isnumber':
        return typeof scalar(arg(args, 0)) === 'number';
      case 'istext':
        return typeof scalar(arg(args, 0)) === 'string';
      case 'and':
        return aggregateValues(args).every((value) => toBool(value ?? false));
      case 'or':
        return aggregateValues(args).some((value) => toBool(value ?? false));
      case 'mround': {
        const multiple = toNumber(arg(args, 1));
        if (multiple === 0) return 0;
        return cleanNumber(roundHalfAway(toNumber(arg(args, 0)) / multiple) * multiple);
      }
      case 'transpose': {
        const source = arg(args, 0);
        const rows: VbaValue[][] = source instanceof RangeObject ? source.valueRows() : source instanceof VbaArray ? source.rows() : [[scalar(source)]];
        const columns = rows[0]?.length ?? 0;
        return VbaArray.fromGrid(Array.from({ length: columns }, (_, c): VbaValue[] => rows.map((row) => row[c])));
      }
      default:
        throw new VbaError(438, `WorksheetFunction.${name} chưa được hỗ trợ trong 23 Sheets`);
    }
  }
}

export class ApplicationObject extends VbaObject {
  readonly typeName = 'Application';
  private readonly model: ExcelModel;
  private readonly settings = new Map<string, VbaValue>([
    ['screenupdating', true],
    ['displayalerts', true],
    ['enableevents', true],
    ['calculation', -4105],
    ['statusbar', false],
    ['cutcopymode', false],
    ['asktoupdatelinks', true],
  ]);
  private readonly worksheetFunction = new WorksheetFunctionObject();

  constructor(model: ExcelModel) {
    super();
    this.model = model;
  }

  hasGlobal(name: string): boolean {
    return GLOBAL_MEMBERS.has(name);
  }

  get eventsEnabled(): boolean {
    return toBool(this.settings.get('enableevents') ?? true);
  }

  get(name: string, args: VbaArgs): VbaValue {
    const model = this.model;
    switch (name) {
      case 'application':
        return this;
      case 'activeworkbook':
      case 'thisworkbook':
        return new WorkbookObject(model);
      case 'workbooks':
        return new WorkbooksObject(model, args);
      case 'dialogs':
        return new PassiveObject('Dialog', () => model.callbacks.printSheet?.());
      case 'getsaveasfilename': {
        const initial = arg(args, 0, 'initialfilename');
        return isMissing(initial) ? '23-Sheets.pdf' : toStr(initial);
      }
      case 'activesheet':
        return model.activeSheet();
      case 'worksheets':
      case 'sheets':
        return args.values.length ? model.sheetByKey(arg(args, 0)) : new SheetsObject(model);
      case 'range':
        return model.rangeFromArgs(args, model.activeSheet());
      case 'cells': {
        const sheet = model.activeSheet();
        return model.cellsOf(sheet.sheet, sheet.fullBox(), args);
      }
      case 'rows':
        return model.activeSheet().get('rows', args);
      case 'columns':
        return model.activeSheet().get('columns', args);
      case 'activecell':
        return model.activeCell();
      case 'selection':
        return model.selectionRange();
      case 'worksheetfunction':
        return this.worksheetFunction;
      case 'activewindow':
        return new WindowObject(model);
      case 'international': {
        const index = toInteger(arg(args, 0));
        if (index === 3) return '.';
        if (index === 4) return ',';
        if (index === 5) return ',';
        return undefined;
      }
      case 'intersect': {
        const ranges = args.values.filter((value): value is RangeObject => value instanceof RangeObject);
        if (!ranges.length) return NOTHING;
        if (ranges.some((range) => range.sheet.getSheetId() !== ranges[0].sheet.getSheetId())) throw new VbaError(1004, 'Intersect chỉ nhận các vùng trên cùng một trang tính');
        const boxes = ranges.slice(1).reduce<Box4[]>(
          (current, range) =>
            current.flatMap((left) =>
              range.areas.flatMap((right) => {
                const next = { r0: Math.max(left.r0, right.r0), c0: Math.max(left.c0, right.c0), r1: Math.min(left.r1, right.r1), c1: Math.min(left.c1, right.c1) };
                return next.r0 > next.r1 || next.c0 > next.c1 ? [] : [next];
              }),
            ),
          ranges[0].areas,
        );
        return boxes.length ? new RangeObject(model, ranges[0].sheet, boxes[0], 'cells', boxes) : NOTHING;
      }
      case 'union': {
        const ranges = args.values.filter((value): value is RangeObject => value instanceof RangeObject);
        if (!ranges.length) throw new VbaError(5, 'Union cần ít nhất một vùng');
        if (ranges.some((range) => range.sheet.getSheetId() !== ranges[0].sheet.getSheetId())) throw new VbaError(1004, 'Union chỉ nhận các vùng trên cùng một trang tính');
        const areas = mergeAreas(ranges.flatMap((range) => range.areas));
        const iterateAs = ranges.every((range) => range.iterateAs === ranges[0].iterateAs) ? ranges[0].iterateAs : 'cells';
        return new RangeObject(model, ranges[0].sheet, areas[0], iterateAs, areas);
      }
      case 'inputbox': {
        const answer = model.callbacks.inputBox(toStr(arg(args, 0, 'prompt')), isMissing(arg(args, 1, 'title')) ? '23 Sheets' : toStr(arg(args, 1, 'title')), isMissing(arg(args, 2, 'default')) ? '' : toStr(arg(args, 2, 'default')));
        const type = arg(args, 7, 'type');
        if (!isMissing(type) && toInteger(type) === 8 && answer) return model.rangeFromAddress(answer, model.activeSheet());
        if (!isMissing(type) && toInteger(type) === 1) return tryNumber(answer) ?? false;
        return answer;
      }
      case 'calculate':
      case 'calculatefull':
      case 'calculatefullrebuild':
        model.calculation.force();
        return undefined;
      case 'calculation':
        return model.calculation.isManual ? XL_CALCULATION_MANUAL : this.settings.get(name);
      case 'calculationstate':
        model.calculation.require();
        return 0;
      case 'wait':
      case 'ontime':
      case 'volatile':
      case 'quit':
      case 'goto':
        return undefined;
      case 'inchestopoints':
        return toNumber(arg(args, 0, 'inches')) * 72;
      case 'centimeterstopoints':
        return (toNumber(arg(args, 0, 'centimeters')) * 72) / 2.54;
      case 'username':
        return '23 Sheets';
      case 'version':
        return '16.0';
      case 'name':
        return '23 Sheets';
      case 'operatingsystem':
        return typeof navigator !== 'undefined' ? navigator.platform : 'Windows';
      case 'pathseparator':
        return '\\';
      case 'evaluate':
        return evaluateText(model, toStr(arg(args, 0)));
      default:
        if (this.settings.has(name)) return this.settings.get(name);
        if (WORKSHEET_FUNCTION_NAMES.has(name)) {
          try {
            return this.worksheetFunction.get(name, args);
          } catch (error) {
            if (error instanceof VbaError && error.cellError !== null) return new VbaErrorValue(error.cellError);
            throw error;
          }
        }
        return super.get(name, args);
    }
  }

  set(name: string, _args: VbaArgs, value: VbaValue): boolean {
    if (name === 'statusbar') {
      this.model.callbacks.statusBar(value === false ? '' : toStr(value));
      this.settings.set(name, value);
      return true;
    }
    if (name === 'calculation') {
      const mode = toInteger(value);
      this.settings.set(name, mode === XL_CALCULATION_MANUAL ? -4105 : mode);
      this.model.calculation.setManual(mode === XL_CALCULATION_MANUAL);
      return true;
    }
    if (name === 'cutcopymode') {
      if (!toBool(value ?? false)) this.model.clipboard = null;
      return true;
    }
    if (this.settings.has(name) || ['screenupdating', 'displayalerts', 'enableevents', 'calculation', 'asktoupdatelinks', 'displaystatusbar', 'cursor'].includes(name)) {
      this.settings.set(name, value);
      return true;
    }
    return false;
  }
}

const WORKSHEET_FUNCTION_NAMES = new Set([
  'sum', 'average', 'max', 'min', 'count', 'counta', 'countblank', 'median', 'large', 'small', 'countif', 'sumif', 'match', 'vlookup', 'index', 'round', 'roundup', 'rounddown',
  'ceiling', 'floor', 'power', 'text', 'trim', 'proper', 'isnumber', 'istext', 'and', 'or', 'mround', 'transpose',
]);

const GLOBAL_MEMBERS = new Set([
  'application', 'activeworkbook', 'thisworkbook', 'workbooks', 'activesheet', 'worksheets', 'sheets', 'range', 'cells', 'rows', 'columns',
  'activecell', 'selection', 'worksheetfunction', 'activewindow', 'intersect', 'union', 'calculate', 'evaluate', 'screenupdating',
]);

function evaluateText(model: ExcelModel, text: string): VbaValue {
  const clean = text.replace(/^=/, '').trim();
  const sheet = model.activeSheet();
  if (parseAddress(clean, sheet.sheet.getMaxRows(), sheet.sheet.getMaxColumns())) return model.rangeFromAddress(clean, sheet);
  const number = tryNumber(clean);
  if (number !== null) return number;
  if (/^".*"$/.test(clean)) return clean.slice(1, -1).replace(/""/g, '"');
  throw new VbaError(1004, `Evaluate chỉ hỗ trợ địa chỉ ô, số hoặc chuỗi; chưa tính được công thức "${text}"`);
}

export function evaluateBracketText(model: ExcelModel, text: string): VbaValue {
  return evaluateText(model, text);
}

class WindowObject extends VbaObject {
  readonly typeName = 'Window';
  private readonly model: ExcelModel;
  constructor(model: ExcelModel) {
    super();
    this.model = model;
  }
  get(name: string, args: VbaArgs): VbaValue {
    const sheet = this.model.workbook().getActiveSheet();
    switch (name) {
      case 'splitrow':
      case 'splitcolumn':
        return this.model.windowSplit(String(sheet.getSheetId()))[name];
      case 'freezepanes': {
        const freeze = sheet.getFreeze?.();
        return !!freeze && (freeze.xSplit > 0 || freeze.ySplit > 0);
      }
      case 'zoom':
        return 100;
      case 'activesheet':
      case 'selectedsheets':
        return this.model.activeSheet();
      case 'scrollrow':
      case 'scrollcolumn':
        return 1;
      default:
        return super.get(name, args);
    }
  }
  set(name: string, _args: VbaArgs, value: VbaValue): boolean {
    const sheet = this.model.workbook().getActiveSheet();
    if (name === 'freezepanes') {
      if (toBool(value ?? false)) {
        const split = this.model.windowSplit(String(sheet.getSheetId()));
        const active = this.model.activeCell().box;
        const cell = split.splitrow || split.splitcolumn ? { r0: split.splitrow, c0: split.splitcolumn } : active;
        sheet.setFreeze({ startRow: cell.r0, startColumn: cell.c0, xSplit: cell.c0, ySplit: cell.r0 });
      } else sheet.cancelFreeze();
      return true;
    }
    if (name === 'splitrow' || name === 'splitcolumn') {
      this.model.windowSplit(String(sheet.getSheetId()))[name] = Math.max(0, toInteger(value));
      return true;
    }
    if (name === 'scrollrow' || name === 'scrollcolumn' || name === 'zoom' || name === 'displaygridlines' || name === 'windowstate') return true;
    return false;
  }
}

class WorkbooksObject extends VbaObject {
  readonly typeName = 'Workbooks';
  private readonly model: ExcelModel;
  constructor(model: ExcelModel, _args: VbaArgs) {
    super();
    this.model = model;
  }
  get(name: string, args: VbaArgs): VbaValue {
    if (name === 'count') return 1;
    if (name === 'item') return new WorkbookObject(this.model);
    if (name === 'open' || name === 'add') throw new VbaError(1004, '23 Sheets chưa mở hoặc tạo bảng tính khác từ macro');
    return super.get(name, args);
  }
  defaultGet(): VbaValue {
    return new WorkbookObject(this.model);
  }
  items(): VbaValue[] {
    return [new WorkbookObject(this.model)];
  }
}

class WorkbookObject extends VbaObject {
  readonly typeName = 'Workbook';
  private readonly model: ExcelModel;
  constructor(model: ExcelModel) {
    super();
    this.model = model;
  }
  get(name: string, args: VbaArgs): VbaValue {
    const workbook = this.model.workbook();
    switch (name) {
      case 'name':
        return String(workbook.getName?.() ?? 'Bảng tính');
      case 'fullname':
      case 'path':
        return name === 'path' ? '' : String(workbook.getName?.() ?? '');
      case 'worksheets':
      case 'sheets':
        return args.values.length ? this.model.sheetByKey(arg(args, 0)) : new SheetsObject(this.model);
      case 'activesheet':
        return this.model.activeSheet();
      case 'save':
        this.model.calculation.require();
        this.model.callbacks.save();
        return undefined;
      case 'activate':
      case 'close':
        return undefined;
      case 'readonly':
        return false;
      case 'saveas':
      case 'savecopyas':
        throw new VbaError(1004, '23 Sheets chưa lưu bảng tính sang tệp khác từ macro; dùng nút Xuất trên ribbon');
      default:
        return super.get(name, args);
    }
  }
}

class SheetsObject extends VbaObject {
  readonly typeName = 'Sheets';
  private readonly model: ExcelModel;
  constructor(model: ExcelModel) {
    super();
    this.model = model;
  }
  get(name: string, args: VbaArgs): VbaValue {
    const workbook = this.model.workbook();
    switch (name) {
      case 'count':
        return workbook.getSheets().length;
      case 'item':
        return this.model.sheetByKey(arg(args, 0));
      case 'add': {
        const created = workbook.insertSheet();
        const before = arg(args, 0, 'before');
        const after = arg(args, 1, 'after');
        const sheets: Facade[] = workbook.getSheets();
        const reference = before instanceof WorksheetObject ? before : after instanceof WorksheetObject ? after : null;
        if (reference) {
          const referenceIndex = sheets.findIndex((sheet) => sheet.getSheetId() === reference.sheet.getSheetId());
          workbook.moveSheet?.(created, before instanceof WorksheetObject ? referenceIndex : referenceIndex + 1);
        }
        workbook.setActiveSheet(created);
        return new WorksheetObject(this.model, created);
      }
      default:
        return super.get(name, args);
    }
  }
  defaultGet(args: VbaArgs): VbaValue {
    if (!args.values.length) return super.defaultGet(args);
    return this.model.sheetByKey(arg(args, 0));
  }
  items(): VbaValue[] {
    return (this.model.workbook().getSheets() as Facade[]).map((sheet) => new WorksheetObject(this.model, sheet));
  }
}

class SortFieldsObject extends VbaObject {
  readonly typeName = 'SortFields';
  fields: Array<{ key: VbaValue; isDescending: boolean }> = [];
  get(name: string, args: VbaArgs): VbaValue {
    switch (name) {
      case 'clear':
        this.fields = [];
        return undefined;
      case 'count':
        return this.fields.length;
      case 'add':
      case 'add2': {
        const sortOn = arg(args, 1, 'sorton');
        const order = arg(args, 2, 'order');
        if (!isMissing(sortOn) && toInteger(sortOn) !== 0) throw new VbaError(1004, 'Chưa hỗ trợ sắp xếp theo màu ô, màu chữ hoặc biểu tượng');
        if (!isMissing(arg(args, 3, 'customorder'))) throw new VbaError(1004, 'Chưa hỗ trợ sắp xếp theo danh sách tự chọn');
        this.fields.push({ key: arg(args, 0, 'key'), isDescending: !isMissing(order) && toInteger(order) === 2 });
        return new PropertyBag('SortField');
      }
      default:
        return super.get(name, args);
    }
  }
}

class SortObject extends VbaObject {
  readonly typeName = 'Sort';
  private readonly sortFields = new SortFieldsObject();
  private range: RangeObject | null = null;
  private header = 2;
  private isHorizontal = false;
  get(name: string, args: VbaArgs): VbaValue {
    switch (name) {
      case 'sortfields':
        return this.sortFields;
      case 'header':
        return this.header;
      case 'setrange': {
        const range = arg(args, 0, 'rng');
        if (!(range instanceof RangeObject)) throw new VbaError(1004, 'SetRange cần một vùng ô');
        this.range = range;
        return undefined;
      }
      case 'apply':
        if (!this.range || !this.sortFields.fields.length) throw new VbaError(1004, 'Cần SetRange và ít nhất một SortFields trước khi Apply');
        if (this.isHorizontal) throw new VbaError(1004, 'Chưa hỗ trợ sắp xếp theo chiều ngang');
        this.range.sortByFields(this.sortFields.fields, this.header);
        return undefined;
      default:
        return super.get(name, args);
    }
  }
  set(name: string, _args: VbaArgs, value: VbaValue): boolean {
    if (name === 'header') this.header = toInteger(value);
    else if (name === 'orientation') this.isHorizontal = toInteger(value) === 2;
    else return name === 'matchcase' || name === 'sortmethod';
    return true;
  }
}

class ShapeObject extends VbaObject {
  readonly typeName = 'Shape';
  private readonly store: ShapeStore;
  private readonly sheetId: string;
  readonly info: ShapeInfo;
  constructor(store: ShapeStore, sheetId: string, info: ShapeInfo) {
    super();
    this.store = store;
    this.sheetId = sheetId;
    this.info = info;
  }
  get(name: string, args: VbaArgs): VbaValue {
    switch (name) {
      case 'name':
        return this.info.name;
      case 'visible':
        return (this.store.list(this.sheetId).find((item) => item.id === this.info.id) ?? this.info).visible;
      case 'type':
        return SHAPE_TYPE_CODES[this.info.kind];
      case 'delete':
        this.store.remove(this.sheetId, this.info.id);
        return undefined;
      default:
        return super.get(name, args);
    }
  }
  set(name: string, _args: VbaArgs, value: VbaValue): boolean {
    if (name !== 'visible') return false;
    const v = scalar(value);
    this.store.setVisible(this.sheetId, this.info.id, typeof v === 'boolean' ? v : toInteger(v) !== 0);
    return true;
  }
}

class ShapesObject extends VbaObject {
  readonly typeName = 'Shapes';
  private readonly store: ShapeStore | undefined;
  private readonly sheetId: string;
  constructor(store: ShapeStore | undefined, sheetId: string) {
    super();
    this.store = store;
    this.sheetId = sheetId;
  }
  private shapes(): ShapeObject[] {
    const store = this.store;
    return store ? store.list(this.sheetId).map((info) => new ShapeObject(store, this.sheetId, info)) : [];
  }
  items(): VbaValue[] {
    return this.shapes();
  }
  private pick(key: VbaValue): VbaValue {
    const all = this.shapes();
    const k = scalar(key);
    const found = typeof k === 'string' ? all.find((shape) => shape.info.name.toLowerCase() === k.toLowerCase()) : all[toInteger(k) - 1];
    if (!found) throw new VbaError(9, 'Không có hình "' + toStr(k) + '" trên trang tính');
    return found;
  }
  get(name: string, args: VbaArgs): VbaValue {
    if (name === 'count') return this.shapes().length;
    if (name === 'item') return this.pick(arg(args, 0));
    return super.get(name, args);
  }
  defaultGet(args: VbaArgs): VbaValue {
    if (!args.values.length) return super.defaultGet(args);
    return this.pick(arg(args, 0));
  }
}

export class WorksheetObject extends VbaObject {
  readonly typeName = 'Worksheet';
  readonly model: ExcelModel;
  readonly sheet: Facade;
  constructor(model: ExcelModel, sheet: Facade) {
    super();
    this.model = model;
    this.sheet = sheet;
  }

  fullBox(): Box4 {
    return { r0: 0, c0: 0, r1: this.sheet.getMaxRows() - 1, c1: this.sheet.getMaxColumns() - 1 };
  }

  hasMember(name: string): boolean {
    return name === 'range' || name === 'cells' || name === 'rows' || name === 'columns';
  }

  private indexArg(value: VbaValue, kind: 'row' | 'column'): { start: number; end: number } {
    const v = scalar(value);
    if (typeof v === 'string') {
      const parts = v.replace(/\$/g, '').split(':');
      const parse = (part: string) => (kind === 'row' ? Number(part) - 1 : colIndex(part));
      const start = parse(parts[0]);
      const end = parts[1] ? parse(parts[1]) : start;
      if (!Number.isFinite(start) || start < 0) throw new VbaError(1004, `Chỉ số ${kind === 'row' ? 'hàng' : 'cột'} "${v}" không hợp lệ`);
      return { start: Math.min(start, end), end: Math.max(start, end) };
    }
    const index = toInteger(v) - 1;
    return { start: index, end: index };
  }

  get(name: string, args: VbaArgs): VbaValue {
    const model = this.model;
    const sheet = this.sheet;
    switch (name) {
      case 'name':
      case 'codename':
        return String(sheet.getSheetName());
      case 'index':
        return (model.workbook().getSheets() as Facade[]).findIndex((item) => item.getSheetId() === sheet.getSheetId()) + 1;
      case 'range':
        return model.rangeFromArgs(args, this);
      case 'cells':
        return model.cellsOf(sheet, this.fullBox(), args);
      case 'rows': {
        if (!args.values.length) return new RangeObject(model, sheet, this.fullBox(), 'rows');
        const { start, end } = this.indexArg(arg(args, 0), 'row');
        return new RangeObject(model, sheet, { r0: start, r1: end, c0: 0, c1: sheet.getMaxColumns() - 1 });
      }
      case 'columns': {
        if (!args.values.length) return new RangeObject(model, sheet, this.fullBox(), 'columns');
        const { start, end } = this.indexArg(arg(args, 0), 'column');
        return new RangeObject(model, sheet, { r0: 0, r1: sheet.getMaxRows() - 1, c0: start, c1: end });
      }
      case 'usedrange': {
        const lastRow = Math.max(0, sheet.getLastRow());
        const lastColumn = Math.max(0, sheet.getLastColumn());
        return new RangeObject(model, sheet, { r0: 0, c0: 0, r1: lastRow, c1: lastColumn });
      }
      case 'activate':
      case 'select':
        model.workbook().setActiveSheet(sheet);
        return undefined;
      case 'delete':
        model.workbook().deleteSheet(sheet);
        return undefined;
      case 'copy': {
        const copy = model.workbook().duplicateSheet(sheet);
        return copy ? new WorksheetObject(model, copy) : undefined;
      }
      case 'visible':
        return sheet.isSheetHidden?.() ? 0 : -1;
      case 'parent':
        return new WorkbookObject(model);
      case 'calculate':
        model.calculation.force();
        return undefined;
      case 'protect':
      case 'unprotect':
        return undefined;
      case 'protectcontents':
        return false;
      case 'next':
      case 'previous': {
        const sheets = model.workbook().getSheets() as Facade[];
        const index = sheets.findIndex((item) => item.getSheetId() === sheet.getSheetId());
        const neighbour = sheets[index + (name === 'next' ? 1 : -1)];
        if (!neighbour) throw new VbaError(91, name === 'next' ? 'Không có trang tính nào đứng sau trang này' : 'Không có trang tính nào đứng trước trang này');
        return new WorksheetObject(model, neighbour);
      }
      case 'printpreview':
      case 'printout':
      case 'exportasfixedformat':
        model.callbacks.printSheet?.();
        return undefined;
      case 'pagesetup':
        return new PropertyBag('PageSetup');
      case 'sort':
        return model.sortOf(String(sheet.getSheetId()));
      case 'outline':
        return new PassiveObject('Outline');
      case 'autofilter': {
        const filter = sheet.getFilter?.();
        if (!filter) return undefined;
        const area = filter.getRange().getRange();
        return new PropertyBag('AutoFilter', { range: new RangeObject(model, sheet, { r0: area.startRow, r1: area.endRow, c0: area.startColumn, c1: area.endColumn }) });
      }
      case 'paste': {
        const destination = arg(args, 0, 'destination');
        const target = destination instanceof RangeObject ? destination : model.selectionRange();
        target.pasteFromClipboard();
        return undefined;
      }
      case 'autofiltermode':
        return !!sheet.getFilter?.();
      case 'shapes': {
        const shapes = new ShapesObject(model.callbacks.shapes, String(sheet.getSheetId()));
        return args.values.length ? shapes.defaultGet(args) : shapes;
      }
      case 'tab':
        return new PropertyBag('Tab', { color: hexToVbaColor(sheet.getTabColor?.() ?? '') });
      default:
        return super.get(name, args);
    }
  }

  set(name: string, _args: VbaArgs, value: VbaValue): boolean {
    if (name === 'name') {
      this.sheet.setName(toStr(value));
      return true;
    }
    if (name === 'visible') {
      const v = scalar(value);
      const visible = typeof v === 'boolean' ? v : toInteger(v) === -1;
      if (visible) this.sheet.showSheet();
      else this.sheet.hideSheet();
      return true;
    }
    if (name === 'autofiltermode') {
      if (!toBool(value ?? false)) this.sheet.getFilter?.()?.remove();
      return true;
    }
    return false;
  }

  defaultGet(args: VbaArgs): VbaValue {
    if (!args.values.length) return String(this.sheet.getSheetName());
    return super.defaultGet(args);
  }
}

class FontObject extends VbaObject {
  readonly typeName = 'Font';
  private readonly range: RangeObject;
  constructor(range: RangeObject) {
    super();
    this.range = range;
  }
  get(name: string, args: VbaArgs): VbaValue {
    const style = this.range.style();
    switch (name) {
      case 'bold':
        return style.bl === 1;
      case 'italic':
        return style.it === 1;
      case 'underline':
        return style.ul?.s ? 2 : -4142;
      case 'strikethrough':
        return !!style.st?.s;
      case 'size':
        return style.fs ?? DEFAULT_CELL_FONT_SIZE_PT;
      case 'name':
        return style.ff ?? DEFAULT_CELL_FONT_FAMILY;
      case 'color':
        return hexToVbaColor(style.cl?.rgb ?? '#000000');
      case 'colorindex':
        return 1;
      case 'superscript':
        return style.va === 3;
      case 'subscript':
        return style.va === 2;
      default:
        return super.get(name, args);
    }
  }
  set(name: string, args: VbaArgs, value: VbaValue): boolean {
    if (this.range.areas.length > 1) return this.range.areaRanges().every((area) => new FontObject(area).set(name, args, value));
    const range = this.range.facade();
    switch (name) {
      case 'bold':
        range.setFontWeight(toBool(value ?? false) ? 'bold' : 'normal');
        return true;
      case 'italic':
        range.setFontStyle(toBool(value ?? false) ? 'italic' : 'normal');
        return true;
      case 'underline': {
        const v = scalar(value);
        this.range.setStyle('ul', { s: (typeof v === 'boolean' ? v : toInteger(v) !== -4142) ? 1 : 0 });
        return true;
      }
      case 'strikethrough':
        this.range.setStyle('st', { s: toBool(value ?? false) ? 1 : 0 });
        return true;
      case 'superscript':
      case 'subscript': {
        const offset = name === 'superscript' ? 3 : 2;
        if (toBool(value ?? false)) this.range.setStyle('va', offset);
        else if (this.range.style().va === offset) this.range.setStyle('va', 1);
        return true;
      }
      case 'themecolor': {
        const hex = THEME_COLORS[toInteger(value) - 1];
        if (hex) range.setFontColor(hex);
        return true;
      }
      case 'tintandshade': {
        const tint = toNumber(value);
        const hex = this.range.style().cl?.rgb;
        if (tint && /^#[0-9a-f]{6}$/i.test(hex ?? '')) range.setFontColor(tintColor(hex, tint));
        return true;
      }
      case 'themefont':
      case 'outlinefont':
      case 'shadow':
        return true;
      case 'size':
        range.setFontSize(toNumber(value));
        return true;
      case 'name':
        range.setFontFamily(toStr(value));
        return true;
      case 'color':
        range.setFontColor(vbaColorToHex(toNumber(value)));
        return true;
      case 'colorindex': {
        const hex = colorIndexToHex(toInteger(value));
        if (hex) range.setFontColor(hex);
        return true;
      }
      default:
        return false;
    }
  }
}

class InteriorObject extends VbaObject {
  readonly typeName = 'Interior';
  private readonly range: RangeObject;
  constructor(range: RangeObject) {
    super();
    this.range = range;
  }
  get(name: string, args: VbaArgs): VbaValue {
    const style = this.range.style();
    switch (name) {
      case 'color':
        return style.bg?.rgb ? hexToVbaColor(style.bg.rgb) : 16777215;
      case 'colorindex':
        return style.bg?.rgb ? 0 : -4142;
      case 'pattern':
        return style.bg?.rgb ? 1 : -4142;
      default:
        return super.get(name, args);
    }
  }
  set(name: string, args: VbaArgs, value: VbaValue): boolean {
    if (this.range.areas.length > 1) return this.range.areaRanges().every((area) => new InteriorObject(area).set(name, args, value));
    switch (name) {
      case 'color':
        this.range.setBackground(vbaColorToHex(toNumber(value)));
        return true;
      case 'colorindex': {
        const index = toInteger(value);
        this.range.setBackground(index === -4142 || index === 0 ? null : colorIndexToHex(index));
        return true;
      }
      case 'pattern':
        if (toInteger(value) === -4142) this.range.setBackground(null);
        return true;
      case 'themecolor': {
        const hex = THEME_COLORS[toInteger(value) - 1];
        if (hex) this.range.setBackground(hex);
        return true;
      }
      case 'tintandshade': {
        const tint = toNumber(value);
        const hex = this.range.style().bg?.rgb;
        if (tint && /^#[0-9a-f]{6}$/i.test(hex ?? '')) this.range.setBackground(tintColor(hex, tint));
        return true;
      }
      case 'patterntintandshade':
      case 'patterncolorindex':
      case 'patternthemecolor':
        return true;
      default:
        return false;
    }
  }
}

class BordersObject extends VbaObject {
  readonly typeName = 'Borders';
  private readonly range: RangeObject;
  private readonly edge: number | null;
  constructor(range: RangeObject, edge: number | null) {
    super();
    this.range = range;
    this.edge = edge;
  }
  private borderType(): unknown {
    switch (this.edge) {
      case 7:
        return BorderType.LEFT;
      case 8:
        return BorderType.TOP;
      case 9:
        return BorderType.BOTTOM;
      case 10:
        return BorderType.RIGHT;
      case 11:
        return BorderType.VERTICAL;
      case 12:
        return BorderType.HORIZONTAL;
      default:
        return BorderType.ALL;
    }
  }
  get(name: string, args: VbaArgs): VbaValue {
    if (name === 'item') return new BordersObject(this.range, toInteger(arg(args, 0)));
    if (name === 'linestyle' || name === 'weight' || name === 'color') return undefined;
    return super.get(name, args);
  }
  defaultGet(args: VbaArgs): VbaValue {
    if (!args.values.length) return super.defaultGet(args);
    return new BordersObject(this.range, toInteger(arg(args, 0)));
  }
  set(name: string, args: VbaArgs, value: VbaValue): boolean {
    if (this.range.areas.length > 1) return this.range.areaRanges().every((area) => new BordersObject(area, this.edge).set(name, args, value));
    const range = this.range.facade();
    if (name === 'linestyle' || name === 'weight') {
      const v = toInteger(value);
      const style = v === -4142 ? BorderStyleTypes.NONE : name === 'weight' ? (v === 4 ? BorderStyleTypes.THICK : v === -4138 ? BorderStyleTypes.MEDIUM : BorderStyleTypes.THIN) : v === -4115 ? BorderStyleTypes.DASHED : v === -4118 ? BorderStyleTypes.DOTTED : v === -4119 ? BorderStyleTypes.DOUBLE : BorderStyleTypes.THIN;
      range.setBorder(this.borderType(), style, '#000000');
      return true;
    }
    if (name === 'color') {
      range.setBorder(this.borderType(), BorderStyleTypes.THIN, vbaColorToHex(toNumber(value)));
      return true;
    }
    if (name === 'colorindex' || name === 'tintandshade') return true;
    return false;
  }
}

class AreasObject extends VbaObject {
  readonly typeName = 'Areas';
  private readonly ranges: RangeObject[];
  constructor(ranges: RangeObject[]) {
    super();
    this.ranges = ranges;
  }
  get(name: string, args: VbaArgs): VbaValue {
    if (name === 'count') return this.ranges.length;
    if (name === 'item') return this.defaultGet(args);
    return super.get(name, args);
  }
  defaultGet(args: VbaArgs): VbaValue {
    if (!args.values.length) return this;
    const range = this.ranges[toInteger(arg(args, 0)) - 1];
    if (!range) throw new VbaError(9, 'Areas: chỉ số nằm ngoài danh sách vùng');
    return range;
  }
  items(): VbaValue[] {
    return this.ranges;
  }
}

const pasteCell = (cell: any, formula: string | null, mode: CopyMode): Record<string, unknown> => {
  if (mode === 'formats') return { s: cell?.s ?? null };
  const content = { v: cell?.v ?? null, t: cell?.t ?? null, p: cell?.p ?? null, f: mode === 'values' ? null : formula, si: null };
  return mode === 'all' ? { ...content, s: cell?.s ?? null } : content;
};

type CopyMode = 'all' | 'values' | 'formats' | 'formulas';
const PASTE_MODES: Record<number, CopyMode> = { [-4163]: 'values', 12: 'values', [-4122]: 'formats', [-4123]: 'formulas', 11: 'formulas' };
const EACH_AREA_METHODS = new Set(['clear', 'clearcontents', 'clearformats', 'merge', 'unmerge', 'autofit']);
const SINGLE_AREA_METHODS = new Set(['copy', 'cut', 'autofill', 'sort', 'filldown', 'insert', 'autofilter']);
const STYLE_FORMATS: Record<string, string> = {
  percent: '0%',
  comma: '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)',
  'comma [0]': '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)',
};
const TEXT_ORDER = new Intl.Collator('vi', { sensitivity: 'accent' });

const sortRank = (value: VbaValue): number => (typeof value === 'number' ? 0 : typeof value === 'string' ? 1 : typeof value === 'boolean' ? 2 : value === undefined ? 4 : 3);

const compareCells = (left: VbaValue, right: VbaValue): number => {
  const rank = sortRank(left) - sortRank(right);
  if (rank) return rank;
  if (typeof left === 'string' && typeof right === 'string') return TEXT_ORDER.compare(left, right);
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  return Number(left === true) - Number(right === true);
};

const linearSeries = (values: number[], step: number | null): ((position: number) => number) => {
  const count = values.length;
  if (count === 1) return (position) => cleanNumber(values[0] + (step ?? 1) * position);
  const meanX = (count - 1) / 2;
  const meanY = values.reduce((total, value) => total + value, 0) / count;
  const covariance = values.reduce((total, value, x) => total + (x - meanX) * (value - meanY), 0);
  const slope = covariance / values.reduce((total, _value, x) => total + (x - meanX) ** 2, 0);
  return (position) => cleanNumber(meanY + slope * (position - meanX));
};

export class RangeObject extends VbaObject {
  readonly typeName = 'Range';
  readonly model: ExcelModel;
  readonly sheet: Facade;
  readonly box: Box4;
  readonly iterateAs: 'cells' | 'rows' | 'columns';
  readonly areas: Box4[];

  constructor(model: ExcelModel, sheet: Facade, box: Box4, iterateAs: 'cells' | 'rows' | 'columns' = 'cells', areas: Box4[] = [box]) {
    super();
    if (box.r0 < 0 || box.c0 < 0) throw new VbaError(1004, 'Vùng ô vượt ra ngoài trang tính (hàng hoặc cột < 1)');
    this.model = model;
    this.sheet = sheet;
    this.box = box;
    this.iterateAs = iterateAs;
    this.areas = areas;
  }

  areaRanges(): RangeObject[] {
    return this.areas.map((area) => this.at(area, this.iterateAs));
  }

  private mapAreas(change: (box: Box4) => Box4, iterateAs: 'cells' | 'rows' | 'columns' = 'cells'): RangeObject {
    const areas = this.areas.map(change);
    return new RangeObject(this.model, this.sheet, areas[0], iterateAs, areas);
  }

  get rows(): number {
    return this.box.r1 - this.box.r0 + 1;
  }

  get columns(): number {
    return this.box.c1 - this.box.c0 + 1;
  }

  facade(): Facade {
    this.ensureSize();
    return this.sheet.getRange(this.box.r0, this.box.c0, this.rows, this.columns);
  }

  private ensureSize() {
    if (this.box.r1 >= this.sheet.getMaxRows()) this.sheet.setRowCount?.(this.box.r1 + 1);
    if (this.box.c1 >= this.sheet.getMaxColumns()) this.sheet.setColumnCount?.(this.box.c1 + 1);
  }

  private at(box: Box4, iterateAs: 'cells' | 'rows' | 'columns' = 'cells') {
    return new RangeObject(this.model, this.sheet, box, iterateAs);
  }

  style(): Record<string, any> {
    return this.sheet.getRange(this.box.r0, this.box.c0, 1, 1).getCellStyleData?.() ?? {};
  }

  setBackground(hex: string | null) {
    this.ensureSize();
    const workbook = this.model.workbook();
    this.model.api.syncExecuteCommand('sheet.command.set-style', {
      unitId: workbook.getId(),
      subUnitId: this.sheet.getSheetId(),
      range: { startRow: this.box.r0, endRow: this.box.r1, startColumn: this.box.c0, endColumn: this.box.c1 },
      style: { type: 'bg', value: hex ? { rgb: hex } : null },
    });
  }

  setStyle(type: string, value: unknown) {
    this.ensureSize();
    const workbook = this.model.workbook();
    this.model.api.syncExecuteCommand('sheet.command.set-style', {
      unitId: workbook.getId(),
      subUnitId: this.sheet.getSheetId(),
      range: { startRow: this.box.r0, endRow: this.box.r1, startColumn: this.box.c0, endColumn: this.box.c1 },
      style: { type, value },
    });
  }

  private rawCell(r: number, c: number): any {
    const model = this.sheet.getSheet?.();
    return model?.getCellRaw ? model.getCellRaw(r, c) : null;
  }

  private isBlank(r: number, c: number): boolean {
    const raw = this.rawCell(r, c);
    if (raw === null || raw === undefined) return !this.spill()?.[r]?.[c];
    return (raw.v === undefined || raw.v === null || raw.v === '') && !raw.f && !raw.p && !this.spill()?.[r]?.[c];
  }

  private spill(): Record<number, Record<number, any>> | undefined {
    return this.model.calculation.spillOf(this.model.workbook().getId(), this.sheet.getSheetId());
  }

  private requireCalculated(area?: Box4) {
    const gate = this.model.calculation;
    const cells = gate.isPending ? this.sheet.getSheet?.() : null;
    if (!cells?.getCellRaw) return;
    const box = area ?? (this.rows === 1 && this.columns === 1 ? this.box : this.clampedBox());
    const hasSpill = Object.keys(this.spill() ?? {}).length > 0;
    for (let r = box.r0; r <= box.r1; r++) {
      for (let c = box.c0; c <= box.c1; c++) {
        const cell = cells.getCellRaw(r, c);
        if (cell?.f || cell?.si) gate.requireCell(this.sheet.getSheetId(), r, c);
        if (fromCell(cell?.v) === undefined && (hasSpill || gate.isSpillPending)) gate.require();
      }
    }
  }

  cellValue(r: number, c: number): VbaValue {
    if (!this.sheet.getSheet?.()?.getCellRaw) return fromCell(this.sheet.getRange(r, c, 1, 1).getValue());
    const value = fromRaw(this.rawCell(r, c));
    return value === undefined ? fromRaw(this.spill()?.[r]?.[c]) : value;
  }

  valueRows(): VbaValue[][] {
    const box = this.clampedBox();
    this.requireCalculated(box);
    const cells = this.sheet.getSheet?.();
    if (cells?.getCellRaw) {
      const spill = this.spill();
      return Array.from({ length: box.r1 - box.r0 + 1 }, (_, r) =>
        Array.from({ length: box.c1 - box.c0 + 1 }, (_unused, c) => {
          const value = fromRaw(cells.getCellRaw(box.r0 + r, box.c0 + c));
          return value === undefined && spill ? fromRaw(spill[box.r0 + r]?.[box.c0 + c]) : value;
        }),
      );
    }
    const values: unknown[][] = this.sheet.getRange(box.r0, box.c0, box.r1 - box.r0 + 1, box.c1 - box.c0 + 1).getValues();
    return values.map((row) => row.map(fromCell));
  }

  valueList(): VbaValue[] {
    return this.areas.length > 1 ? this.areaRanges().flatMap((area) => area.valueRows().flat()) : this.valueRows().flat();
  }

  private clampedBox(): Box4 {
    const lastRow = Math.max(this.box.r0, Math.min(this.box.r1, Math.max(this.sheet.getLastRow(), this.box.r0)));
    const lastColumn = Math.max(this.box.c0, Math.min(this.box.c1, Math.max(this.sheet.getLastColumn(), this.box.c0)));
    if (this.rows * this.columns <= MAX_SCAN) return this.box;
    return { r0: this.box.r0, c0: this.box.c0, r1: lastRow, c1: lastColumn };
  }

  private numberPattern(r: number, c: number): string | undefined {
    const style = this.rawCell(r, c)?.s;
    if (!style) return undefined;
    if (typeof style === 'object') return style.n?.pattern;
    return this.model.workbook().getWorkbook?.().getStyles?.().get?.(style)?.n?.pattern;
  }

  private datedValue(value: VbaValue, r: number, c: number): VbaValue {
    if (typeof value !== 'number') return value;
    const pattern = this.numberPattern(r, c);
    return pattern && isDateTimePattern(pattern) ? new VbaDate(value) : value;
  }

  value(isRaw = false): VbaValue {
    const { r0, c0 } = this.box;
    if (this.rows === 1 && this.columns === 1) this.requireCalculated();
    if (this.rows === 1 && this.columns === 1) return isRaw ? this.cellValue(r0, c0) : this.datedValue(this.cellValue(r0, c0), r0, c0);
    const rows = this.valueRows();
    return VbaArray.fromGrid(isRaw ? rows : rows.map((row, r) => row.map((value, c) => this.datedValue(value, r0 + r, c0 + c))));
  }

  private formatDates(grid: VbaValue[][]) {
    for (let c = 0; c < this.columns; c++) {
      let start = -1;
      let current = '';
      for (let r = 0; r <= grid.length; r++) {
        const value = grid[r]?.[c];
        let pattern = '';
        if (value instanceof VbaDate) {
          const existing = this.numberPattern(this.box.r0 + r, this.box.c0 + c);
          const hasTime = Math.abs(value.serial - Math.floor(value.serial)) > 1e-9;
          if (!existing || /^general$/i.test(existing)) pattern = hasTime ? (Math.floor(value.serial) ? 'dd/mm/yyyy hh:mm:ss' : 'hh:mm:ss') : 'dd/mm/yyyy';
        }
        if (pattern === current) continue;
        if (current) this.sheet.getRange(this.box.r0 + start, this.box.c0 + c, r - start, 1).setNumberFormat?.(current);
        start = r;
        current = pattern;
      }
    }
  }

  setValue(value: VbaValue) {
    if (this.areas.length > 1) {
      for (const area of this.areaRanges()) area.setValue(value);
      return;
    }
    const v = value instanceof VbaObject ? scalar(value) : value;
    if (v instanceof VbaArray) {
      const rows = v.bounds.length === 1 ? [v.data] : v.rows();
      const width = rows[0]?.length ?? 0;
      const missing = new VbaErrorValue(2042);
      const values = Array.from({ length: this.rows }, (_, r) => {
        const row = rows.length === 1 ? rows[0] : rows[r];
        return Array.from({ length: this.columns }, (_unused, c): VbaValue => (row && (width === 1 || c < width) ? row[width === 1 ? 0 : c] : missing));
      });
      this.facade().setValues(values.map((row) => row.map(toCellInput)));
      this.formatDates(values);
      return;
    }
    const input = toCellInput(v);
    if (this.rows === 1 && this.columns === 1) this.facade().setValue(input);
    else this.facade().setValues(Array.from({ length: this.rows }, () => Array.from({ length: this.columns }, () => input)));
    if (v instanceof VbaDate) this.formatDates(Array.from({ length: this.rows }, () => new Array<VbaValue>(this.columns).fill(v)));
  }

  formula(): VbaValue {
    const read = (r: number, c: number) => {
      const formula = this.sheet.getRange(r, c, 1, 1).getFormula?.();
      if (formula) return formula as string;
      const value = this.cellValue(r, c);
      return value === undefined ? '' : cellText(value);
    };
    if (this.rows === 1 && this.columns === 1) return read(this.box.r0, this.box.c0);
    return VbaArray.fromGrid(Array.from({ length: this.rows }, (_, r) => Array.from({ length: this.columns }, (_, c) => read(this.box.r0 + r, this.box.c0 + c))));
  }

  eachCell(visit: (cell: RangeObject, row: number, column: number) => void) {
    if (this.areas.length > 1) {
      for (const area of this.areaRanges()) area.eachCell(visit);
      return;
    }
    for (let row = this.box.r0; row <= this.box.r1; row++) {
      for (let column = this.box.c0; column <= this.box.c1; column++) visit(this.at({ r0: row, r1: row, c0: column, c1: column }), row, column);
    }
  }

  private autoFill(destination: VbaValue, type: number) {
    if (!(destination instanceof RangeObject)) throw new VbaError(1004, 'AutoFill cần tham số Destination là một vùng ô');
    const source = this.box;
    const isVertical = destination.box.c0 === source.c0 && destination.box.c1 === source.c1;
    const snapshot = this.snapshot();
    const lines = Array.from({ length: isVertical ? this.columns : this.rows }, (_, line) => this.fillSeries(snapshot, line, isVertical, type));
    const values = Array.from({ length: destination.rows }, (_, r) =>
      Array.from({ length: destination.columns }, (_unused, c) => {
        const row = destination.box.r0 + r;
        const column = destination.box.c0 + c;
        const rowIndex = (((row - source.r0) % this.rows) + this.rows) % this.rows;
        const columnIndex = (((column - source.c0) % this.columns) + this.columns) % this.columns;
        const formula = snapshot.formulas[rowIndex][columnIndex];
        const cell = pasteCell(snapshot.cells[rowIndex][columnIndex], formula ? shiftFormula(formula, row - source.r0 - rowIndex, column - source.c0 - columnIndex) : null, 'all');
        const position = isVertical ? row - source.r0 : column - source.c0;
        const isInside = position >= 0 && position < (isVertical ? this.rows : this.columns);
        const series = lines[isVertical ? columnIndex : rowIndex];
        return series && !isInside ? { ...cell, v: series(position) } : cell;
      }),
    );
    destination.writeCells(values);
  }

  private fillSeries(snapshot: { cells: any[][]; formulas: string[][] }, line: number, isVertical: boolean, type: number): ((position: number) => string | number) | null {
    if (type === 1 || type === 3) return null;
    const length = isVertical ? this.rows : this.columns;
    const at = (index: number): [number, number] => (isVertical ? [index, line] : [line, index]);
    const values = Array.from({ length }, (_, index) => fromCell(snapshot.cells[at(index)[0]][at(index)[1]]?.v));
    if (Array.from({ length }, (_, index) => snapshot.formulas[at(index)[0]][at(index)[1]]).some(Boolean)) return null;
    if (values.every((value): value is number => typeof value === 'number')) {
      const [r, c] = at(0);
      const isDate = this.datedValue(values[0], this.box.r0 + r, this.box.c0 + c) instanceof VbaDate;
      return length > 1 || type === 2 || isDate ? linearSeries(values, null) : null;
    }
    const counted = length === 1 && typeof values[0] === 'string' ? /^(.*\D)(\d{1,9})$/.exec(values[0]) : null;
    return counted ? (position) => `${counted[1]}${String(Math.abs(Number(counted[2]) + position)).padStart(counted[2].startsWith('0') ? counted[2].length : 0, '0')}` : null;
  }

  private autoFilter(args: VbaArgs) {
    const field = arg(args, 0, 'field');
    const criteria = arg(args, 1, 'criteria1');
    let filter = this.sheet.getFilter?.();
    if (isMissing(field)) {
      if (filter) filter.remove();
      else this.filterSource().facade().createFilter?.();
      return;
    }
    filter ??= this.filterSource().facade().createFilter?.();
    if (!filter) throw new VbaError(1004, 'Không tạo được bộ lọc cho vùng này');
    const area = filter.getRange().getRange();
    const column = area.startColumn + toInteger(field) - 1;
    if (isMissing(criteria)) {
      filter.removeColumnFilterCriteria(column);
      return;
    }
    const matches = criteriaMatcher(criteria);
    this.at({ r0: area.startRow, r1: area.endRow, c0: column, c1: column }).requireCalculated();
    const shown = new Set<string>();
    let isBlankShown = false;
    for (let row = area.startRow + 1; row <= area.endRow; row++) {
      const value = this.cellValue(row, column);
      const isBlank = value === undefined || value === null || value === '';
      if (!matches(isBlank ? '' : value)) continue;
      if (isBlank) isBlankShown = true;
      else shown.add(String(this.sheet.getRange(row, column, 1, 1).getDisplayValue?.() ?? toStr(value)));
    }
    filter.setColumnFilterCriteria(column, { colId: column, filters: { filters: [...shown], ...(isBlankShown ? { blank: true } : {}) } });
  }

  private filterSource(): RangeObject {
    return this.rows === 1 && this.columns === 1 ? this.currentRegion() : this;
  }

  setFormula(value: VbaValue) {
    if (this.areas.length > 1) {
      for (const area of this.areaRanges()) area.setFormula(value);
      return;
    }
    const v = scalar(value);
    if (v instanceof VbaArray) {
      this.setValue(v);
      return;
    }
    const text = toStr(v);
    if (!text.startsWith('=')) {
      this.setValue(tryNumber(text) !== null && text.trim() !== '' ? toNumber(text) : text);
      return;
    }
    if (this.rows === 1 && this.columns === 1) {
      this.facade().setValue({ f: text });
      return;
    }
    const grid: unknown[][] = [];
    for (let r = 0; r < this.rows; r++) {
      const row: unknown[] = [];
      for (let c = 0; c < this.columns; c++) row.push({ f: shiftFormula(text, r, c) });
      grid.push(row);
    }
    this.facade().setValues(grid);
  }

  private end(direction: number): RangeObject {
    if (this.model.calculation.isSpillPending) this.model.calculation.require();
    let r = this.box.r0;
    let c = this.box.c0;
    const maxRow = this.sheet.getMaxRows() - 1;
    const maxColumn = this.sheet.getMaxColumns() - 1;
    const step = direction === -4162 ? [-1, 0] : direction === -4121 ? [1, 0] : direction === -4159 ? [0, -1] : [0, 1];
    const inside = (row: number, column: number) => row >= 0 && column >= 0 && row <= maxRow && column <= maxColumn;
    const nextBlank = (row: number, column: number) => !inside(row, column) || this.isBlank(row, column);
    if (!this.isBlank(r, c) && !nextBlank(r + step[0], c + step[1])) {
      while (!nextBlank(r + step[0], c + step[1])) {
        r += step[0];
        c += step[1];
      }
    } else {
      r += step[0];
      c += step[1];
      while (inside(r, c) && this.isBlank(r, c)) {
        if (!inside(r + step[0], c + step[1])) break;
        r += step[0];
        c += step[1];
      }
      r = Math.max(0, Math.min(maxRow, r));
      c = Math.max(0, Math.min(maxColumn, c));
    }
    return this.at({ r0: r, r1: r, c0: c, c1: c });
  }

  private currentRegion(): RangeObject {
    if (this.model.calculation.isSpillPending) this.model.calculation.require();
    const box = { ...this.box };
    const maxRow = this.sheet.getMaxRows() - 1;
    const maxColumn = this.sheet.getMaxColumns() - 1;
    const anyFilled = (r0: number, r1: number, c0: number, c1: number) => {
      for (let r = Math.max(0, r0); r <= Math.min(maxRow, r1); r++) for (let c = Math.max(0, c0); c <= Math.min(maxColumn, c1); c++) if (!this.isBlank(r, c)) return true;
      return false;
    };
    let isGrowing = true;
    while (isGrowing) {
      isGrowing = false;
      while (box.r0 > 0 && anyFilled(box.r0 - 1, box.r0 - 1, box.c0 - 1, box.c1 + 1)) {
        box.r0 -= 1;
        isGrowing = true;
      }
      while (box.r1 < maxRow && anyFilled(box.r1 + 1, box.r1 + 1, box.c0 - 1, box.c1 + 1)) {
        box.r1 += 1;
        isGrowing = true;
      }
      while (box.c0 > 0 && anyFilled(box.r0 - 1, box.r1 + 1, box.c0 - 1, box.c0 - 1)) {
        box.c0 -= 1;
        isGrowing = true;
      }
      while (box.c1 < maxColumn && anyFilled(box.r0 - 1, box.r1 + 1, box.c1 + 1, box.c1 + 1)) {
        box.c1 += 1;
        isGrowing = true;
      }
    }
    return this.at(box);
  }

  private snapshot(): { cells: any[][]; formulas: string[][] } {
    this.ensureSize();
    const source = this.sheet.getRange(this.box.r0, this.box.c0, this.rows, this.columns);
    const cells = Array.from({ length: this.rows }, (_, r) => Array.from({ length: this.columns }, (_unused, c) => this.rawCell(this.box.r0 + r, this.box.c0 + c)));
    return { cells, formulas: source.getFormulas() };
  }

  private writeCells(value: unknown[][]) {
    this.ensureSize();
    this.model.api.syncExecuteCommand('sheet.command.set-range-values', {
      unitId: this.model.workbook().getId(),
      subUnitId: this.sheet.getSheetId(),
      range: toRect(this.box),
      value,
    });
  }

  private innerMerges(): Box4[] {
    const { r0, r1, c0, c1 } = this.box;
    const merged: CellRect[] = this.sheet.getSheet?.()?.getMergeData?.() ?? [];
    return merged.map(fromRect).filter((box) => box.r0 >= r0 && box.r1 <= r1 && box.c0 >= c0 && box.c1 <= c1);
  }

  private copyMerges(merges: Box4[], destination: RangeObject, r0: number, c0: number) {
    for (const merge of merges) {
      const target = destination.sheet.getRange(r0 + merge.r0 - this.box.r0, c0 + merge.c0 - this.box.c0, merge.r1 - merge.r0 + 1, merge.c1 - merge.c0 + 1);
      if (!target.isMerged?.()) target.merge({ isForceMerge: true });
    }
  }

  private copyTo(destination: RangeObject, mode: CopyMode = 'all', isTransposed = false) {
    if (mode === 'values') this.requireCalculated(this.box);
    const { cells, formulas } = this.snapshot();
    if (isTransposed && (mode === 'all' || mode === 'formulas') && formulas.some((row) => row.some(Boolean))) throw new VbaError(1004, 'Chưa dán chuyển vị được vùng có công thức; dùng Paste:=xlPasteValues');
    const merges = this.innerMerges();
    const height = isTransposed ? this.columns : this.rows;
    const width = isTransposed ? this.rows : this.columns;
    for (const area of destination.areas) {
      const rows = (area.r1 - area.r0 + 1) % height ? height : area.r1 - area.r0 + 1;
      const columns = (area.c1 - area.c0 + 1) % width ? width : area.c1 - area.c0 + 1;
      const value = Array.from({ length: rows }, (_, r) =>
        Array.from({ length: columns }, (_unused, c) => {
          const [fromRow, fromColumn] = isTransposed ? [c % width, r % height] : [r % height, c % width];
          const formula = formulas[fromRow][fromColumn];
          return pasteCell(cells[fromRow][fromColumn], formula ? shiftFormula(formula, area.r0 + r - this.box.r0 - fromRow, area.c0 + c - this.box.c0 - fromColumn) : null, mode);
        }),
      );
      new RangeObject(this.model, destination.sheet, { r0: area.r0, c0: area.c0, r1: area.r0 + rows - 1, c1: area.c0 + columns - 1 }).writeCells(value);
      if (mode === 'all' && !isTransposed) for (let r = 0; r < rows; r += height) for (let c = 0; c < columns; c += width) this.copyMerges(merges, destination, area.r0 + r, area.c0 + c);
    }
  }

  private moveTo(destination: RangeObject) {
    const { cells, formulas } = this.snapshot();
    const merges = this.innerMerges();
    if (merges.length) this.facade().breakApart();
    this.facade().clear();
    const { r0, c0 } = destination.box;
    const target = new RangeObject(this.model, destination.sheet, { r0, c0, r1: r0 + this.rows - 1, c1: c0 + this.columns - 1 });
    target.writeCells(cells.map((row, r) => row.map((cell, c) => pasteCell(cell, formulas[r][c] || null, 'all'))));
    this.copyMerges(merges, destination, r0, c0);
  }

  pasteFromClipboard(mode: CopyMode = 'all', isTransposed = false) {
    const clipboard = this.model.clipboard;
    if (!clipboard) throw new VbaError(1004, 'Chưa có vùng nào được Copy để dán');
    const source = new RangeObject(this.model, clipboard.ws, clipboard.box);
    if (!clipboard.isCut) {
      source.copyTo(this, mode, isTransposed);
      return;
    }
    if (mode !== 'all' || isTransposed) throw new VbaError(1004, 'Không dùng được PasteSpecial sau khi Cut');
    source.moveTo(this);
    this.model.clipboard = null;
  }

  private isWithinMerge(): boolean {
    const merged = this.sheet.getSheet?.()?.getMergedCell?.(this.box.r0, this.box.c0);
    if (merged) return merged.endRow >= this.box.r1 && merged.endColumn >= this.box.c1;
    return !!this.facade().isMerged?.();
  }

  private formulaR1c1(): VbaValue {
    const convert = (value: VbaValue, row: number, column: number): VbaValue => (typeof value === 'string' && value.startsWith('=') ? a1ToR1c1(value, row, column) : value);
    const value = this.formula();
    if (!(value instanceof VbaArray)) return convert(value, this.box.r0, this.box.c0);
    return VbaArray.fromGrid(Array.from({ length: this.rows }, (_, r) => Array.from({ length: this.columns }, (_unused, c) => convert(value.get([r + 1, c + 1]), this.box.r0 + r, this.box.c0 + c))));
  }

  private replaceText(args: VbaArgs): boolean {
    const what = toStr(scalar(arg(args, 0, 'what')));
    const replacement = cellText(scalar(arg(args, 1, 'replacement')));
    const lookAt = arg(args, 2, 'lookat');
    const isCaseSensitive = toBool(arg(args, 4, 'matchcase') ?? false);
    const pattern = wildcardPattern(what, !isMissing(lookAt) && toInteger(lookAt) === 1, isCaseSensitive);
    const matcher = new RegExp(pattern.source, `${pattern.flags}g`);
    const box = this.usedBox();
    for (let r = box.r0; r <= box.r1; r++) {
      for (let c = box.c0; c <= box.c1; c++) {
        const raw = this.rawCell(r, c);
        if (!raw) continue;
        const isFormula = !!(raw.f || raw.si);
        const text = isFormula ? String(this.sheet.getRange(r, c, 1, 1).getFormula?.() ?? '') : cellText(fromRaw(raw));
        const next = what === '' ? (text === '' ? replacement : text) : text && text.replace(matcher, () => replacement);
        if (next === text) continue;
        this.at({ r0: r, r1: r, c0: c, c1: c }).setFormula(next === '' ? undefined : isFormula || raw.t === 4 ? next : (tryNumber(next) ?? next));
      }
    }
    return true;
  }

  private usedBox(): Box4 {
    return { ...this.box, r1: Math.min(this.box.r1, this.sheet.getLastRow()), c1: Math.min(this.box.c1, this.sheet.getLastColumn()) };
  }

  private sortKeyColumn(key: VbaValue): number {
    const range = key instanceof RangeObject ? key : this.model.rangeFromAddress(toStr(key), new WorksheetObject(this.model, this.sheet));
    const index = range.box.c0 - this.box.c0;
    if (index < 0 || index >= this.columns) throw new VbaError(1004, 'Cột khoá sắp xếp nằm ngoài vùng cần sắp xếp');
    return index;
  }

  private sortRows(args: VbaArgs) {
    if (this.rows === 1 && this.columns === 1) {
      const region = this.currentRegion();
      if (region.rows > 1 || region.columns > 1) {
        region.sortRows(isMissing(arg(args, 0, 'key1')) ? { values: [this, ...args.values], names: ['key1', ...args.names] } : args);
        return;
      }
    }
    const orientation = arg(args, 10, 'orientation');
    if (!isMissing(orientation) && toInteger(orientation) === 2) throw new VbaError(1004, 'Chưa hỗ trợ sắp xếp theo chiều ngang');
    const keySlots: Array<[number, number, number]> = [[1, 0, 1], [2, 2, 4], [3, 5, 6]];
    const keys = keySlots.flatMap(([slot, keyIndex, orderIndex]) => {
      const key = arg(args, keyIndex, `key${slot}`);
      if (isMissing(key)) return slot === 1 ? [{ column: 0, sign: 1 }] : [];
      const order = arg(args, orderIndex, `order${slot}`);
      return [{ column: this.sortKeyColumn(key), sign: !isMissing(order) && toInteger(order) === 2 ? -1 : 1 }];
    });
    const header = arg(args, 7, 'header');
    this.sortBy(keys, isMissing(header) ? 2 : toInteger(header));
  }

  sortByFields(fields: Array<{ key: VbaValue; isDescending: boolean }>, headerMode: number) {
    this.sortBy(
      fields.map(({ key, isDescending }) => ({ column: this.sortKeyColumn(key), sign: isDescending ? -1 : 1 })),
      headerMode,
    );
  }

  private sortBy(keys: Array<{ column: number; sign: number }>, headerMode: number) {
    this.requireCalculated();
    const { cells, formulas } = this.snapshot();
    const values = cells.map((row) => row.map(fromRaw));
    const isHeaderGuessed = headerMode === 0 && values.length > 1 && values[0].some((value, c) => typeof value === 'string' && typeof values[1][c] === 'number');
    const first = headerMode === 1 || isHeaderGuessed ? 1 : 0;
    if (first >= this.rows) return;
    const order = Array.from({ length: this.rows - first }, (_, index) => index + first).sort((a, b) => {
      for (const { column, sign } of keys) {
        const left = values[a][column];
        const right = values[b][column];
        const result = compareCells(left, right);
        if (result) return left === undefined || right === undefined ? result : result * sign;
      }
      return a - b;
    });
    const sorted = order.map((from, index) => cells[from].map((cell, c) => pasteCell(cell, formulas[from][c] ? shiftFormula(formulas[from][c], index + first - from, 0) : null, 'all')));
    this.at({ ...this.box, r0: this.box.r0 + first }).writeCells(sorted);
  }

  private find(args: VbaArgs): VbaValue {
    const what = cellText(scalar(arg(args, 0, 'what')));
    const lookIn = arg(args, 2, 'lookin');
    const lookAt = arg(args, 3, 'lookat');
    const searchOrder = arg(args, 4, 'searchorder');
    const direction = arg(args, 5, 'searchdirection');
    const pattern = wildcardPattern(what, !isMissing(lookAt) && toInteger(lookAt) === 1, toBool(arg(args, 6, 'matchcase') ?? false));
    this.model.lastFind = {
      matches: (text) => pattern.test(text),
      isFormula: !isMissing(lookIn) && toInteger(lookIn) === -4123,
      isByColumns: !isMissing(searchOrder) && toInteger(searchOrder) === 2,
    };
    return this.findFrom(arg(args, 1, 'after'), !isMissing(direction) && toInteger(direction) === 2);
  }

  private findFrom(after: VbaValue, isBackward: boolean): VbaValue {
    const request = this.model.lastFind;
    if (!request) throw new VbaError(1004, 'FindNext cần chạy Find trước');
    const box = { ...this.box, r1: Math.max(this.box.r0, Math.min(this.box.r1, this.sheet.getLastRow())), c1: Math.max(this.box.c0, Math.min(this.box.c1, this.sheet.getLastColumn())) };
    if (!request.isFormula) this.requireCalculated(box);
    const width = box.c1 - box.c0 + 1;
    const height = box.r1 - box.r0 + 1;
    const total = width * height;
    const origin = after instanceof RangeObject ? { r: Math.min(after.box.r0, box.r1) - box.r0, c: Math.min(after.box.c0, box.c1) - box.c0 } : { r: 0, c: 0 };
    if (origin.r < 0 || origin.c < 0) throw new VbaError(1004, 'Ô After phải nằm trong vùng tìm');
    const start = request.isByColumns ? origin.c * height + origin.r : origin.r * width + origin.c;
    for (let step = 1; step <= total; step++) {
      const position = (((start + (isBackward ? -step : step)) % total) + total) % total;
      const r = box.r0 + (request.isByColumns ? position % height : Math.floor(position / width));
      const c = box.c0 + (request.isByColumns ? Math.floor(position / height) : position % width);
      const raw = this.rawCell(r, c);
      if (!raw) continue;
      const formula = request.isFormula && (raw.f || raw.si) ? this.sheet.getRange(r, c, 1, 1).getFormula?.() : '';
      const text = formula || (raw.v === undefined || raw.v === null ? '' : String(raw.v));
      if (text && request.matches(text)) return this.at({ r0: r, r1: r, c0: c, c1: c });
    }
    return NOTHING;
  }

  private autoFit() {
    const box = this.clampedBox();
    this.requireCalculated({ r0: 0, r1: Math.min(this.sheet.getLastRow(), 5000), c0: box.c0, c1: box.c1 });
    for (let c = box.c0; c <= box.c1; c++) {
      let widest = 0;
      for (let r = 0; r <= Math.min(this.sheet.getLastRow(), 5000); r++) {
        const text = this.sheet.getRange(r, c, 1, 1).getDisplayValue?.() ?? toStr(this.cellValue(r, c));
        if (!text) continue;
        const style = this.sheet.getRange(r, c, 1, 1).getCellStyleData?.() ?? {};
        const font = cellFontCss({ family: style.ff ?? DEFAULT_CELL_FONT_FAMILY, sizePt: style.fs ?? DEFAULT_CELL_FONT_SIZE_PT, bold: style.bl === 1, italic: style.it === 1 });
        widest = Math.max(widest, measureTextWithCanvas(String(text), font) + CELL_TEXT_PADDING_PX);
      }
      if (widest > 0) this.sheet.setColumnWidth(c, Math.ceil(widest));
    }
  }

  get(name: string, args: VbaArgs): VbaValue {
    const model = this.model;
    if (this.areas.length > 1) {
      if (EACH_AREA_METHODS.has(name)) {
        for (const area of this.areaRanges()) area.get(name, args);
        return undefined;
      }
      if (SINGLE_AREA_METHODS.has(name)) throw new VbaError(1004, 'Lệnh này không dùng được với nhiều vùng chọn');
    }
    switch (name) {
      case 'value':
        return this.value();
      case 'value2':
        return this.value(true);
      case 'formula':
      case 'formulalocal':
        return this.formula();
      case 'formular1c1':
      case 'formular1c1local':
        return this.formulaR1c1();
      case 'formulahidden':
        return false;
      case 'autofilter':
        this.autoFilter(args);
        return undefined;
      case 'autofill':
        this.autoFill(arg(args, 0, 'destination'), isMissing(arg(args, 1, 'type')) ? 0 : toInteger(arg(args, 1, 'type')));
        return undefined;
      case 'text':
        this.requireCalculated({ ...this.box, r1: this.box.r0, c1: this.box.c0 });
        return String(this.sheet.getRange(this.box.r0, this.box.c0, 1, 1).getDisplayValue?.() ?? cellText(this.cellValue(this.box.r0, this.box.c0)));
      case 'hasformula':
        return !!this.sheet.getRange(this.box.r0, this.box.c0, 1, 1).getFormula?.();
      case 'row':
        return this.box.r0 + 1;
      case 'column':
        return this.box.c0 + 1;
      case 'count':
      case 'countlarge':
        return this.areaRanges().reduce((total, area) => total + (this.iterateAs === 'rows' ? area.rows : this.iterateAs === 'columns' ? area.columns : area.rows * area.columns), 0);
      case 'address': {
        const rowAbsolute = isMissing(arg(args, 0, 'rowabsolute')) ? true : toBool(arg(args, 0, 'rowabsolute'));
        const columnAbsolute = isMissing(arg(args, 1, 'columnabsolute')) ? true : toBool(arg(args, 1, 'columnabsolute'));
        return this.areas.map((area) => boxAddress(area, rowAbsolute, columnAbsolute)).join(',');
      }
      case 'cells':
        return model.cellsOf(this.sheet, this.box, args);
      case 'item':
        return model.cellsOf(this.sheet, this.box, args);
      case 'range': {
        const inner = model.rangeFromArgs(args, new WorksheetObject(model, this.sheet));
        return this.at({ r0: this.box.r0 + inner.box.r0, c0: this.box.c0 + inner.box.c0, r1: this.box.r0 + inner.box.r1, c1: this.box.c0 + inner.box.c1 });
      }
      case 'offset': {
        const dr = isMissing(arg(args, 0, 'rowoffset')) ? 0 : toInteger(arg(args, 0, 'rowoffset'));
        const dc = isMissing(arg(args, 1, 'columnoffset')) ? 0 : toInteger(arg(args, 1, 'columnoffset'));
        return this.mapAreas((box) => ({ r0: box.r0 + dr, r1: box.r1 + dr, c0: box.c0 + dc, c1: box.c1 + dc }));
      }
      case 'resize': {
        const rows = isMissing(arg(args, 0, 'rowsize')) ? this.rows : toInteger(arg(args, 0, 'rowsize'));
        const columns = isMissing(arg(args, 1, 'columnsize')) ? this.columns : toInteger(arg(args, 1, 'columnsize'));
        if (rows < 1 || columns < 1) throw new VbaError(1004, 'Resize cần số hàng và số cột >= 1');
        return this.at({ r0: this.box.r0, c0: this.box.c0, r1: this.box.r0 + rows - 1, c1: this.box.c0 + columns - 1 });
      }
      case 'rows': {
        if (!args.values.length) return this.at(this.box, 'rows');
        const index = toInteger(arg(args, 0)) - 1;
        return this.at({ r0: this.box.r0 + index, r1: this.box.r0 + index, c0: this.box.c0, c1: this.box.c1 });
      }
      case 'columns': {
        if (!args.values.length) return this.at(this.box, 'columns');
        const index = toInteger(arg(args, 0)) - 1;
        return this.at({ r0: this.box.r0, r1: this.box.r1, c0: this.box.c0 + index, c1: this.box.c0 + index });
      }
      case 'entirerow':
        return this.mapAreas((box) => ({ r0: box.r0, r1: box.r1, c0: 0, c1: this.sheet.getMaxColumns() - 1 }), 'rows');
      case 'entirecolumn':
        return this.mapAreas((box) => ({ r0: 0, r1: this.sheet.getMaxRows() - 1, c0: box.c0, c1: box.c1 }), 'columns');
      case 'end':
        return this.end(toInteger(arg(args, 0)));
      case 'currentregion':
        return this.currentRegion();
      case 'worksheet':
      case 'parent':
        return new WorksheetObject(model, this.sheet);
      case 'font':
        return new FontObject(this);
      case 'interior':
        return new InteriorObject(this);
      case 'borders':
        return args.values.length ? new BordersObject(this, toInteger(arg(args, 0))) : new BordersObject(this, null);
      case 'horizontalalignment':
        return ALIGN_FROM_UNIVER[this.style().ht ?? 0] ?? 1;
      case 'verticalalignment':
        return VALIGN_FROM_UNIVER[this.style().vt ?? 0] ?? -4107;
      case 'numberformat':
      case 'numberformatlocal':
        return this.style().n?.pattern ?? 'General';
      case 'wraptext':
        return this.style().tb === 3;
      case 'mergecells':
        return this.isWithinMerge();
      case 'mergearea': {
        const merged = this.sheet.getSheet?.()?.getMergedCell?.(this.box.r0, this.box.c0);
        return merged ? this.at(fromRect(merged)) : this;
      }
      case 'rowheight':
        return Math.round(this.sheet.getRowHeight(this.box.r0) * 0.75 * 100) / 100;
      case 'columnwidth':
        return Math.round(((this.sheet.getColumnWidth(this.box.c0) - 5) / 7) * 100) / 100;
      case 'hidden':
        if (this.isWholeColumns()) return this.sheet.getSheet?.()?.getColVisible?.(this.box.c0) === false;
        return model.isRowHidden(this.sheet, this.box.r0);
      case 'select':
      case 'activate':
        model.workbook().setActiveSheet(this.sheet);
        this.facade().activate();
        return undefined;
      case 'clearcontents':
        this.facade().clearContent();
        return undefined;
      case 'clearformats':
        this.facade().clearFormat();
        return undefined;
      case 'clear':
        this.facade().clear();
        return undefined;
      case 'merge':
        if (!this.facade().isMerged?.()) this.facade().merge();
        return undefined;
      case 'unmerge':
        this.facade().breakApart();
        return undefined;
      case 'insert': {
        if (this.iterateAs === 'rows' || (this.box.c0 === 0 && this.box.c1 === this.sheet.getMaxColumns() - 1)) this.sheet.insertRows(this.box.r0, this.rows);
        else if (this.iterateAs === 'columns' || (this.box.r0 === 0 && this.box.r1 === this.sheet.getMaxRows() - 1)) this.sheet.insertColumns(this.box.c0, this.columns);
        else {
          const shift = arg(args, 0, 'shift');
          this.facade().insertCells(!isMissing(shift) && toInteger(shift) === -4161 ? Dimension.COLUMNS : Dimension.ROWS);
        }
        return undefined;
      }
      case 'delete': {
        if (this.areas.length > 1) {
          const isColumns = this.isWholeColumns();
          const ordered = mergeAreas(this.areas).sort((a, b) => (isColumns ? b.c0 - a.c0 : b.r0 - a.r0 || b.c0 - a.c0));
          for (const area of ordered) this.at(area, this.iterateAs).get(name, args);
          return undefined;
        }
        if (this.iterateAs === 'rows' || (this.box.c0 === 0 && this.box.c1 === this.sheet.getMaxColumns() - 1)) this.sheet.deleteRows(this.box.r0, this.rows);
        else if (this.iterateAs === 'columns' || (this.box.r0 === 0 && this.box.r1 === this.sheet.getMaxRows() - 1)) this.sheet.deleteColumns(this.box.c0, this.columns);
        else {
          const shift = arg(args, 0, 'shift');
          this.facade().deleteCells(!isMissing(shift) && toInteger(shift) === -4159 ? Dimension.COLUMNS : Dimension.ROWS);
        }
        return undefined;
      }
      case 'copy': {
        const destination = arg(args, 0, 'destination');
        if (destination instanceof RangeObject) this.copyTo(destination);
        else model.clipboard = { ws: this.sheet, box: this.box };
        return undefined;
      }
      case 'cut': {
        const destination = arg(args, 0, 'destination');
        if (destination instanceof RangeObject) this.moveTo(destination);
        else model.clipboard = { ws: this.sheet, box: this.box, isCut: true };
        return undefined;
      }
      case 'pastespecial': {
        const paste = arg(args, 0, 'paste');
        const type = isMissing(paste) ? -4104 : toInteger(paste);
        const operation = arg(args, 1, 'operation');
        if (!isMissing(operation) && toInteger(operation) !== -4142) throw new VbaError(1004, 'PasteSpecial chưa hỗ trợ tham số Operation');
        this.pasteFromClipboard(PASTE_MODES[type] ?? 'all', toBool(arg(args, 3, 'transpose') ?? false));
        return undefined;
      }
      case 'autofit':
        this.autoFit();
        return undefined;
      case 'replace':
        return this.replaceText(args);
      case 'find':
        return this.find(args);
      case 'findnext':
      case 'findprevious':
        return this.findFrom(arg(args, 0, 'after'), name === 'findprevious');
      case 'sort':
        this.sortRows(args);
        return undefined;
      case 'filldown': {
        const source = this.at({ r0: this.box.r0, r1: this.box.r0, c0: this.box.c0, c1: this.box.c1 });
        const formulas = source.formula();
        const row: VbaValue[] = formulas instanceof VbaArray ? formulas.rows()[0] : [formulas];
        for (let r = 1; r < this.rows; r++) {
          row.forEach((cell, c) => {
            const text = toStr(cell);
            const target = this.at({ r0: this.box.r0 + r, r1: this.box.r0 + r, c0: this.box.c0 + c, c1: this.box.c0 + c });
            target.setFormula(text.startsWith('=') ? shiftFormula(text, r, 0) : text);
          });
        }
        return undefined;
      }
      case 'calculate':
        model.calculation.force();
        return undefined;
      case 'specialcells':
        throw new VbaError(1004, 'SpecialCells chưa được hỗ trợ trong 23 Sheets');
      case 'areas':
        return args.values.length ? new AreasObject(this.areaRanges()).defaultGet(args) : new AreasObject(this.areaRanges());
      default:
        return super.get(name, args);
    }
  }

  private isWholeColumns(): boolean {
    return this.iterateAs === 'columns' || (this.box.r0 === 0 && this.box.r1 === this.sheet.getMaxRows() - 1);
  }

  set(name: string, args: VbaArgs, value: VbaValue): boolean {
    if (this.areas.length > 1 && name !== 'name' && name !== 'item') return this.areaRanges().every((area) => area.set(name, args, value));
    switch (name) {
      case 'value':
      case 'value2':
        this.setValue(value);
        return true;
      case 'formula':
      case 'formulalocal':
        this.setFormula(value);
        return true;
      case 'formular1c1': {
        const text = toStr(scalar(value));
        if (!text.startsWith('=')) this.setFormula(value);
        else this.eachCell((cell, row, column) => cell.setFormula(r1c1ToA1(text, row, column)));
        return true;
      }
      case 'formulahidden':
      case 'readingorder':
      case 'addindent':
        return true;
      case 'style': {
        const pattern = STYLE_FORMATS[toStr(scalar(value)).toLowerCase()];
        if (!pattern) throw new VbaError(1004, `Chưa hỗ trợ kiểu ô "${toStr(scalar(value))}"`);
        this.facade().setNumberFormat(pattern);
        return true;
      }
      case 'horizontalalignment':
        this.setStyle('ht', ALIGN_TO_UNIVER[toInteger(value)] ?? 0);
        return true;
      case 'verticalalignment':
        this.setStyle('vt', VALIGN_TO_UNIVER[toInteger(value)] ?? 3);
        return true;
      case 'numberformat':
      case 'numberformatlocal':
        this.facade().setNumberFormat(toStr(value));
        return true;
      case 'wraptext':
        this.facade().setWrap(toBool(value ?? false));
        return true;
      case 'mergecells':
        if (toBool(value ?? false)) this.facade().merge();
        else this.facade().breakApart();
        return true;
      case 'rowheight': {
        const px = Math.max(0, Math.round(toNumber(value) / 0.75));
        for (let r = this.box.r0; r <= this.box.r1; r++) this.sheet.setRowHeight(r, px);
        return true;
      }
      case 'columnwidth': {
        const px = Math.max(0, Math.round(toNumber(value) * 7 + 5));
        for (let c = this.box.c0; c <= this.box.c1; c++) this.sheet.setColumnWidth(c, px);
        return true;
      }
      case 'hidden': {
        const hide = toBool(value ?? false);
        if (this.isWholeColumns()) {
          if (hide) this.sheet.hideColumns(this.box.c0, this.columns);
          else this.sheet.showColumns(this.box.c0, this.columns);
        } else this.model.queueRowVisibility(this.sheet, this.box.r0, this.rows, hide);
        return true;
      }
      case 'name':
        this.model.workbook().insertDefinedName?.(toStr(value), `${String(this.sheet.getSheetName())}!${boxAddress(this.box)}`);
        return true;
      case 'locked':
      case 'indentlevel':
      case 'orientation':
      case 'shrinktofit':
        return true;
      case 'font':
      case 'interior':
        return false;
      default:
        return name === 'item' ? (this.model.cellsOf(this.sheet, this.box, args).setValue(value), true) : false;
    }
  }

  defaultGet(args: VbaArgs): VbaValue {
    if (args.values.length) return this.model.cellsOf(this.sheet, this.box, args);
    return this.value();
  }

  defaultSet(args: VbaArgs, value: VbaValue) {
    if (args.values.length) {
      this.model.cellsOf(this.sheet, this.box, args).setValue(value);
      return;
    }
    this.setValue(value);
  }

  items(): VbaValue[] {
    if (this.areas.length > 1) return this.areaRanges().flatMap((area) => area.items());
    const box = this.iterateAs === 'cells' ? this.clampedBox() : this.box;
    const result: VbaValue[] = [];
    if (this.iterateAs === 'rows') {
      const last = Math.min(box.r1, Math.max(box.r0, this.sheet.getLastRow()));
      for (let r = box.r0; r <= last; r++) result.push(this.at({ r0: r, r1: r, c0: box.c0, c1: box.c1 }));
      return result;
    }
    if (this.iterateAs === 'columns') {
      const last = Math.min(box.c1, Math.max(box.c0, this.sheet.getLastColumn()));
      for (let c = box.c0; c <= last; c++) result.push(this.at({ r0: box.r0, r1: box.r1, c0: c, c1: c }));
      return result;
    }
    if ((box.r1 - box.r0 + 1) * (box.c1 - box.c0 + 1) > MAX_SCAN) throw new VbaError(1004, 'Vùng quá lớn để duyệt từng ô (trên 200.000 ô)');
    for (let r = box.r0; r <= box.r1; r++) for (let c = box.c0; c <= box.c1; c++) result.push(this.at({ r0: r, r1: r, c0: c, c1: c }));
    return result;
  }
}

export function shiftFormula(formula: string, rowDelta: number, columnDelta: number): string {
  if (!rowDelta && !columnDelta) return formula;
  if (formula.startsWith('=')) return shiftFormulaReferences(formula, rowDelta, columnDelta);
  return shiftFormulaReferences(`=${formula}`, rowDelta, columnDelta).slice(1);
}

