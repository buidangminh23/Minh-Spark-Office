import type { CellObject } from 'xlsx';
import type { RuleLosses } from './ruleLosses';
import { joinBiffRecords, readBiffRecords, viewOf, type BiffRecord as Entry } from './xlsBiff';
import { BUILT_IN } from './xlsxSystemFormats';
import type { BookRules } from './xlsxRuleModel';

const BOF = 0x809;
const FILE_PASS = 0x2f;
const FORMAT = 0x41e;
const EXTENDED_FORMAT = 0xe0;
const FORMULA = 0x6;
const ARRAY = 0x221;
const STRING = 0x207;
const LABEL = 0x204;
const NUMBER = 0x203;
const BOOL_ERROR = 0x205;
const CONTINUE = 0x3c;
const SHARED = 0x4bc;
const TABLE = 0x236;
const BOUND_SHEET = 0x85;
const RECORD_CHARS = 4110;
const SHOWN_BOOLEAN = '"TRUE";"TRUE";"FALSE"';
const MAX_STYLES = 4000;
const FIRST_CUSTOM_FORMAT = 163;
const CENTERED = 0x22;
const NUMBER_FORMAT_USED = 0x04;
const ALIGNMENT_USED = 0x10;
const RULE_GROUP = 0x1b0;
const RULE = 0x1b1;
const UNWRITTEN_RULE = 0xffff;
const BIFF8 = 0x600;
const ARRAY_MEMBER = 0x01;
const SAVED_RESULTS = /^(?:xl(?:sx|sm|tx|tm|sb|s|t)|f?ods|ots)$/;

export type WorkbookSource = { bytes: Uint8Array; extension: string };

function formatRecord(id: number, pattern: string): Entry {
  const data = new Uint8Array(5 + pattern.length * 2);
  const view = viewOf(data);
  view.setUint16(0, id, true);
  view.setUint16(2, pattern.length, true);
  data[4] = 1;
  for (let index = 0; index < pattern.length; index++) view.setUint16(5 + index * 2, pattern.charCodeAt(index), true);
  return { type: FORMAT, data, at: -1 };
}

function savedResult(formula: Entry, text: Entry | undefined): Entry {
  const place = formula.data.subarray(0, 6);
  const value = formula.data.subarray(6, 14);
  const cell = (type: number, content: Uint8Array): Entry => ({ type, data: Uint8Array.from([...place, ...content]), at: formula.at });
  if (value[6] !== 0xff || value[7] !== 0xff) return cell(NUMBER, value);
  if (value[0] === 1 || value[0] === 2) return cell(BOOL_ERROR, Uint8Array.of(value[2], value[0] - 1));
  return cell(LABEL, value[0] === 0 && text ? text.data : Uint8Array.of(0, 0, 0));
}

function keepArrayResults(records: Entry[]): Entry[] {
  const kept: Entry[] = [];
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (record.type !== FORMULA || record.data[22] !== ARRAY_MEMBER) {
      kept.push(record);
      continue;
    }
    if (records[index + 1]?.type === ARRAY) index++;
    const text = records[index + 1]?.type === STRING ? records[++index] : undefined;
    if (records[index + 1]?.type === CONTINUE) return records;
    kept.push(savedResult(record, text));
  }
  return kept;
}

const sheetName = ({ data }: Entry) => new TextDecoder(data[7] & 1 ? 'utf-16le' : 'latin1').decode(data.subarray(8, 8 + data[6] * (data[7] & 1 ? 2 : 1)));

function stringRecords(text: string): Entry[] {
  return Array.from({ length: Math.ceil(text.length / RECORD_CHARS) }, (_, index) => {
    const part = text.slice(index * RECORD_CHARS, (index + 1) * RECORD_CHARS);
    const head = index ? 1 : 3;
    const data = new Uint8Array(head + part.length * 2);
    const view = viewOf(data);
    if (!index) view.setUint16(0, text.length, true);
    data[head - 1] = 1;
    for (let at = 0; at < part.length; at++) view.setUint16(head + at * 2, part.charCodeAt(at), true);
    return { type: index ? CONTINUE : STRING, data, at: -1 };
  });
}

function writtenResult(cell: CellObject | undefined): { head: number[]; text?: string } | null {
  if (cell?.t === 's' && typeof cell.v === 'string') return cell.v ? { head: [0, 0, 0], text: cell.v } : { head: [3, 0, 0] };
  if (cell?.t === 'b') return { head: [1, 0, Number(cell.v)] };
  return cell?.t === 'e' && typeof cell.v === 'number' ? { head: [2, 0, cell.v] } : null;
}

export function keepSavedResults(stream: Uint8Array, saved: (sheet: string, row: number, column: number) => CellObject | undefined): Uint8Array {
  const records = readBiffRecords(stream);
  const names = new Map(records.filter(({ type }) => type === BOUND_SHEET).map((record) => [viewOf(record.data).getUint32(0, true), sheetName(record)]));
  const result: Entry[] = [];
  let sheet = '';
  let changed = false;
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (record.type === BOF) sheet = names.get(record.at) ?? sheet;
    const view = viewOf(record.data);
    const own = record.type === FORMULA ? saved(sheet, view.getUint16(0, true), view.getUint16(2, true)) : undefined;
    if (own?.t === 'b' && !own.f && !own.F) {
      result.push({ type: BOOL_ERROR, data: Uint8Array.from([...record.data.subarray(0, 6), Number(own.v), 0]), at: record.at });
      changed = true;
      continue;
    }
    const unsaved = record.type === FORMULA && (view.getUint16(12, true) !== 0xffff || record.data[6] === 3);
    const wanted = unsaved ? writtenResult(own) : null;
    if (!wanted) {
      result.push(record);
      continue;
    }
    const data = Uint8Array.from(record.data);
    data.set([...wanted.head, 0, 0, 0, 0xff, 0xff], 6);
    result.push({ ...record, data });
    while ([ARRAY, SHARED, TABLE].includes(records[index + 1]?.type)) result.push(records[++index]);
    if (wanted.text) result.push(...stringRecords(wanted.text));
    changed = true;
  }
  return changed ? joinBiffRecords(result) : stream;
}

export function dropUnwrittenRules(stream: Uint8Array): Uint8Array {
  const records = readBiffRecords(stream);
  if (!records.some(({ type }) => type === UNWRITTEN_RULE)) return stream;
  const kept: Entry[] = [];
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (record.type === UNWRITTEN_RULE) continue;
    if (record.type !== RULE_GROUP) {
      kept.push(record);
      continue;
    }
    const rules: Entry[] = [];
    while ([RULE, UNWRITTEN_RULE].includes(records[index + 1]?.type)) {
      const rule = records[++index];
      if (rule.type === RULE) rules.push(rule);
    }
    if (!rules.length) continue;
    const data = Uint8Array.from(record.data);
    viewOf(data).setUint16(0, rules.length, true);
    kept.push({ ...record, data }, ...rules);
  }
  return joinBiffRecords(kept);
}

const isBoolean = ({ type, data }: Entry) => type === BOOL_ERROR ? data[7] === 0 : type === FORMULA && data[12] === 0xff && data[13] === 0xff && data[6] === 1;

function withBooleanFormat(records: Entry[]): Entry[] {
  const used = new Set(records.filter(isBoolean).map(({ data }) => viewOf(data).getUint16(4, true)));
  const styles = records.filter(({ type }) => type === EXTENDED_FORMAT);
  const formats = new Map(records.filter(({ type }) => type === FORMAT).map(({ data }) => [viewOf(data).getUint16(0, true), new TextDecoder(data[4] & 1 ? 'utf-16le' : 'latin1').decode(data.subarray(5))]));
  if (!used.size || !styles.length || styles.length + used.size > MAX_STYLES) return records;
  const format = Math.max(FIRST_CUSTOM_FORMAT, ...formats.keys()) + 1;
  const replaced = new Map<number, number>();
  const added: Entry[] = [];
  for (const index of used) {
    const style = styles[index];
    const shown = style && viewOf(style.data).getUint16(2, true);
    if (shown === undefined || !/^general$/i.test(formats.get(shown) ?? (shown ? '' : 'General'))) continue;
    const data = Uint8Array.from(style.data);
    viewOf(data).setUint16(2, format, true);
    data[9] |= NUMBER_FORMAT_USED;
    if (!(data[9] & ALIGNMENT_USED)) data[6] = CENTERED;
    else if (!(data[6] & 7)) data[6] |= 2;
    data[9] |= ALIGNMENT_USED;
    replaced.set(index, styles.length + added.length);
    added.push({ type: EXTENDED_FORMAT, data, at: -1 });
  }
  if (!added.length) return records;
  const first = records.indexOf(styles[0]);
  const last = records.indexOf(styles[styles.length - 1]);
  const cells = records.slice(last + 1).map((record) => {
    const style = isBoolean(record) ? replaced.get(viewOf(record.data).getUint16(4, true)) : undefined;
    if (style === undefined) return record;
    const data = Uint8Array.from(record.data);
    viewOf(data).setUint16(4, style, true);
    if (record.type === FORMULA) return { ...record, data };
    const number = new Uint8Array(14);
    number.set(data.subarray(0, 6));
    viewOf(number).setFloat64(6, data[6], true);
    return { type: NUMBER, data: number, at: record.at };
  });
  return [...records.slice(0, first), formatRecord(format, SHOWN_BOOLEAN), ...records.slice(first, last + 1), ...added, ...cells];
}

export function localizeWorkbookStream(stream: Uint8Array, display: boolean): Uint8Array {
  const source = readBiffRecords(stream);
  if (source[0]?.type !== BOF || viewOf(source[0].data).getUint16(0, true) !== BIFF8 || source.some(({ type }) => type === FILE_PASS)) return stream;
  const records = display ? keepArrayResults(source) : source;
  const written = new Set(records.filter(({ type }) => type === FORMAT).map(({ data }) => viewOf(data).getUint16(0, true)));
  const added = Object.entries(BUILT_IN).filter(([id]) => !written.has(Number(id))).map(([id, pattern]) => formatRecord(Number(id), pattern));
  const styles = records.findIndex(({ type }) => type === EXTENDED_FORMAT);
  if (styles < 0) return stream;
  const result = [...records.slice(0, styles), ...added, ...records.slice(styles)];
  return joinBiffRecords(display ? withBooleanFormat(result) : result);
}

async function workbookStream(bytes: Uint8Array) {
  const { read, find } = await import('cfb');
  const file = read(bytes, { type: 'array' });
  const workbook = find(file, 'Workbook');
  return { file, workbook, source: workbook ? Uint8Array.from(workbook.content as ArrayLike<number>) : null };
}

async function rewriteWorkbook(bytes: Uint8Array, change: (stream: Uint8Array) => Uint8Array | Promise<Uint8Array>): Promise<Uint8Array> {
  const { file, workbook, source } = await workbookStream(bytes);
  if (!workbook || !source) return bytes;
  const stream = await change(source);
  if (stream === source) return bytes;
  workbook.content = stream as never;
  workbook.size = stream.length;
  const { write } = await import('cfb');
  return Uint8Array.from(write(file, { type: 'array', fileType: 'cfb' }) as ArrayLike<number>);
}

export const localizeXls = (bytes: Uint8Array, display: boolean) => rewriteWorkbook(bytes, (stream) => localizeWorkbookStream(stream, display));

async function withSavedResults(stream: Uint8Array, { bytes, extension }: WorkbookSource) {
  if (!SAVED_RESULTS.test(extension) || !readBiffRecords(stream).some(({ type }) => type === FORMULA)) return stream;
  try {
    const [xlsx, { readWithSheetJs }] = await Promise.all([import('xlsx'), import('./sheetJsReader')]);
    const book = await readWithSheetJs(xlsx, Uint8Array.from(bytes).buffer, extension === 'xlt' ? 'xls' : extension, { cellText: false });
    return keepSavedResults(stream, (sheet, row, column) => book.Sheets[sheet]?.[xlsx.utils.encode_cell({ r: row, c: column })]);
  } catch (error) {
    console.warn('Saved formula results could not be written to the XLS file:', error);
    return stream;
  }
}

export async function repairEngineXls(bytes: Uint8Array, rules?: BookRules, losses?: RuleLosses, original?: WorkbookSource) {
  const { writeXlsRules } = await import('./xlsRules');
  const { ruleLosses } = await import('./ruleLosses');
  const ruled = (stream: Uint8Array, wanted: BookRules) => {
    try {
      return writeXlsRules(stream, wanted, losses ?? ruleLosses());
    } catch (error) {
      console.warn('Conditional formats and filters could not be written to the XLS file:', error);
      for (const name of wanted.keys()) losses?.rules.add(name);
      return stream;
    }
  };
  return Uint8Array.from(await rewriteWorkbook(bytes, async (stream) => {
    const calculated = original ? await withSavedResults(stream, original) : stream;
    return dropUnwrittenRules(rules ? ruled(calculated, rules) : calculated);
  }));
}

export async function readXlsBookRules(bytes: Uint8Array, losses?: RuleLosses): Promise<BookRules> {
  const { source } = await workbookStream(bytes);
  return source ? (await import('./xlsRules')).readXlsRules(source, losses) : new Map();
}
