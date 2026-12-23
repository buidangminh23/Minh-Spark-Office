import { BUILT_IN } from './xlsxSystemFormats';

const BOF = 0x809;
const FILE_PASS = 0x2f;
const BOUND_SHEET = 0x85;
const FORMAT = 0x41e;
const EXTENDED_FORMAT = 0xe0;
const FORMULA = 0x6;
const ARRAY = 0x221;
const STRING = 0x207;
const LABEL = 0x204;
const NUMBER = 0x203;
const BOOL_ERROR = 0x205;
const CONTINUE = 0x3c;
const BIFF8 = 0x600;
const ARRAY_MEMBER = 0x01;

type Entry = { type: number; data: Uint8Array; at: number };

const viewOf = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

function readRecords(stream: Uint8Array): Entry[] {
  const view = viewOf(stream);
  const records: Entry[] = [];
  for (let at = 0; at + 4 <= stream.length;) {
    const size = view.getUint16(at + 2, true);
    if (at + 4 + size > stream.length) break;
    records.push({ type: view.getUint16(at, true), data: stream.subarray(at + 4, at + 4 + size), at });
    at += 4 + size;
  }
  return records;
}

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

export function localizeWorkbookStream(stream: Uint8Array, display: boolean): Uint8Array {
  const source = readRecords(stream);
  if (source[0]?.type !== BOF || viewOf(source[0].data).getUint16(0, true) !== BIFF8 || source.some(({ type }) => type === FILE_PASS)) return stream;
  const records = display ? keepArrayResults(source) : source;
  const written = new Set(records.filter(({ type }) => type === FORMAT).map(({ data }) => viewOf(data).getUint16(0, true)));
  const added = Object.entries(BUILT_IN).filter(([id]) => !written.has(Number(id))).map(([id, pattern]) => formatRecord(Number(id), pattern));
  const styles = records.findIndex(({ type }) => type === EXTENDED_FORMAT);
  if (styles < 0) return stream;
  const result = [...records.slice(0, styles), ...added, ...records.slice(styles)];
  const moved = new Map<number, number>();
  let size = 0;
  for (const { at, data } of result) {
    if (at >= 0) moved.set(at, size);
    size += 4 + data.length;
  }
  const output = new Uint8Array(size);
  const view = viewOf(output);
  let at = 0;
  for (const { type, data } of result) {
    view.setUint16(at, type, true);
    view.setUint16(at + 2, data.length, true);
    output.set(data, at + 4);
    if (type === BOUND_SHEET) view.setUint32(at + 4, moved.get(viewOf(data).getUint32(0, true)) ?? viewOf(data).getUint32(0, true), true);
    at += 4 + data.length;
  }
  return output;
}

export async function localizeXls(bytes: Uint8Array, display: boolean): Promise<Uint8Array> {
  const { read, find, write } = await import('cfb');
  const file = read(bytes, { type: 'array' });
  const workbook = find(file, 'Workbook');
  if (!workbook) return bytes;
  const stream = localizeWorkbookStream(Uint8Array.from(workbook.content as ArrayLike<number>), display);
  workbook.content = stream as never;
  workbook.size = stream.length;
  return Uint8Array.from(write(file, { type: 'array', fileType: 'cfb' }) as ArrayLike<number>);
}
