import type { CellObject, WorkBook } from 'xlsx';
import { inferDelimitedCell } from './delimitedTable';

type Engine = typeof import('xlsx');
type Read = { cell: CellObject | null } | { value: string };

const DAY = 86_400_000;
const EPOCH = Date.UTC(1899, 11, 30);
const PLAIN = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:E[-+]?\d+)?$/i;
const COMMA_NUMBER = /^[-+]?\d+,\d+(?:E[-+]?\d+)?$/i;
const GROUP_SHAPE = /^[-+]?[1-9]\d{0,2},\d{3}$/;
const DOT_PROOF = /^[-+]?(?:\d*\.\d+(?:E[-+]?\d+)?|\d{1,3}(?:,\d{3})+\.\d+)$/i;
const COMMA_PROOF = /^[-+]?\d{1,3}(?:\.\d{3})+,\d+$/;
const CLOCK = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/;

export function usesDecimalComma(values: readonly string[]) {
  if (values.some((value) => COMMA_PROOF.test(value) || COMMA_NUMBER.test(value) && !GROUP_SHAPE.test(value))) return true;
  return values.some((value) => GROUP_SHAPE.test(value)) && !values.some((value) => DOT_PROOF.test(value));
}

function exchangedNumber(text: string, comma: boolean): CellObject {
  if (comma && COMMA_NUMBER.test(text)) return { t: 'n', v: Number(text.replace(',', '.')) };
  if (PLAIN.test(text) && !(comma && /^[-+]?[1-9]\d{0,2}\.\d{3}$/.test(text))) return { t: 'n', v: Number(text) };
  const clock = CLOCK.exec(text);
  if (clock && Number(clock[1]) < 24) return { t: 'n', v: (Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3] ?? 0)) / 86_400, z: clock[3] ? 'h:mm:ss' : 'h:mm' };
  const cell = inferDelimitedCell(text, { decimal: comma ? ',' : '.', fixedDecimals: true });
  if (cell.kind === 'number') return { t: 'n', v: cell.value, ...(cell.format && { z: cell.format }) };
  if (cell.kind === 'date') return { t: 'n', v: (cell.value.getTime() - EPOCH) / DAY, z: cell.format };
  return { t: 's', v: text };
}

export function readDif(text: string, xlsx: Engine): WorkBook {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const rows: Read[][] = [];
  let index = lines.findIndex((line) => line.trim().toUpperCase() === 'DATA') + 3;
  while (index < lines.length) {
    const separator = lines[index].indexOf(',');
    const type = Number(lines[index].slice(0, separator));
    const value = lines[index].slice(separator + 1).trim();
    let body = lines[index + 1] ?? '';
    index += 2;
    if (type === 1) while ((body.match(/"/g)?.length ?? 0) % 2 && index < lines.length) body += '\n' + lines[index++];
    body = body.trim();
    if (type === -1) {
      if (body.toUpperCase() === 'EOD') break;
      if (body.toUpperCase() !== 'BOT') throw new Error('Tệp DIF thiếu bảng dữ liệu hoặc bản ghi kết thúc.');
      rows.push([]);
      continue;
    }
    const row = rows[rows.length - 1];
    if (!row || type !== 0 && type !== 1) throw new Error('Tệp DIF thiếu bảng dữ liệu hoặc bản ghi kết thúc.');
    if (type === 0) {
      const kind = body.toUpperCase();
      if (kind === 'TRUE' || kind === 'FALSE') row.push({ cell: { t: 'b', v: kind === 'TRUE' } });
      else if (kind === 'NA') row.push({ cell: { t: 'e', v: 42, w: '#N/A' } });
      else if (kind === 'ERROR') row.push({ cell: { t: 'e', v: 15, w: '#VALUE!' } });
      else row.push({ value });
      continue;
    }
    const string = /^"[\s\S]*"$/.test(body) ? body.slice(1, -1).replace(/""/g, '"') : body;
    row.push({ cell: string ? { t: 's', v: /^="[\s\S]*"$/.test(string) ? string.slice(2, -1) : string } : null });
  }
  const comma = usesDecimalComma(rows.flatMap((row) => row.flatMap((entry) => 'value' in entry ? [entry.value] : [])));
  const sheet = xlsx.utils.aoa_to_sheet(rows.map((row) => row.map((entry) => 'value' in entry ? entry.value ? exchangedNumber(entry.value, comma) : null : entry.cell)));
  return { SheetNames: ['Sheet1'], Sheets: { Sheet1: sheet } };
}

const invariantFormat = (pattern: string) => pattern.replace(/"[^"]*"|\\.|\[[^\]]*\]|[.,]/g, (part) =>
  part === '.' ? ',' : part === ',' ? '.' : part);
const localDateFormat = (pattern: string) => pattern.replace(/"[^"]*"|\\.|\[[^\]]*\]|,(?=0)/g, (part) => part === ',' ? '.' : part);
const isDatePattern = (pattern: string) => /[dmyhs]/i.test(pattern.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, ''));

function invariantFormula(formula: string) {
  let braces = 0;
  return formula.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'|[{}\\\u0000]|(?<=\d),(?=\d)/g, (part) => {
    if (part === '{') braces += 1;
    if (part === '}') braces -= 1;
    if (part === ',') return '.';
    if (part === '\\') return braces ? ',' : part;
    if (part === '\u0000') return braces ? part : ',';
    return part;
  });
}

const columnLetters = (index: number): string => (index > 25 ? columnLetters(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + index % 26);

function axisReference(part: string, base: number, column: boolean) {
  const [, relative, absolute] = /^[RC](?:\[(-?\d+)\]|(\d+))?$/.exec(part) ?? [];
  const index = absolute ? Number(absolute) - 1 : base + Number(relative ?? 0);
  if (index < 0) return '#REF!';
  return (absolute ? '$' : '') + (column ? columnLetters(index) : index + 1);
}

function convertedReferences(formula: string, row: number, column: number) {
  const axis = '(?:\\[-?\\d+\\]|\\d+)?';
  const whole = (name: string) => `${name}${axis}(?::${name}${axis})?`;
  const pattern = new RegExp(`"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\\w.\\]$])(?:${whole('C')}|${whole('R')})(?![\\w.([$!])`, 'g');
  return formula.replace(/^@/, '').replace(/\[\+/g, '[').replace(pattern, (part) => {
    if (!/^[RC]/.test(part)) return part;
    const isColumn = part[0] === 'C';
    const [first, last = first] = part.split(':');
    const convert = (value: string) => axisReference(value, isColumn ? column : row, isColumn);
    return `${convert(first)}:${convert(last)}`;
  });
}

export function normalizeSylk(text: string) {
  const lines = text.split(/\r\n|\r|\n/);
  const records = lines.map((line) => line.replaceAll(';;', '\u0000').split(';'));
  const numbers = records.flatMap((fields) => fields[0] === 'C' ? fields.flatMap((field) => /^K[-+\d]/.test(field) ? [field.slice(1).trim()] : []) : []);
  const comma = numbers.some((value) => COMMA_NUMBER.test(value)) || lines.some((line) => /^P;P#\.##0(?:,0+)?$/.test(line.trim()));
  let row = 0;
  let column = 0;
  return records.map((fields) => {
    const [kind] = fields;
    if (comma && kind === 'P' && fields[1]?.startsWith('P')) {
      const pattern = fields[1].slice(1);
      fields[1] = 'P' + (isDatePattern(pattern) ? localDateFormat(pattern) : invariantFormat(pattern));
    }
    if (kind === 'C' || kind === 'F') {
      const position = (axis: string) => fields.find((field, index) => index > 0 && new RegExp(`^${axis}\\d+$`).test(field));
      const x = position('X');
      const y = position('Y');
      if (y) row = Number(y.slice(1)) - 1;
      if (x) column = Number(x.slice(1)) - 1;
      else if (y && kind === 'C') column = 0;
      if (y && !x) fields.splice(1, 0, `X${column + 1}`);
    }
    if (kind === 'C' || kind === 'NN') fields.forEach((field, index) => {
      if (!index) return;
      if (comma && /^K[-+\d]/.test(field)) fields[index] = field.replace(',', '.');
      else if (field.startsWith('E')) fields[index] = 'E' + convertedReferences(comma ? invariantFormula(field.slice(1)) : field.slice(1), row, column);
    });
    return fields.join(';').replaceAll('\u0000', ';;');
  }).join('\n');
}

export function exchangedDate(cell: CellObject, xlsx: Engine, date1904: boolean): string | undefined {
  if (cell.t !== 'n' || typeof cell.v !== 'number' || !cell.z || !xlsx.SSF.is_date(String(cell.z)) || /\[[hms]+\]/i.test(String(cell.z))) return undefined;
  const pattern = cell.v < 1 && !date1904 ? 'hh:mm:ss' : Number.isInteger(cell.v) ? 'yyyy-mm-dd' : 'yyyy-mm-dd hh:mm:ss';
  return xlsx.SSF.format(pattern, cell.v, { date1904 });
}
