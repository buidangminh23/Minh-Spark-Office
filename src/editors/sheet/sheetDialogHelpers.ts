import { parseUserNumber } from './sheetUiHelpers';

export const upperRangeText = (text: string): string => {
  const bang = text.lastIndexOf('!');
  return bang < 0 ? text.toUpperCase() : text.slice(0, bang + 1) + text.slice(bang + 1).toUpperCase();
};

const MAX_COLUMN_NUMBER = 16384;
const MAX_ROW_NUMBER = 1048576;

const columnNumber = (letters: string) => {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
};

export type DefinedNameProblem = 'invalid' | 'cellLike' | 'duplicate';

export const definedNameProblem = (name: string, existing: readonly string[]): DefinedNameProblem | null => {
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) return 'invalid';
  if (/^[RrCc]$/.test(name) || /^[Rr]\d*[Cc]\d*$/.test(name)) return 'cellLike';
  const cell = /^([A-Za-z]{1,3})(\d+)$/.exec(name);
  if (cell) {
    const row = Number(cell[2]);
    if (columnNumber(cell[1]) <= MAX_COLUMN_NUMBER && row >= 1 && row <= MAX_ROW_NUMBER) return 'cellLike';
  }
  const lower = name.toLowerCase();
  if (existing.some((item) => item.toLowerCase() === lower)) return 'duplicate';
  return null;
};

export const defaultNameRef = (sheetName: string, rangeA1: string): string => {
  const absolute = rangeA1.replace(/\$?([A-Za-z]{1,3})\$?(\d+)/g, (_match, col: string, row: string) => `$${col.toUpperCase()}$${row}`);
  return `'${sheetName.replace(/'/g, "''")}'!${absolute}`;
};

export const effectiveSubtotalColumns = (groupColumn: number, valueColumns: readonly number[]): number[] =>
  valueColumns.filter((column) => column !== groupColumn);

export type SparklineKindLike = 'line' | 'column' | 'winloss';

export const sparklineScale = (values: readonly number[], kind: SparklineKindLike): { min: number; max: number } => {
  if (!values.length) return { min: 0, max: 1 };
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  if (kind === 'line') return lo === hi ? { min: lo - 1, max: hi + 1 } : { min: lo, max: hi };
  const min = Math.min(0, lo);
  const max = Math.max(0, hi);
  return min === max ? { min, max: min + 1 } : { min, max };
};

export type SpellingLike = { text: string; suggestion: string | null };

export const spellingPending = <T>(issues: readonly T[], done: ReadonlySet<T>): T[] => issues.filter((issue) => !done.has(issue));

export const spellingGroup = <T extends SpellingLike>(pending: readonly T[], head: T, all: boolean, applied: boolean): T[] => {
  if (!all) return [head];
  return applied
    ? pending.filter((item) => item.text === head.text && item.suggestion === head.suggestion)
    : pending.filter((item) => item.text.toLowerCase() === head.text.toLowerCase());
};

export type ScenarioDraftResult =
  | { ok: true; cells: { a1: string; value: string }[] }
  | { ok: false; reason: 'noCells' }
  | { ok: false; reason: 'badCell'; cell: string }
  | { ok: false; reason: 'mismatch'; cells: number; values: number };

export const parseScenarioDraft = (cellsText: string, valuesText: string): ScenarioDraftResult => {
  const cells = cellsText
    .split(',')
    .map((item) => item.trim().replace(/\$/g, '').toUpperCase())
    .filter(Boolean);
  if (!cells.length) return { ok: false, reason: 'noCells' };
  const bad = cells.find((cell) => !/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(cell));
  if (bad) return { ok: false, reason: 'badCell', cell: bad };
  const values = valuesText.split(';');
  while (values.length > cells.length && values[values.length - 1].trim() === '') values.pop();
  if (values.length !== cells.length) return { ok: false, reason: 'mismatch', cells: cells.length, values: values.length };
  return { ok: true, cells: cells.map((a1, i) => ({ a1, value: values[i].trim() })) };
};

export const alignTranslations = (output: string, expected: number): string[] | null => {
  const lines = output.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length > expected && lines[lines.length - 1].trim() === '') lines.pop();
  while (lines.length > expected && lines[0].trim() === '') lines.shift();
  return lines.length === expected ? lines.map((line) => line.trim()) : null;
};

export const serialToLocalDate = (serial: number): Date => {
  const utc = new Date(Math.round((serial - 25569) * 86400000));
  return new Date(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());
};

export const pickDefaultDateColumn = (headers: readonly string[], dateColumns: readonly number[]): number => {
  const named = dateColumns.find((index) => /ngày|date|thời gian|hạn/i.test(headers[index] ?? ''));
  return named ?? dateColumns[0] ?? 0;
};

export const parseClamped = (text: string, min: number, max: number): number | null => {
  const n = parseUserNumber(text, Number.NaN);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
};

export const colorIdForBackground = <T extends { id: string; background: string }>(background: string | null | undefined, colors: readonly T[]): T['id'] | null => {
  if (!background) return null;
  const wanted = background.trim().toLowerCase();
  return colors.find((item) => item.background.toLowerCase() === wanted)?.id ?? null;
};

export const shouldCloseOnEscape = (event: { key: string; defaultPrevented: boolean; target: EventTarget | null }): boolean => {
  if (event.key !== 'Escape' || event.defaultPrevented) return false;
  const target = event.target as { tagName?: string; isContentEditable?: boolean } | null;
  return target?.tagName !== 'TEXTAREA' && !target?.isContentEditable;
};

const ROW_EDGE = 0.5;

export type RowSpanBounds = { first: number[]; last: number[] };

export const rowSpanBounds = (spans: readonly number[]): RowSpanBounds => {
  const first = spans.map((_, i) => i);
  const last = spans.map((_, i) => i);
  spans.forEach((span, start) => {
    const end = Math.min(spans.length - 1, start + Math.max(1, span) - 1);
    for (let i = start; i <= end; i += 1) {
      first[i] = Math.min(first[i], start);
      last[i] = Math.max(last[i], end);
    }
  });
  return { first, last };
};

export const printRowWindow = (
  tops: readonly number[],
  bottoms: readonly number[],
  bounds: RowSpanBounds,
  offset: number,
  height: number,
  repeat: number
): { rows: number[]; shift: number } => {
  const end = offset + height;
  const touched = tops.flatMap((top, i) => {
    const inside = top >= offset - ROW_EDGE && bottoms[i] <= end + ROW_EDGE;
    const crossing = top < end - ROW_EDGE && bottoms[i] > offset + ROW_EDGE;
    return i >= repeat && (inside || crossing) ? [i] : [];
  });
  if (!touched.length) return { rows: [], shift: 0 };
  let from = touched[0];
  while (bounds.first[from] < from) from = bounds.first[from];
  let to = touched[touched.length - 1];
  while (bounds.last[to] > to) to = bounds.last[to];
  const shift = offset - tops[from];
  return { rows: Array.from({ length: to - from + 1 }, (_, i) => from + i), shift: shift > ROW_EDGE ? shift : 0 };
};

export const normalizeValidationRule = <T extends { kind: string; minVal: string; maxVal: string }>(rule: T): T => {
  if (rule.kind !== 'numberBetween') return rule;
  const min = parseUserNumber(rule.minVal, Number.NaN);
  const max = parseUserNumber(rule.maxVal, Number.NaN);
  return min > max ? { ...rule, minVal: rule.maxVal, maxVal: rule.minVal } : rule;
};

export const validationSourceReady = (kind: string, text: string): boolean => (kind !== 'range' && kind !== 'formula') || text.trim() !== '';

export const conditionalInputReady = (ruleType: string, val1: string, val2: string): boolean => {
  if (ruleType === 'textContains') return val1.trim() !== '';
  if (!['gt', 'lt', 'between', 'eq'].includes(ruleType)) return true;
  const needed = ruleType === 'between' ? [val1, val2] : [val1];
  return needed.every((text) => Number.isFinite(parseUserNumber(text, Number.NaN)));
};

const MAX_STORED_SCALE = 4;

export const printScalePercent = (stored: number): number => (stored <= MAX_STORED_SCALE ? Math.round(stored * 100) : stored);

export const printScaleToStore = (percent: number): number => percent / 100;

export const inkPointsOnRelease = (points: readonly number[]): number[] => (points.length === 2 ? [...points, ...points] : [...points]);
