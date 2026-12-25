import type { ICellData, IDocumentData, Nullable, Workbook } from '@univerjs/presets';
import type { SheetInterceptorService } from '@univerjs/sheets';
import { getLanguage } from '../../lib/i18n/language';
import { inferDelimitedRows, IP_ADDRESS } from '../../lib/delimitedTable';
import { parseArea, tokenizeFormula } from '../../lib/xlsxFormula';
import { delimitedCellValue } from '../../lib/xlsxShared';
import type { CellValue, WorkbookData } from '../../lib/sheetTypes';
import { coerceImportedCell } from './excelParity';

export const parseUserNumber = (text: unknown, fallback: number): number => {
  if (typeof text === 'number') return Number.isFinite(text) ? text : fallback;
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return fallback;
  const parsed = coerceImportedCell(trimmed);
  if (typeof parsed === 'number' && Number.isFinite(parsed)) return parsed;
  const direct = Number(trimmed);
  return Number.isFinite(direct) ? direct : fallback;
};

export const isDirtyingCommand = (id: string): boolean => {
  if (id.includes('.operation.')) return false;
  if (id.includes('set-worksheet-activ') || id.includes('set-selections')) return false;
  return (
    id.includes('mutation') ||
    id.includes('set-') ||
    id.includes('insert-') ||
    id.includes('remove-') ||
    id.includes('delete-') ||
    id.includes('merge') ||
    id.includes('sort') ||
    id.includes('filter') ||
    id.includes('validation') ||
    id.includes('conditional')
  );
};

export const isWorkbookEdit = (command: { id: string; options?: { onlyLocal?: boolean } }, untouched: boolean): boolean =>
  isDirtyingCommand(command.id)
  && !(untouched && (command.options?.onlyLocal || command.id.includes('mark-dirty') || command.id === 'sheet.mutation.set-worksheet-row-auto-height'));

const stripQuoted = (pattern: string) => pattern.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, (m) => ' '.repeat(m.length));

const FRACTION_FORMAT = /[?#\d]\s*\/\s*[?#\d]/;

const adjustSectionDecimals = (section: string, masked: string, delta: number): string => {
  if (!/[0#]/.test(masked) || FRACTION_FORMAT.test(masked)) return section;
  const exponent = masked.search(/E[+-]/i);
  const mantissa = exponent < 0 ? masked : masked.slice(0, exponent);
  const fraction = /\.([0#?]+)/.exec(mantissa);
  if (!fraction && delta <= 0) return section;
  const digits = fraction?.[1] ?? '';
  const count = Math.max(0, Math.min(6, digits.length + delta));
  const at = fraction ? fraction.index : Math.max(mantissa.lastIndexOf('0'), mantissa.lastIndexOf('#')) + 1;
  const replacement = count ? `.${digits.slice(0, count).padEnd(count, '0')}` : '';
  return section.slice(0, at) + replacement + section.slice(at + (fraction?.[0].length ?? 0));
};

export const adjustNumberFormatDecimals = (current: string, delta: number): string | null => {
  const pattern = (current || 'General').trim();
  if (pattern === '@') return null;
  if (pattern === 'General') return delta > 0 ? `#,##0.${'0'.repeat(Math.min(6, delta))}` : null;
  const masked = stripQuoted(pattern);
  if (!/[0#]/.test(masked)) return null;
  let start = 0;
  return masked
    .split(';')
    .map((part) => {
      const section = pattern.slice(start, start + part.length);
      start += part.length + 1;
      return adjustSectionDecimals(section, part, delta);
    })
    .join(';');
};

const CELL_LIKE = /^[A-Za-z]{1,3}\d+$/;
const R1C1_LIKE = /^[Rr]\d*[Cc]\d*$/;
const BOOLEAN_LIKE = /^(true|false)$/i;

export const quoteSheetName = (name: string): string => {
  const plain = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
  if (plain && !CELL_LIKE.test(name) && !R1C1_LIKE.test(name) && !BOOLEAN_LIKE.test(name)) return name;
  return `'${name.replace(/'/g, "''")}'`;
};

export type FormulaRef = { sheet: string | null; row: number; column: number; endRow: number; endColumn: number };

export const extractFormulaRefs = (formula: string): FormulaRef[] =>
  tokenizeFormula(formula.replace(/^=/, '')).flatMap(({ kind, text, prefix = '' }) => {
    const area = kind === 'ref' ? parseArea(text.slice(prefix.length)) : null;
    if (!area) return [];
    return {
      sheet: prefix ? prefix.slice(0, -1).replace(/^'(.*)'$/s, '$1').replaceAll("''", "'") : null,
      row: Math.min(area.start.row, area.end.row),
      column: Math.min(area.start.column, area.end.column),
      endRow: Math.max(area.start.row, area.end.row),
      endColumn: Math.max(area.start.column, area.end.column),
    };
  });

export const clampFormulaRef = (ref: FormulaRef, rows: number, columns: number): FormulaRef | null =>
  ref.row < rows && ref.column < columns ? { ...ref, endRow: Math.min(ref.endRow, rows - 1), endColumn: Math.min(ref.endColumn, columns - 1) } : null;

export const goalSeekConverged = (value: number, target: number, start = target): boolean =>
  Number.isFinite(value) && Math.abs(value - target) <= Math.max(1e-9, Math.abs(target) * 1e-6, Math.abs(start - target) * 1e-9);

export type GoalSeekOutcome = { status: 'invalid' | 'already' | 'failed' | 'solved'; x: number; y: number };

const MAX_GOAL_CHANGE = 0.001;

export const solveGoalSeek = async (evalAt: (x: number) => Promise<number>, initialX: number, target: number): Promise<GoalSeekOutcome> => {
  let x0 = initialX;
  let y0 = await evalAt(x0);
  const startValue = y0;
  if (!Number.isFinite(y0)) return { status: 'invalid', x: x0, y: y0 };
  if (goalSeekConverged(y0, target)) return { status: 'already', x: x0, y: y0 };
  const miss = (y: number) => (Number.isFinite(y) ? Math.abs(y - target) : Number.POSITIVE_INFINITY);
  let best = { x: x0, y: y0 };
  const attempt = async (x: number) => {
    const y = await evalAt(x);
    if (miss(y) < miss(best.y)) best = { x, y };
    return y;
  };
  let x1 = x0 === 0 ? 10 : x0 * 1.1;
  let y1 = await attempt(x1);
  for (let iter = 0; iter < 24 && Number.isFinite(y1) && !goalSeekConverged(y1, target, startValue); iter++) {
    if (y1 === y0) x1 += Math.abs(x1) > 1 ? x1 * 0.05 : 1;
    else {
      const nextX = x1 - (y1 - target) * ((x1 - x0) / (y1 - y0));
      x0 = x1;
      y0 = y1;
      x1 = nextX;
    }
    y1 = await attempt(x1);
  }
  const accepts = (y: number) => goalSeekConverged(y, target, startValue) || miss(y) <= Math.min(MAX_GOAL_CHANGE, Math.abs(target || startValue) * MAX_GOAL_CHANGE);
  if (!accepts(best.y)) return { status: 'failed', ...best };
  const rounded = Math.round(best.x * 10000) / 10000;
  const roundedY = await evalAt(rounded);
  if (goalSeekConverged(roundedY, target, startValue) || miss(roundedY) <= miss(best.y)) return { status: 'solved', x: rounded, y: roundedY };
  await evalAt(best.x);
  return { status: 'solved', ...best };
};

export const maxRowLength = (rows: ArrayLike<ArrayLike<unknown>>, floor = 1): number => {
  let width = floor;
  for (let i = 0; i < rows.length; i++) if (rows[i].length > width) width = rows[i].length;
  return width;
};

export const minMaxOf = (values: readonly number[], emptyMin = 0, emptyMax = 100): { min: number; max: number } => {
  if (!values.length) return { min: emptyMin, max: emptyMax };
  let min = values[0];
  let max = values[0];
  for (let i = 1; i < values.length; i++) {
    if (values[i] < min) min = values[i];
    if (values[i] > max) max = values[i];
  }
  return { min, max };
};

export const excelSerialOfLocalDate = (date: Date): number =>
  Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(1899, 11, 30)) / 86400000);

const tsvField = (value: unknown): string => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[\t\r\n]|^"/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

export const valuesToTsv = (values: readonly (readonly unknown[])[]): string => values.map((row) => row.map(tsvField).join('\t')).join('\n');

const splitTsv = (text: string): string[][] => {
  const field = /"([^"]*(?:""[^"]*)*)"(?=[\t\n]|$)|[^\t\n]*/y;
  const rows: string[][] = [[]];
  for (let position = 0; ; position = field.lastIndex + 1) {
    field.lastIndex = position;
    const match = field.exec(text)!;
    const end = position + match[0].length;
    field.lastIndex = end;
    rows[rows.length - 1].push(match[1] === undefined ? match[0] : match[1].replaceAll('""', '"'));
    if (end >= text.length) return rows;
    if (text[end] === '\n') rows.push([]);
  }
};

export const parsePastedText = (text: string): CellInput[][] => {
  const rows = splitTsv(text.replace(/\r\n/g, '\n').replace(/\n$/, '')).map((row) => row.map((cell) => importedCell(cell)));
  const width = maxRowLength(rows);
  return rows.map((row) => {
    const copy = [...row];
    while (copy.length < width) copy.push('');
    return copy;
  });
};

const INVALID_SHEET_CHARS = /[\\/?*[\]:]/g;

export const sanitizeSheetName = (raw: string): string =>
  raw.replace(INVALID_SHEET_CHARS, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '').trim().slice(0, 31);

export const isSheetNameTaken = (taken: readonly string[], name: string): boolean => {
  const key = name.toLocaleLowerCase();
  return taken.some((item) => item.toLocaleLowerCase() === key);
};

export const uniqueSheetNameFrom = (taken: readonly string[], base: string): string => {
  const clean = sanitizeSheetName(base).slice(0, 28).trim() || 'Trang tính';
  if (!isSheetNameTaken(taken, clean)) return clean;
  for (let i = 2; i < 10000; i++) {
    const suffix = ` ${i}`;
    const candidate = `${clean.slice(0, 31 - suffix.length)}${suffix}`;
    if (!isSheetNameTaken(taken, candidate)) return candidate;
  }
  return `${clean.slice(0, 20)} ${Date.now() % 100000}`;
};

export const copySheetName = (taken: readonly string[], original: string): string => {
  const base = original.replace(/ \(\d+\)$/, '');
  for (let i = 2; ; i++) {
    const suffix = ` (${i})`;
    const candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    if (!isSheetNameTaken(taken, candidate)) return candidate;
  }
};

export const findSheetByName = <T extends { getSheetName: () => string }>(sheets: readonly T[], name: string): T | null => {
  const wanted = name.normalize('NFC').toLowerCase();
  return sheets.find((sheet) => sheet.getSheetName() === name) ?? sheets.find((sheet) => sheet.getSheetName().normalize('NFC').toLowerCase() === wanted) ?? null;
};

export type SplitPart = { text: string; quoted: boolean };

export const splitDelimited = (text: string, delimiter: string): SplitPart[] => {
  const parts: SplitPart[] = [];
  let current = '';
  let quoted = false;
  let inQuotes = false;
  let atStart = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"' && atStart && delimiter !== '"') {
      inQuotes = true;
      quoted = true;
      atStart = false;
    } else if (text.startsWith(delimiter, i)) {
      parts.push({ text: current, quoted });
      current = '';
      quoted = false;
      atStart = true;
      i += delimiter.length - 1;
    } else {
      if (ch !== ' ') atStart = false;
      current += ch;
    }
  }
  parts.push({ text: current, quoted });
  return parts;
};

export const textToColumnsRow = (value: unknown, delimiter: string): CellInput[] =>
  splitDelimited(value === null || value === undefined ? '' : String(value), delimiter).map((part) => (part.quoted ? literalCell(part.text) : importedCell(part.text.trim())));

export const formatCellsHAlign = (value: string): 'left' | 'center' | 'normal' | 'general' =>
  value === 'center' ? 'center' : value === 'normal' || value === 'right' ? 'normal' : value === 'left' ? 'left' : 'general';

export const shouldApplyHAlign = (prev: string, next: string): next is 'left' | 'center' | 'normal' =>
  next !== prev && (next === 'left' || next === 'center' || next === 'normal');

type CellRect = { startRow: number; endRow: number; startColumn: number; endColumn: number };

export const summarizeRectSelection = (rects: readonly CellRect[], limit: number): { selectedRects: number; selectedCells: number; truncated: boolean } => {
  const used = rects.slice(0, limit);
  let selectedCells = 0;
  for (const r of used) selectedCells += (r.endRow - r.startRow + 1) * (r.endColumn - r.startColumn + 1);
  return { selectedRects: used.length, selectedCells, truncated: rects.length > limit };
};

export const findAutoSumRange = (isNumeric: (row: number, column: number) => boolean, row: number, column: number): CellRect | null => {
  let top = row - 1;
  while (top >= 0 && isNumeric(top, column)) top -= 1;
  if (top < row - 1) return { startRow: top + 1, endRow: row - 1, startColumn: column, endColumn: column };
  let left = column - 1;
  while (left >= 0 && isNumeric(row, left)) left -= 1;
  if (left < column - 1) return { startRow: row, endRow: row, startColumn: left + 1, endColumn: column - 1 };
  return null;
};

const GROUPED_VI_DECIMAL = /^[-+]?[1-9]\d{0,2}(?:\.\d{3})+,\d+%?$/;
const GROUPED_EN_DECIMAL = /^[-+]?[1-9]\d{0,2}(?:(?:,\d{3})+\.\d+|(?:,\d{3}){2,})%?$/;
const GROUPED_VI_INTEGER = /^[-+]?[1-9]\d{0,2}(?:\.\d{3})+%?$/;
const POINT_DECIMAL = /^[-+]?\d+\.\d+%?$/;
const SHORT_VI_DATE = /^(\d{1,2})[/-](\d{1,2})$/;

const SPLIT_DIGITS = /^[-+(]?\d+(?:\.+\d+)*\.+\d+(?:%|\)|)$/;
const POINT_DATE = /^(?:(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})|(\d{4})\.(\d{1,2})\.(\d{1,2}))$/;
const POINT_EXPONENT = /^[-+]?\d+\.\d+e[-+]?\d+$/i;

const isPointDate = (text: string): boolean => {
  const parts = POINT_DATE.exec(text);
  if (!parts) return false;
  const [day, month, year] = (parts[1] ? [parts[1], parts[2], parts[3]] : [parts[6], parts[5], parts[4]]).map(Number);
  return month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year < 100 ? 2000 + year : year, month, 0)).getUTCDate();
};

const isSplitDigits = (text: string): boolean => {
  if (!SPLIT_DIGITS.test(text) || isPointDate(text)) return false;
  const [, ...groups] = text.replace(/^[-+(]|[%)]$/g, '').split('.');
  return groups.length > 1 && groups.some((group) => group.length !== 3);
};

export type TypedTextContext = { vietnamese: boolean; year: number };

export const normalizeTypedText = (text: string, { vietnamese, year }: TypedTextContext): string => {
  const trimmed = text.trim();
  if (GROUPED_VI_DECIMAL.test(trimmed)) {
    const plain = trimmed.replace(/\./g, '');
    return vietnamese ? plain : plain.replace(',', '.');
  }
  if (!vietnamese) return text;
  if (GROUPED_EN_DECIMAL.test(trimmed)) return trimmed.replace(/,/g, '').replace('.', ',');
  if (POINT_EXPONENT.test(trimmed) || (POINT_DECIMAL.test(trimmed) && !GROUPED_VI_INTEGER.test(trimmed))) return trimmed.replace('.', ',');
  const short = SHORT_VI_DATE.exec(trimmed);
  if (!short) return text;
  const day = Number(short[1]);
  const month = Number(short[2]);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return text;
  return `${day}/${month}/${year}`;
};

type TypedTextStyle = Record<string, unknown>;

const stableStyleKey = (style: TypedTextStyle): string =>
  JSON.stringify(Object.keys(style).filter((key) => style[key] !== undefined && style[key] !== null).sort().map((key) => [key, style[key]]));

const uniformTypedText = (snapshot: IDocumentData): { text: string; style: TypedTextStyle } | null => {
  const body = snapshot.body;
  if (!body || body.customBlocks?.length || body.customRanges?.length || (body.paragraphs?.length ?? 0) > 1 || body.paragraphs?.some((paragraph) => paragraph.bullet)) return null;
  const text = body.dataStream.replace(/\r\n$/, '');
  if (!text || /[\r\n]/.test(text)) return null;
  const base = (snapshot.documentStyle?.textStyle ?? {}) as TypedTextStyle;
  let style: TypedTextStyle | null = null;
  let position = 0;
  for (const run of body.textRuns ?? []) {
    if (run.st >= text.length) break;
    if (run.st > position) return null;
    const merged = { ...base, ...(run.ts as TypedTextStyle | undefined) };
    if ('va' in merged) return null;
    if (style && stableStyleKey(style) !== stableStyleKey(merged)) return null;
    style = merged;
    position = run.ed;
  }
  return style && position >= text.length ? { text, style } : null;
};

export const normalizeTypedCell = (cell: Nullable<ICellData>, context: TypedTextContext): Nullable<ICellData> => {
  if (!cell || cell.f || (cell.t !== undefined && cell.t !== null)) return cell;
  if (cell.p) {
    const uniform = uniformTypedText(cell.p);
    if (!uniform) return cell;
    if (context.vietnamese && isSplitDigits(uniform.text.trim())) return { ...cell, p: null, v: uniform.text.trim(), t: FORCED_TEXT_CELL, s: uniform.style as ICellData['s'] };
    return { ...cell, p: null, v: normalizeTypedText(uniform.text, context), s: uniform.style as ICellData['s'] };
  }
  if (typeof cell.v !== 'string') return cell;
  if (context.vietnamese && isSplitDigits(cell.v.trim())) return { ...cell, v: cell.v.trim(), t: FORCED_TEXT_CELL };
  const text = normalizeTypedText(cell.v, context);
  return text === cell.v ? cell : { ...cell, v: text };
};

export const usesVietnameseNumbers = (workbookLocale: string | undefined, language: string): boolean =>
  workbookLocale ? workbookLocale !== 'enUS' : language !== 'en';

export const plainNumberText = (value: unknown, vietnamese: boolean): string => {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return vietnamese && typeof value === 'number' && /^-?\d+\.\d+$/.test(text) ? text.replace('.', ',') : text;
};

export type CellInput = string | number | boolean | ICellData;

const NO_CONTENT = { p: null, f: null, si: null } as const;
const TEXT_CELL = 1;
const NUMBER_CELL = 2;
const BOOLEAN_CELL = 3;
const FORCED_TEXT_CELL = 4;

const isFormulaText = (text: string): boolean => text.startsWith('=') && text.length > 1;

export const literalCell = (value: unknown): CellInput => {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string') return isFormulaText(value) ? value : { v: value, t: TEXT_CELL, ...NO_CONTENT };
  return value as CellInput;
};

export const copiedCell = (raw: Nullable<ICellData>, value: unknown, keepRichText: boolean): CellInput => {
  if (value === null || value === undefined || value === '') return '';
  const source = raw || null;
  if (source?.t === BOOLEAN_CELL) return { v: source.v, t: BOOLEAN_CELL, ...NO_CONTENT };
  if (typeof value !== 'string') return value as CellInput;
  return { v: value, t: source?.t === FORCED_TEXT_CELL ? FORCED_TEXT_CELL : TEXT_CELL, ...NO_CONTENT, ...(keepRichText && source?.p ? { p: source.p } : {}) };
};

const numberCell = (value: number, pattern: string): ICellData => ({ v: value, t: NUMBER_CELL, s: { n: { pattern } }, ...NO_CONTENT });

export const todayCell = (date: Date): ICellData => numberCell(excelSerialOfLocalDate(date), 'dd/mm/yyyy');

const VI_DATE = /^(\d{1,2})([/-])(\d{1,2})\2(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const CLOCK = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const PERCENT = /^(-?\d+(?:[.,]\d+)?)\s?%$/;

const dateSerial = (year: number, month: number, day: number): number | null => {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1900 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  const serial = Math.round((date.getTime() - Date.UTC(1899, 11, 30)) / 86400000);
  return serial < 61 ? null : serial;
};

const clockFraction = (hours?: string, minutes?: string, seconds?: string): number | null => {
  if (hours === undefined) return 0;
  if (Number(hours) > 23 || Number(minutes) > 59 || Number(seconds ?? 0) > 59) return null;
  return (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds ?? 0)) / 86400;
};

const clockPattern = (hours?: string, seconds?: string): string => (hours === undefined ? '' : seconds === undefined ? ' hh:mm' : ' hh:mm:ss');

export const importedCell = (text: string): CellInput => {
  const trimmed = text.trim();
  if (trimmed === '') return '';
  if (isFormulaText(trimmed)) return trimmed;
  if (IP_ADDRESS.test(trimmed)) return literalCell(trimmed);
  const parsed = coerceImportedCell(trimmed);
  if (typeof parsed === 'number') return parsed;
  if (/^(true|false)$/i.test(trimmed)) return trimmed.toLowerCase() === 'true';
  const percent = PERCENT.exec(trimmed);
  if (percent) {
    const decimals = percent[1].split(/[.,]/)[1]?.length ?? 0;
    const value = Number((Number(percent[1].replace(',', '.')) / 100).toPrecision(15));
    return numberCell(value, decimals ? `0.${'0'.repeat(decimals)}%` : '0%');
  }
  const vi = VI_DATE.exec(trimmed);
  const iso = vi ? null : ISO_DATE.exec(trimmed);
  if (vi || iso) {
    const parts = vi ? [vi[4], vi[3], vi[1], vi[5], vi[6], vi[7]] : (iso as RegExpExecArray).slice(1);
    const serial = dateSerial(Number(parts[0]), Number(parts[1]), Number(parts[2]));
    const fraction = clockFraction(parts[3], parts[4], parts[5]);
    if (serial !== null && fraction !== null) {
      const day = vi ? ['dd', 'mm', 'yyyy'].join(vi[2]) : 'yyyy-mm-dd';
      return numberCell(serial + fraction, `${day}${clockPattern(parts[3], parts[5])}`);
    }
  }
  const clock = CLOCK.exec(trimmed);
  const time = clock ? clockFraction(clock[1], clock[2], clock[3]) : null;
  if (clock && time !== null) return numberCell(time, clockPattern(clock[1], clock[3]).trim());
  return literalCell(text);
};

export const importedRows = (rows: string[][]): CellInput[][] => {
  const [header = [], ...body] = rows;
  const width = maxRowLength(rows);
  const titles = header.map((cell) => literalCell(cell));
  const typed = inferDelimitedRows(rows, width).slice(1);
  return [
    titles,
    ...body.map((row, r) =>
      row.map((text, column) => {
        const cell = typed[r][column];
        const trimmed = text.trim();
        if (trimmed === '' || isFormulaText(trimmed) || CLOCK.test(trimmed)) return importedCell(text);
        if (cell.kind === 'text') return literalCell(text);
        if (cell.kind === 'boolean') return cell.value;
        const { value, format } = delimitedCellValue(cell);
        return format ? numberCell(value.v as number, format) : (value.v as number);
      })
    ),
  ];
};

export type SelectionStats = { count: number; numericCount: number; sum: number; avg: number; min: number; max: number };

export const selectionStats = (
  rects: readonly CellRect[],
  used: { lastRow: number; lastColumn: number },
  read: (row: number, column: number) => Nullable<ICellData>,
  isRowVisible: (row: number) => boolean
): SelectionStats => {
  let count = 0;
  let numericCount = 0;
  let sum = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const rect of rects) {
    const single = rect.startRow === rect.endRow && rect.startColumn === rect.endColumn;
    for (let row = rect.startRow; row <= Math.min(rect.endRow, used.lastRow); row++) {
      if (!single && !isRowVisible(row)) continue;
      for (let column = rect.startColumn; column <= Math.min(rect.endColumn, used.lastColumn); column++) {
        const cell = read(row, column) || null;
        const value = cell?.v;
        if (value === null || value === undefined || value === '') {
          if (cell?.p?.body && cell.p.body.dataStream.replace(/\r\n$/, '')) count += 1;
          continue;
        }
        count += 1;
        if (cell?.t === BOOLEAN_CELL || (typeof value !== 'number' && cell?.t !== NUMBER_CELL)) continue;
        const number = Number(value);
        if (!Number.isFinite(number)) continue;
        numericCount += 1;
        sum += number;
        if (number < min) min = number;
        if (number > max) max = number;
      }
    }
  }
  sum = Number(sum.toPrecision(15));
  return numericCount
    ? { count, numericCount, sum, avg: Number((sum / numericCount).toPrecision(15)), min, max }
    : { count, numericCount, sum: 0, avg: 0, min: 0, max: 0 };
};

export const keepGridFocus = (event: { target: EventTarget | null; preventDefault: () => void }): void => {
  const target = event.target as Element | null;
  if (target?.closest('button') && !target.closest('input, select, textarea')) event.preventDefault();
};

export const normalizePastedCell = <T extends ICellData>(cell: T, context: TypedTextContext): Partial<ICellData> => {
  if (typeof cell.v !== 'string' || cell.p) return {};
  const text = cell.v.replace(/[ \r]+$/, '');
  const hasPattern = Boolean(typeof cell.s === 'object' && cell.s?.n?.pattern);
  if (!hasPattern && context.vietnamese && isSplitDigits(text)) return { v: text, t: FORCED_TEXT_CELL };
  return { v: hasPattern ? text : normalizeTypedText(text, context) };
};

type TextFinderOptions = { matchCaseAsync: (value: boolean) => Promise<unknown>; matchEntireCellAsync: (value: boolean) => Promise<unknown> };

export const openTextFinder = async <T extends TextFinderOptions>(
  api: { createTextFinderAsync: (text: string) => Promise<Nullable<T>> },
  query: string,
  { matchCase, wholeCell }: { matchCase: boolean; wholeCell: boolean }
): Promise<T | null> => {
  const finder = await api.createTextFinderAsync(query);
  if (!finder) return null;
  if (matchCase) await finder.matchCaseAsync(true);
  if (wholeCell) await finder.matchEntireCellAsync(true);
  return finder;
};

export const replacedDecimalText = (cell: Nullable<ICellData>, query: string, replacement: string, vietnamese: boolean, wholeCell: boolean): string | null => {
  if (!vietnamese || !query.includes(',') || !cell || cell.f || cell.si || typeof cell.v !== 'number') return null;
  const text = plainNumberText(cell.v, true);
  if (wholeCell ? text !== query : !text.includes(query)) return null;
  return text.split(query).join(replacement);
};

type FilteredWorkbook = { locale?: string; resources?: { name: string; data: string }[]; sheets?: unknown };

type FilterResource = Record<string, { filterColumns?: { filters?: { filters?: string[] } }[] } | null>;

export const withLocalizedFilters = <T extends FilteredWorkbook>(workbook: T, vietnamese: boolean): T => {
  if (!vietnamese || !workbook.resources) return workbook;
  let changed = false;
  const resources = workbook.resources.map((resource) => {
    if (resource.name !== 'SHEET_FILTER_PLUGIN' || !/"-?\d+\.\d+"/.test(resource.data)) return resource;
    try {
      const filters = JSON.parse(resource.data) as FilterResource;
      for (const column of Object.values(filters).flatMap((filter) => filter?.filterColumns ?? [])) {
        const values = column.filters?.filters;
        if (!values) continue;
        const missing = values.filter((value) => /^-?\d+\.\d+$/.test(value)).map((value) => value.replace('.', ',')).filter((value) => !values.includes(value));
        if (!missing.length) continue;
        values.push(...missing);
        changed = true;
      }
      return { ...resource, data: JSON.stringify(filters) };
    } catch {
      return resource;
    }
  });
  return changed ? { ...workbook, resources } : workbook;
};

type HiddenRows = Record<number, { hd?: number } & Record<string, unknown>>;
type RowHidingWorkbook = { resources?: unknown; sheets?: unknown };

const markFilteredRows = <T extends RowHidingWorkbook>(workbook: T, hidden: boolean): T => {
  const stored = (workbook.resources as { name: string; data: string }[] | undefined)?.find((resource) => resource?.name === 'SHEET_FILTER_PLUGIN')?.data;
  if (!workbook.sheets || !stored?.includes('"cachedFilteredOut"')) return workbook;
  let filters: Record<string, { cachedFilteredOut?: number[] } | null>;
  try {
    filters = JSON.parse(stored) as typeof filters;
  } catch {
    return workbook;
  }
  const sheets = { ...workbook.sheets } as Record<string, { rowData?: HiddenRows } | undefined>;
  for (const [id, filter] of Object.entries(filters)) {
    const sheet = sheets[id];
    if (!sheet || !filter?.cachedFilteredOut?.length) continue;
    const rowData: HiddenRows = { ...sheet.rowData };
    for (const row of filter.cachedFilteredOut) {
      if (hidden) rowData[row] = { ...rowData[row], hd: 1 };
      else if (rowData[row]?.hd) rowData[row] = { ...rowData[row], hd: 0 };
    }
    sheets[id] = { ...sheet, rowData };
  }
  return { ...workbook, sheets };
};

export const withoutFilteredRowFlags = <T extends RowHidingWorkbook>(workbook: T): T => markFilteredRows(workbook, false);
export const withFilteredRowsHidden = <T extends RowHidingWorkbook>(workbook: T): T => markFilteredRows(workbook, true);

type RegionCells = Record<string, Record<string, { v?: unknown; f?: unknown } | null | undefined> | undefined>;

export const smartTableRegion = (cells: RegionCells, merges: readonly CellRect[], row: number, column: number): CellRect | null => {
  const filled = new Map<number, Set<number>>();
  const used: CellRect = { startRow: Infinity, startColumn: Infinity, endRow: -1, endColumn: -1 };
  for (const [rowKey, line] of Object.entries(cells)) {
    for (const [columnKey, cell] of Object.entries(line ?? {})) {
      if (!cell || (!cell.f && (cell.v === undefined || cell.v === null || cell.v === ''))) continue;
      const r = Number(rowKey);
      const c = Number(columnKey);
      const known = filled.get(r) ?? new Set<number>();
      filled.set(r, known.add(c));
      used.startRow = Math.min(used.startRow, r);
      used.startColumn = Math.min(used.startColumn, c);
      used.endRow = Math.max(used.endRow, r);
      used.endColumn = Math.max(used.endColumn, c);
    }
  }
  if (used.endRow < 0) return null;
  const anyFilled = (r0: number, r1: number, c0: number, c1: number) => {
    for (let r = r0; r <= r1; r++) {
      const line = filled.get(r);
      if (line) for (let c = c0; c <= c1; c++) if (line.has(c)) return true;
    }
    return false;
  };
  const box: CellRect = { startRow: row, startColumn: column, endRow: row, endColumn: column };
  for (let growing = true; growing; ) {
    growing = false;
    while (box.startRow > used.startRow && anyFilled(box.startRow - 1, box.startRow - 1, box.startColumn - 1, box.endColumn + 1)) {
      box.startRow -= 1;
      growing = true;
    }
    while (box.endRow < used.endRow && anyFilled(box.endRow + 1, box.endRow + 1, box.startColumn - 1, box.endColumn + 1)) {
      box.endRow += 1;
      growing = true;
    }
    while (box.startColumn > used.startColumn && anyFilled(box.startRow - 1, box.endRow + 1, box.startColumn - 1, box.startColumn - 1)) {
      box.startColumn -= 1;
      growing = true;
    }
    while (box.endColumn < used.endColumn && anyFilled(box.startRow - 1, box.endRow + 1, box.endColumn + 1, box.endColumn + 1)) {
      box.endColumn += 1;
      growing = true;
    }
  }
  while (box.startRow < box.endRow && !anyFilled(box.startRow, box.startRow, box.startColumn, box.endColumn)) box.startRow += 1;
  while (box.endRow > box.startRow && !anyFilled(box.endRow, box.endRow, box.startColumn, box.endColumn)) box.endRow -= 1;
  while (box.startColumn < box.endColumn && !anyFilled(box.startRow, box.endRow, box.startColumn, box.startColumn)) box.startColumn += 1;
  while (box.endColumn > box.startColumn && !anyFilled(box.startRow, box.endRow, box.endColumn, box.endColumn)) box.endColumn -= 1;
  const region = box.endRow > box.startRow ? box : used;
  const hasTitle = merges.some((m) => m.startRow === region.startRow && m.endRow === region.startRow && m.endColumn - m.startColumn >= 2 && m.startColumn <= region.endColumn && m.endColumn >= region.startColumn);
  return hasTitle && region.endRow >= region.startRow + 2 ? { ...region, startRow: region.startRow + 1 } : region;
};

const SORT_COLLATOR = new Intl.Collator('vi');

const sortKey = (cell: Nullable<ICellData>): { rank: number; value: number | string } | null => {
  if (!cell) return null;
  const rich = cell.p?.body?.dataStream.replace(/\r\n$/, '');
  const value = rich || cell.v;
  if (value === null || value === undefined || value === '') return null;
  if (cell.t === BOOLEAN_CELL || typeof value === 'boolean') return { rank: 2, value: Number(value) };
  if (!rich && (typeof value === 'number' || cell.t === NUMBER_CELL)) return { rank: 0, value: Number(value) };
  return { rank: 1, value: String(value) };
};

export const compareSortCells = (direction: 1 | -1, a: Nullable<ICellData>, b: Nullable<ICellData>): number => {
  const left = sortKey(a);
  const right = sortKey(b);
  if (!left || !right) return Number(!left) - Number(!right);
  if (left.rank !== right.rank) return direction * (left.rank - right.rank);
  if (typeof left.value === 'string') return direction * SORT_COLLATOR.compare(left.value, String(right.value));
  return direction * (left.value - Number(right.value));
};

export const replaceActiveWorkbook = (
  api: { disposeUnit: (id: string) => unknown; createWorkbook: (data: never) => unknown },
  current: { getId: () => string; save: () => unknown },
  next: unknown
): void => {
  const previous = structuredClone(current.save());
  api.disposeUnit(current.getId());
  try {
    api.createWorkbook(withLocalizedFilters(withoutFilteredRowFlags(next as FilteredWorkbook), usesVietnameseNumbers((next as FilteredWorkbook).locale, getLanguage())) as never);
  } catch (error) {
    api.createWorkbook(previous as never);
    throw error;
  }
};

export type TypedCell = { sheetId: string; row: number; column: number; text: string };

export const TYPED_CELL_PAUSE_MS = 700;

export const awaitsReference = (text: string): boolean => {
  const code = text.replace(/"(?:[^"]|"")*"/g, '0');
  return !code.includes('"') && /^=(?:.*[=(,;:+\-*/^&<>])?\s*$/s.test(code);
};

export type PointedReference = { text: string; start: number; end: number };

const stillPointed = (text: string, caret: number, last: PointedReference | null): last is PointedReference => last !== null && last.text === text && last.end === caret;

export const canPointReference = (text: string, caret: number, last: PointedReference | null): boolean => stillPointed(text, caret, last) || awaitsReference(text.slice(0, caret));

export function pointReference(text: string, caret: number, last: PointedReference | null, reference: string): PointedReference | null {
  if (!canPointReference(text, caret, last)) return null;
  const start = stillPointed(text, caret, last) ? last.start : caret;
  return { text: `${text.slice(0, start)}${reference}${text.slice(caret)}`, start, end: start + reference.length };
}

export function closeFormula(text: string): string {
  const code = text.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g, '');
  if (/["']/.test(code)) return text;
  const open = (code.match(/\(/g)?.length ?? 0) - (code.match(/\)/g)?.length ?? 0);
  return open > 0 ? text + ')'.repeat(open) : text;
}

function withCell(workbook: WorkbookData, { sheetId, row, column }: TypedCell, cell: CellValue): WorkbookData {
  const sheet = workbook.sheets[sheetId];
  return { ...workbook, sheets: { ...workbook.sheets, [sheetId]: { ...sheet, cellData: { ...sheet.cellData, [row]: { ...sheet.cellData?.[row], [column]: cell } } } } };
}

const SET_VALUES_COMMAND = 'sheet.command.set-range-values';
const SET_FORMAT_MUTATION = 'sheet.mutation.set.numfmt';

export type SettledCell = { v: string | number; t: number; pattern?: string };

export function settleTypedCell(interceptors: Pick<SheetInterceptorService, 'onWriteCell' | 'onCommandExecute'>, workbook: Workbook, { sheetId, row, column, text }: TypedCell): SettledCell | null {
  const worksheet = workbook.getSheetBySheetId(sheetId);
  if (!worksheet || !text || (text.length > 1 && text.startsWith('='))) return null;
  if (text.startsWith("'")) return { v: text.slice(1), t: FORCED_TEXT_CELL };
  const raw = worksheet.getCellRaw(row, column);
  if (workbook.getStyles().getStyleByCell(raw)?.n?.pattern === '@') return { v: text, t: TEXT_CELL };
  const written = interceptors.onWriteCell(workbook, worksheet, row, column, { ...raw, ...NO_CONTENT, v: text, t: undefined });
  const range = { startRow: row, endRow: row, startColumn: column, endColumn: column };
  const { redos } = interceptors.onCommandExecute({ id: SET_VALUES_COMMAND, params: { unitId: workbook.getUnitId(), subUnitId: sheetId, range, value: written } });
  const format = redos.find(({ id }) => id === SET_FORMAT_MUTATION)?.params as { refMap?: Record<string, { pattern: string }> } | undefined;
  const pattern = Object.values(format?.refMap ?? {})[0]?.pattern;
  const { v, t } = written ?? {};
  if (typeof v === 'number') return { v, t: t ?? NUMBER_CELL, ...(pattern && { pattern }) };
  if (typeof v !== 'string') return null;
  if (t) return { v, t };
  if (/^(?:true|false)$/i.test(v)) return { v: v.toLowerCase() === 'true' ? 1 : 0, t: BOOLEAN_CELL };
  return v.trim() && Number.isFinite(Number(v)) ? { v: Number(v), t: NUMBER_CELL } : { v, t: TEXT_CELL };
}

export function withTypedCell(workbook: WorkbookData, typed: TypedCell | null, settled: SettledCell | null = null): WorkbookData {
  const sheet = typed && workbook.sheets[typed.sheetId];
  if (!typed || !sheet) return workbook;
  const row = sheet.cellData?.[typed.row] ?? {};
  const style = row[typed.column]?.s;
  const plainNumber = /^-?(?:0|[1-9]\d{0,14})$/.test(typed.text);
  const formula = typed.text.length > 1 && typed.text.startsWith('=');
  if (settled) {
    const { pattern, ...value } = settled;
    const base = typeof style === 'string' ? workbook.styles?.[style] : style;
    const s = pattern ? { ...base, n: { pattern } } : style;
    return withCell(workbook, typed, { ...(s === undefined ? {} : { s }), ...value });
  }
  const cell = { ...(style === undefined ? {} : { s: style }), ...(formula ? { f: typed.text } : typed.text ? { v: plainNumber ? Number(typed.text) : typed.text, t: plainNumber ? 2 : 1 } : {}) };
  return withCell(workbook, typed, cell);
}
