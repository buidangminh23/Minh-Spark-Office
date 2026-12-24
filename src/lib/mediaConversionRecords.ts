import { cellFrom, visualRows, type Part, type PositionedCell } from './mediaConversionCells';

export type Placed = { part: Part; row: number; column: number; left: number; right: number };
type Line = { cell: PositionedCell; free: number; bold: boolean; first?: Line };
type BandRow = { y: number; last: number; height: number; lineCount: number; placed: Placed[]; lines: Map<number, Line> };

const NUMBER_PIECE = /^[\d.,]+$/;
const COMPLETE_NUMBER = /^[-+(]?(?:\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?)\)?\s*%?$/;
const RECORD_KEY = /^(?:\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?|[IVXLC]+|\p{Lu}|\p{L}{0,4}[-.]?\d+(?:\.\d+)*)[.)]?$/u;
const FULL_LINE_SLACK = 1.05;
const OVERLAPPING_ROWS = 0.75;
const TIGHT_PITCH = 0.85;
const LOOSE_PITCH = 1.35;
const SAME_PITCH = 1.05;
const SPACED_PITCH = 1.1;
const SENTENCE_WORDS = 3;
const LINKING = /(?:^|\s)(?:của|tại|với|cho|bởi|và|hoặc|thuộc|theo|từ|đến|do|để|bằng|trong|số|công ty|sở|ban|điện lực|khu công nghiệp|trường|phố|đường|tỉnh|thành phố|huyện|quận|phường|xã|ông|bà|of|for|and|or|by|the|with|to|in|at|from)$/iu;
const NEARLY_FULL = 0.75;
const TITLE = /^(?:Phần|Hạng mục|Nhóm|Mục|Chương|Khoản|Giai đoạn|Đợt|Cộng|Tổng (?:cộng|số|tiền|giá|chi|thu|hợp)|Thuế|Ghi chú|Section|Part|Group|Subtotal|Total|Note)(?!\p{L})/iu;

const isValue = (text: string) => COMPLETE_NUMBER.test(text) || RECORD_KEY.test(text);

export function groupBy<T>(items: T[], keyOf: (item: T) => number): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const item of items) groups.set(keyOf(item), [...groups.get(keyOf(item)) ?? [], item]);
  return groups;
}

const innerSpace = (placed: Placed[]) => Math.min(...placed.map(({ part, left }) => part.x - left).filter((space) => space >= 0), 8);

function splitNumber(before: string, after: string, free: number, width: number): boolean {
  return NUMBER_PIECE.test(before) && NUMBER_PIECE.test(after) && !(COMPLETE_NUMBER.test(before) && COMPLETE_NUMBER.test(after)) && free < width * 0.9 / before.length;
}

export function wrappedCell(placed: Placed[]): PositionedCell {
  const lines = visualRows(placed.map(({ part }) => part)).map((row) => cellFrom(row.parts));
  const cell = lines[0];
  let last = cell;
  const width = placed[0].right - placed[0].left - innerSpace(placed) * 2;
  for (const line of lines.slice(1)) {
    const space = splitNumber(last.text, line.text, width - last.right + last.x, last.right - last.x) ? '' : ' ';
    const [first, ...rest] = line.runs;
    cell.text += `${space}${line.text}`;
    cell.runs.push({ ...first, text: `${space}${first.text}` }, ...rest);
    cell.right = Math.max(cell.right, line.right);
    last = line;
  }
  return cell;
}

function rowsOfBand(band: Placed[]): BandRow[] {
  const find = new Map(band.map((entry) => [entry.part, entry]));
  const inner = new Map([...groupBy(band, ({ column }) => column)].map(([column, placed]) => [column, innerSpace(placed)]));
  const rows: BandRow[] = [];
  let previous = new Set<number>();
  for (const { y, height, parts } of visualRows(band.map(({ part }) => part))) {
    const placed = parts.map((part) => find.get(part)!);
    const lines = new Map([...groupBy(placed, ({ column }) => column)].map(([column, entries]) => {
      const cell = cellFrom(entries.map(({ part }) => part));
      return [column, { cell, free: entries[0].right - entries[0].left - inner.get(column)! * 2 - cell.right + cell.x, bold: entries.every(({ part }) => part.bold) }];
    }));
    const before = rows.at(-1);
    if (before && y - before.last < Math.min(before.height, height) * OVERLAPPING_ROWS && [...lines.keys()].every((column) => !previous.has(column))) {
      before.placed.push(...placed);
      before.last = y;
      before.lineCount += 1;
      for (const [column, line] of lines) before.lines.set(column, before.lines.has(column) ? { ...line, first: before.lines.get(column)!.first ?? before.lines.get(column)! } : line);
    } else rows.push({ y, last: y, height, lineCount: 1, placed, lines });
    previous = new Set(lines.keys());
  }
  return rows;
}

function letterWeight(text: string): number {
  return Math.max(1, [...text].reduce((sum, letter) => sum + (/[\p{Lu}mw]/u.test(letter) ? 1.35 : /[iIjlt.,;:' ]/.test(letter) ? 0.6 : 1), 0));
}

type Relation = 'wrapped' | 'broken' | 'values' | 'unsure';

function relation(before: Line, after: Line): Relation {
  const [previous, next] = [before.cell.text.trim(), after.cell.text.trim()];
  if (splitNumber(previous, next, before.free, before.cell.right - before.cell.x)) return 'wrapped';
  if (isValue(previous) && isValue(next)) return 'values';
  if (before.bold !== after.bold) return 'broken';
  const unit = Math.max(...[before, after].map(({ cell }) => (cell.right - cell.x) / letterWeight(cell.text.trim())));
  if (before.free >= letterWeight(`${next.split(/\s+/u)[0]} `) * unit * FULL_LINE_SLACK) return 'broken';
  return /\s/u.test(previous) || /\s/u.test(next) ? 'wrapped' : 'unsure';
}

const relations = (record: Map<number, Line>, row: BandRow) => [...row.lines].flatMap(([column, line]) => record.has(column) ? [relation(record.get(column)!, line.first ?? line)] : []);
const count = (found: Relation[], kind: Relation) => found.filter((entry) => entry === kind).length;
function midSentence(before: Line | undefined, after: Line): boolean {
  const previous = before?.cell.text.trim() ?? '';
  return previous.split(/\s+/u).length >= SENTENCE_WORDS && !/[.;:!?]$/u.test(previous) && /^\p{Ll}/u.test((after.first ?? after).cell.text.trim());
}

const inCapitals = ({ cell }: Line) => /\p{Lu}{2}/u.test(cell.text) && !/\p{Ll}/u.test(cell.text);
const titled = ({ lines }: BandRow) => lines.size === 1 && [...lines.values()].every((line) => line.bold || TITLE.test(line.cell.text.trim()) || inCapitals(line));

function holdsSeveralRecords(rows: BandRow[]): boolean {
  const key = Math.min(...rows.flatMap((row) => [...row.lines.keys()]));
  const latest = new Map<number, Line>();
  let repeated = false;
  for (const [index, row] of rows.entries()) {
    const found = relations(latest, row);
    const [wrapped, broken, values] = [count(found, 'wrapped'), count(found, 'broken'), count(found, 'values')];
    if (index && ![...row.lines].every(([column, line]) => midSentence(latest.get(column), line)) && (values > 1 || (!wrapped && (values || broken > 1 || (broken && row.lines.has(key) && row.lines.size > 1))))) return true;
    repeated ||= values > 0;
    for (const [column, line] of row.lines) latest.set(column, line);
  }
  return repeated && rows.slice(1, -1).some((row) => row.lines.size === 1 && [...row.lines.values()].every(inCapitals));
}

type Pitch = { records: number; lines: number; spaced: boolean };

function bandPitch(rows: BandRow[]): Pitch {
  const columns = [...new Set(rows.flatMap((row) => [...row.lines.keys()]))].sort((a, b) => a - b);
  const key = columns.find((column) => rows.filter((row) => row.lines.has(column)).length > 1);
  const steps = rows.slice(1).map((row, index) => ({ row, distance: row.y - rows[index].last }));
  const keyed = steps.filter(({ row }) => key !== undefined && row.lines.has(key)).map(({ distance }) => distance);
  const lines = Math.min(...steps.map(({ distance }) => distance));
  return { records: keyed.length > 1 ? Math.min(...keyed) : 0, lines, spaced: steps.some(({ distance }) => distance > lines * SPACED_PITCH) };
}

function carriesOn(before: Line, after: Line, properNoun = false): boolean {
  const [previous, next] = [before.cell.text.trim(), (after.first ?? after).cell.text.trim()];
  const lowercase = /\p{Ll}/u;
  if (/^\p{Lu}\p{Ll}+(?:[\s,.;:]|$)/u.test(next) && (!properNoun || TITLE.test(next) || /[.;:!?]$/u.test(previous))) return false;
  return lowercase.test(previous) ? lowercase.test(next) || !/\p{Lu}{2}\S*\s+\p{Lu}{2}/u.test(next) : !lowercase.test(next);
}

function linesAfter(known: Map<number, Line>, rows: BandRow[]): number {
  let latest = known;
  for (const [index, row] of rows.entries()) {
    const kinds = relations(latest, row);
    if (kinds.length < row.lines.size || count(kinds, 'wrapped') < kinds.length) return index;
    latest = new Map([...latest, ...row.lines]);
  }
  return rows.length;
}

type Wrapping = 'below' | 'above' | null;

function loneWrapping(rows: BandRow[]): Wrapping {
  const valued = (row: BandRow) => [...row.lines.values()].some((line) => isValue(line.cell.text.trim()));
  const data = rows.filter((row, index) => !titled(row) && (index > 0 || row.lines.size === 1 || valued(row)));
  const lone = data.filter((row) => row.lines.size === 1);
  const [column] = lone[0]?.lines.keys() ?? [];
  if (column === undefined || lone.some((row) => !row.lines.has(column))) return null;
  if (data.some((row) => !lone.includes(row) && ![...row.lines].some(([other, line]) => other !== column && isValue(line.cell.text.trim())))) return null;
  const joins = (before: BandRow | undefined, after: BandRow | undefined) => {
    const [previous, next] = [before?.lines.get(column), after?.lines.get(column)];
    return !!previous && !!next && relation(previous, next.first ?? next) === 'wrapped' && carriesOn(previous, next, true);
  };
  const textOf = (row: BandRow | undefined) => row?.lines.get(column)?.cell.text.trim() ?? '';
  const wraps = lone.some((row) => /^\p{Ll}/u.test(textOf(row)) || LINKING.test(textOf(rows[rows.indexOf(row) - 1])));
  const opensNext = (row: BandRow) => {
    const next = rows[rows.indexOf(row) + 1];
    return next?.lines.size > 1 && joins(row, next) && !/^\p{Lu}/u.test((next.lines.get(column)!.first ?? next.lines.get(column)!).cell.text.trim());
  };
  if (lone.every((row) => joins(rows[rows.indexOf(row) - 1], row) && !opensNext(row))) return wraps ? 'below' : null;
  const opening = lone.filter((row) => !joins(rows[rows.indexOf(row) - 1], row));
  const flowsOn = (row: BandRow) => joins(row, rows[rows.indexOf(row) + 1]);
  const reaches = (row: BandRow): boolean => flowsOn(row) && (rows[rows.indexOf(row) + 1].lines.size > 1 || reaches(rows[rows.indexOf(row) + 1]));
  const heads = lone.filter((row) => !lone.includes(rows[rows.indexOf(row) - 1]));
  if (heads.length > opening.length && opening.every((row) => heads.includes(row) && reaches(row)) && !heads.some((row) => !opening.includes(row) && reaches(row))) return wraps ? 'below' : null;
  if (!lone.every(flowsOn)) return null;
  const full = (row: BandRow) => {
    const { cell, free } = row.lines.get(column)!;
    return cell.right - cell.x >= (cell.right - cell.x + free) * NEARLY_FULL;
  };
  const evident = opening.some((row) => {
    const next = rows[rows.indexOf(row) + 1];
    return LINKING.test(textOf(row)) || midSentence(row.lines.get(column), next.lines.get(column)!);
  });
  return evident || (opening.length > 1 && lone.every(full)) ? 'above' : null;
}

function continuesRecord(record: BandRow[], rows: BandRow[], index: number, pitch: Pitch, wrapping: Wrapping): boolean {
  const row = rows[index];
  const known = new Map(record.flatMap((entry) => [...entry.lines]));
  const found = relations(known, row);
  const added = [...row.lines.keys()].filter((column) => !known.has(column));
  const distance = row.y - record[record.length - 1].last;
  if (count(found, 'values')) return false;
  const key = Math.min(...rows.flatMap((entry) => [...entry.lines.keys()]));
  if (!added.length) {
    const main = record.findIndex((entry) => entry.lines.size === known.size);
    if (record.length > 1 && main > 0 && record.length - 1 - main >= main) return false;
    if (record[0].lineCount > 1 && record.length === 1) return false;
    if (distance <= pitch.records * TIGHT_PITCH && !row.lines.has(key)) return true;
  }
  const lowercase = [...row.lines.values()].every((line) => /^\p{Ll}/u.test(line.cell.text));
  const wrapped = count(found, 'wrapped') + (lowercase && row.lines.size === 1 && !row.lines.has(key) ? count(found, 'unsure') : 0);
  if (count(found, 'broken') || !wrapped || distance > pitch.lines * LOOSE_PITCH) return false;
  const shared = [...row.lines].filter(([column]) => known.has(column));
  const properNoun = pitch.spaced ? distance <= pitch.lines * SAME_PITCH : wrapping === 'above' ? record.every((entry) => entry.lines.size === 1) : wrapping === 'below' && !added.length && row.lines.size === 1;
  const continued = count(found, 'wrapped') > 1 || shared.every(([column, line]) => carriesOn(known.get(column)!, line, properNoun));
  if (!added.length) return continued;
  if (record.some((entry) => entry.lines.size > shared.length)) return false;
  if (continued) return true;
  const after = linesAfter(new Map([...known, ...row.lines]), rows.slice(index + 1));
  return after > 0 && Math.abs(after - record.length) <= 1;
}

export function bandRecords(band: Placed[], ruledRows: boolean): Placed[][] {
  const rows = rowsOfBand(band);
  if (rows.length < 2 || (ruledRows && !holdsSeveralRecords(rows))) return [band];
  const pitch = bandPitch(rows);
  const wrapping = loneWrapping(rows);
  const records: BandRow[][] = [[rows[0]]];
  for (let index = 1; index < rows.length; index += 1) {
    if (continuesRecord(records[records.length - 1], rows, index, pitch, wrapping)) records[records.length - 1].push(rows[index]);
    else records.push([rows[index]]);
  }
  return records.map((record) => record.flatMap(({ placed }) => placed));
}
