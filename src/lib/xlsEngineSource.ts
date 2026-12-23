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
const RULE_GROUP = 0x1b0;
const RULE = 0x1b1;
const UNWRITTEN_RULE = 0xffff;
const BIFF8 = 0x600;
const ARRAY_MEMBER = 0x01;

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

export function localizeWorkbookStream(stream: Uint8Array, display: boolean): Uint8Array {
  const source = readBiffRecords(stream);
  if (source[0]?.type !== BOF || viewOf(source[0].data).getUint16(0, true) !== BIFF8 || source.some(({ type }) => type === FILE_PASS)) return stream;
  const records = display ? keepArrayResults(source) : source;
  const written = new Set(records.filter(({ type }) => type === FORMAT).map(({ data }) => viewOf(data).getUint16(0, true)));
  const added = Object.entries(BUILT_IN).filter(([id]) => !written.has(Number(id))).map(([id, pattern]) => formatRecord(Number(id), pattern));
  const styles = records.findIndex(({ type }) => type === EXTENDED_FORMAT);
  if (styles < 0) return stream;
  const result = [...records.slice(0, styles), ...added, ...records.slice(styles)];
  return joinBiffRecords(result);
}

async function workbookStream(bytes: Uint8Array) {
  const { read, find } = await import('cfb');
  const file = read(bytes, { type: 'array' });
  const workbook = find(file, 'Workbook');
  return { file, workbook, source: workbook ? Uint8Array.from(workbook.content as ArrayLike<number>) : null };
}

async function rewriteWorkbook(bytes: Uint8Array, change: (stream: Uint8Array) => Uint8Array): Promise<Uint8Array> {
  const { file, workbook, source } = await workbookStream(bytes);
  if (!workbook || !source) return bytes;
  const stream = change(source);
  if (stream === source) return bytes;
  workbook.content = stream as never;
  workbook.size = stream.length;
  const { write } = await import('cfb');
  return Uint8Array.from(write(file, { type: 'array', fileType: 'cfb' }) as ArrayLike<number>);
}

export const localizeXls = (bytes: Uint8Array, display: boolean) => rewriteWorkbook(bytes, (stream) => localizeWorkbookStream(stream, display));

export async function repairEngineXls(bytes: Uint8Array, rules?: BookRules, losses?: RuleLosses) {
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
  return Uint8Array.from(await rewriteWorkbook(bytes, (stream) => dropUnwrittenRules(rules ? ruled(stream, rules) : stream)));
}

export async function readXlsBookRules(bytes: Uint8Array, losses?: RuleLosses): Promise<BookRules> {
  const { source } = await workbookStream(bytes);
  return source ? (await import('./xlsRules')).readXlsRules(source, losses) : new Map();
}
