import { columnName, formatArea, MAX_SHEET_COLUMN, MAX_SHEET_ROW, parseArea, tokenizeFormula, type FormulaToken, type ReferenceArea } from './xlsxFormula';
import { argumentClass, functionsById, functionsByName, LAST_BIFF12_FUNCTION, LAST_BIFF8_FUNCTION, type SheetFunction } from './xlsFunctions';

export type PtgLayout = 'biff8' | 'biff12';
export type PtgPlace = { layout: PtgLayout; row: number; column: number; names: readonly string[]; local?: ReadonlySet<number>; fixed?: boolean; sheets?: (index: number) => string | undefined };
type OperandClass = 'R' | 'V' | 'A';
type Node =
  | { kind: 'number'; value: number }
  | { kind: 'string' | 'error' | 'name'; text: string }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'missing' }
  | { kind: 'reference'; area: ReferenceArea }
  | { kind: 'unary'; code: number; item: Node }
  | { kind: 'binary'; code: number; left: Node; right: Node }
  | { kind: 'group'; item: Node }
  | { kind: 'call'; entry: SheetFunction; items: Node[] };

const TOKEN = { plus: 0x12, minus: 0x13, percent: 0x14, group: 0x15, missing: 0x16, string: 0x17, attribute: 0x19, error: 0x1c, boolean: 0x1d, integer: 0x1e, number: 0x1f };
const OPERATORS: Record<string, number> = { '+': 3, '-': 4, '*': 5, '/': 6, '^': 7, '&': 8, '<': 9, '<=': 10, '=': 11, '>=': 12, '>': 13, '<>': 14 };
const LEVELS = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/'], ['^']];
const LEVEL_OF: Record<number, number> = Object.fromEntries(LEVELS.flatMap((level, index) => level.map((text) => [OPERATORS[text], index])));
const TEXT_OF: Record<number, string> = Object.fromEntries(Object.entries(OPERATORS).map(([text, code]) => [code, text]));
const UNARY_LEVEL = LEVELS.length;
const ERRORS: Record<string, number> = { '#NULL!': 0, '#DIV/0!': 7, '#VALUE!': 15, '#REF!': 23, '#NAME?': 29, '#NUM!': 36, '#N/A': 42 };
const CLASS_BITS: Record<OperandClass, number> = { R: 0x20, V: 0x40, A: 0x60 };
const LIMITS = { biff8: { rows: 0x10000, columns: 0x100, text: 255, arguments: 30, last: LAST_BIFF8_FUNCTION, size: 1800 }, biff12: { rows: 0x100000, columns: 0x4000, text: 255, arguments: 255, last: LAST_BIFF12_FUNCTION, size: 16_384 } };
const COLUMN_RELATIVE = 0x4000;
const ROW_RELATIVE = 0x8000;
const DEPTH = 64;

class Unsupported extends Error {}
const refuse = (): never => { throw new Unsupported(); };

class Parser {
  private at = 0;
  private depth = 0;
  private readonly tokens: FormulaToken[];
  private readonly layout: PtgLayout;
  constructor(formula: string, layout: PtgLayout) {
    this.layout = layout;
    this.tokens = tokenizeFormula(formula).filter((token) => token.kind !== 'space');
  }
  parse() {
    const node = this.level(0);
    return this.at === this.tokens.length ? node : refuse();
  }
  private next(text: string) {
    const token = this.tokens[this.at];
    if (token?.kind !== 'op' || token.text !== text) return false;
    this.at += 1;
    return true;
  }
  private level(index: number): Node {
    if (index === LEVELS.length) return this.unary();
    let left = this.level(index + 1);
    for (;;) {
      const token = this.tokens[this.at];
      if (token?.kind !== 'op' || !LEVELS[index].includes(token.text)) return left;
      this.at += 1;
      left = { kind: 'binary', code: OPERATORS[token.text], left, right: this.level(index + 1) };
    }
  }
  private unary(): Node {
    if ((this.depth += 1) > DEPTH) refuse();
    const code = this.next('-') ? TOKEN.minus : this.next('+') ? TOKEN.plus : 0;
    let node: Node = code ? { kind: 'unary', code, item: this.unary() } : this.operand();
    while (this.next('%')) node = { kind: 'unary', code: TOKEN.percent, item: node };
    this.depth -= 1;
    return node;
  }
  private operand(): Node {
    const token = this.tokens[this.at];
    if (!token) return refuse();
    this.at += 1;
    const upper = token.text.toUpperCase();
    switch (token.kind) {
      case 'text': {
        if (token.text.startsWith('"')) return { kind: 'string', text: token.text.slice(1, -1).replaceAll('""', '"') };
        if (token.text.startsWith('#')) return ERRORS[upper] === undefined ? refuse() : { kind: 'error', text: upper };
        return { kind: 'number', value: Number(token.text) };
      }
      case 'ref': {
        const area = token.prefix ? null : parseArea(token.text);
        return area ? { kind: 'reference', area } : refuse();
      }
      case 'name': return upper === 'TRUE' || upper === 'FALSE' ? { kind: 'boolean', value: upper === 'TRUE' } : { kind: 'name', text: token.text };
      case 'func': return this.call(upper);
      case 'op': {
        if (token.text !== '(') return refuse();
        const item = this.level(0);
        return this.next(')') ? { kind: 'group', item } : refuse();
      }
      default: return refuse();
    }
  }
  private call(name: string): Node {
    const entry = functionsByName.get(name);
    const limits = LIMITS[this.layout];
    if (!entry || entry.id > limits.last || !this.next('(')) return refuse();
    const items: Node[] = [];
    if (!this.next(')')) {
      do {
        const token = this.tokens[this.at];
        items.push(token?.kind === 'op' && (token.text === ',' || token.text === ')') ? { kind: 'missing' } : this.level(0));
      } while (this.next(','));
      if (!this.next(')')) refuse();
    }
    if (items.length < entry.min || items.length > Math.min(entry.max, limits.arguments)) refuse();
    return { kind: 'call', entry, items };
  }
}

const littleEndian = (value: number, size: number) => Array.from({ length: size }, (_, index) => Math.floor(value / 256 ** index) % 256);
const floating = (value: number) => [...new Uint8Array(Float64Array.of(value).buffer)];

function referenceBytes(area: ReferenceArea, place: PtgPlace, wanted: OperandClass) {
  const limits = LIMITS[place.layout];
  const corners = (area.single ? [area.start] : [area.start, area.end]).map((cell) => ({
    ...cell,
    ...(place.fixed && { rowFixed: true, columnFixed: true }),
    row: area.kind === 'columns' && cell.row === MAX_SHEET_ROW ? limits.rows - 1 : cell.row,
    column: area.kind === 'rows' && cell.column === MAX_SHEET_COLUMN ? limits.columns - 1 : cell.column,
  }));
  if (corners.some((cell) => cell.row >= limits.rows || cell.column >= limits.columns)) refuse();
  const shifted = corners.some((cell) => !cell.rowFixed || !cell.columnFixed);
  const wrap = (value: number, from: number, size: number) => ((value - from) % size + size) % size;
  const rows = corners.flatMap((cell) => littleEndian(cell.rowFixed ? cell.row : wrap(cell.row, place.row, limits.rows), place.layout === 'biff8' ? 2 : 4));
  const columns = corners.flatMap((cell) => littleEndian((cell.columnFixed ? cell.column : wrap(cell.column, place.column, limits.columns)) | (cell.columnFixed ? 0 : COLUMN_RELATIVE) | (cell.rowFixed ? 0 : ROW_RELATIVE), 2));
  return [(area.single ? 0x04 : 0x05) + (shifted ? 8 : 0) + CLASS_BITS[wanted], ...rows, ...columns];
}

const PASSING = ['IF', 'CHOOSE'];
const REFERRING = [...PASSING, 'INDEX', 'OFFSET', 'INDIRECT'];

function spreads(node: Node): boolean {
  switch (node.kind) {
    case 'reference': return !node.area.single;
    case 'name': return true;
    case 'group':
    case 'unary': return spreads(node.item);
    case 'binary': return spreads(node.left) || spreads(node.right);
    case 'call': return node.items.some((item, index) => (PASSING.includes(node.entry.name) || argumentClass(node.entry, index) === 'V') && spreads(item));
    default: return false;
  }
}

function emit(node: Node, wanted: OperandClass, place: PtgPlace): number[] {
  const inner: OperandClass = wanted === 'R' ? (spreads(node) ? 'A' : 'V') : wanted;
  switch (node.kind) {
    case 'number': return Number.isInteger(node.value) && node.value >= 0 && node.value <= 0xffff ? [TOKEN.integer, ...littleEndian(node.value, 2)] : [TOKEN.number, ...floating(node.value)];
    case 'string': {
      if (node.text.length > LIMITS[place.layout].text) refuse();
      const { length } = node.text;
      const body = Array.from({ length }, (_, index) => littleEndian(node.text.charCodeAt(index), 2)).flat();
      return place.layout === 'biff8' ? [TOKEN.string, length, 1, ...body] : [TOKEN.string, ...littleEndian(length, 2), ...body];
    }
    case 'error': return [TOKEN.error, ERRORS[node.text]];
    case 'boolean': return [TOKEN.boolean, node.value ? 1 : 0];
    case 'missing': return [TOKEN.missing];
    case 'reference': return referenceBytes(node.area, place, wanted);
    case 'name': {
      const matches = (name: string) => name.toLowerCase() === node.text.toLowerCase();
      const own = place.names.findIndex((name, at) => place.local?.has(at) && matches(name));
      const index = own < 0 ? place.names.findIndex(matches) : own;
      return index < 0 ? refuse() : [0x03 + CLASS_BITS[wanted], ...littleEndian(index + 1, 4)];
    }
    case 'group': return [...emit(node.item, wanted, place), TOKEN.group];
    case 'unary': return [...emit(node.item, inner, place), node.code];
    case 'binary': return [...emit(node.left, inner, place), ...emit(node.right, inner, place), node.code];
    case 'call': return callBytes(node.entry, node.items, REFERRING.includes(node.entry.name) && !(wanted === 'R' && spreads(node)) ? wanted : inner, place);
  }
}

function callBytes(entry: SheetFunction, items: Node[], wanted: OperandClass, place: PtgPlace) {
  const parts = items.map((item, index) => {
    const declared = argumentClass(entry, index) as OperandClass;
    return emit(item, wanted === 'A' && (declared === 'V' || PASSING.includes(entry.name)) ? 'A' : declared, place);
  });
  const own = CLASS_BITS[wanted];
  const head = entry.fixed ? [0x01 + own, ...littleEndian(entry.id, 2)] : [0x02 + own, items.length, ...littleEndian(entry.id, 2)];
  const jump = (kind: number, distance: number) => [TOKEN.attribute, kind, ...littleEndian(distance, 2)];
  if (entry.name === 'CHOOSE') return [...parts[0], ...chosenBytes(parts.slice(1), jump), ...head];
  if (entry.name !== 'IF') return [...parts.flat(), ...head];
  const [condition, first, second] = parts;
  return [...condition, ...jump(2, first.length + 4), ...first, ...jump(8, (second ? second.length + 4 : 0) + 3), ...(second ? [...second, ...jump(8, 3)] : []), ...head];
}

function chosenBytes(choices: readonly number[][], jump: (kind: number, distance: number) => number[]) {
  const offsets = [2 * (choices.length + 1)];
  for (const choice of choices) offsets.push(offsets.at(-1)! + choice.length + 4);
  const end = offsets.at(-1)!;
  return [...jump(4, choices.length), ...offsets.flatMap((offset) => littleEndian(offset, 2)), ...choices.flatMap((choice, index) => [...choice, ...jump(8, end - offsets[index + 1] + 3)])];
}

const usesArea = (node: Node): boolean => node.kind === 'reference' ? !node.area.single : node.kind === 'group' && usesArea(node.item);

export function encodeFormula(formula: string, place: PtgPlace): Uint8Array | null {
  try {
    const node = new Parser(formula.trim().replace(/^=/, ''), place.layout).parse();
    if (usesArea(node)) return null;
    const bytes = emit(node, 'V', place);
    return bytes.length > LIMITS[place.layout].size ? null : Uint8Array.from(bytes);
  } catch (error) {
    if (error instanceof Unsupported) return null;
    throw error;
  }
}

type Shown = { text: string; level: number };

export function decodeFormula(bytes: Uint8Array, place: PtgPlace): string | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const wide = place.layout === 'biff12';
  const limits = LIMITS[place.layout];
  const stack: Shown[] = [];
  let at = 0;
  const u8 = () => view.getUint8(at++);
  const u16 = () => { at += 2; return view.getUint16(at - 2, true); };
  const u32 = () => { at += 4; return view.getUint32(at - 4, true); };
  const row = () => (wide ? u32() : u16());
  const push = (text: string, level = UNARY_LEVEL + 2) => stack.push({ text, level });
  const pop = () => stack.pop() ?? refuse();
  const wrapped = (item: Shown, level: number) => (item.level < level ? `(${item.text})` : item.text);
  const cellText = (rowAt: number, raw: number, offset: boolean) => {
    const cell = corner(rowAt, raw, offset);
    return `${cell.columnFixed ? '$' : ''}${columnName(cell.column)}${cell.rowFixed ? '$' : ''}${cell.row + 1}`;
  };
  const areaText = (top: number, bottom: number, first: number, last: number, offset: boolean) => {
    const start = corner(top, first, offset);
    const end = corner(bottom, last, offset);
    const kind = start.row === 0 && end.row === limits.rows - 1 && start.rowFixed && end.rowFixed ? 'columns' : start.column === 0 && end.column === limits.columns - 1 && start.columnFixed && end.columnFixed ? 'rows' : 'cell';
    if (kind === 'columns') end.row = MAX_SHEET_ROW;
    if (kind === 'rows') end.column = MAX_SHEET_COLUMN;
    return formatArea({ kind, start, end, single: false });
  };
  const corner = (rowAt: number, raw: number, offset: boolean) => {
    const rowFixed = !(raw & ROW_RELATIVE);
    const columnFixed = !(raw & COLUMN_RELATIVE);
    const column = raw & (wide ? 0x3fff : 0xff);
    return {
      row: offset && !rowFixed ? (rowAt + place.row) % limits.rows : rowAt,
      column: offset && !columnFixed ? (column + place.column) % limits.columns : column,
      rowFixed, columnFixed,
    };
  };
  const call = (entry: SheetFunction | undefined, count: number) => {
    if (!entry || count > stack.length) refuse();
    push(`${entry!.name}(${stack.splice(stack.length - count, count).map((item) => item.text).join(',')})`);
  };
  try {
    while (at < bytes.length) {
      const token = u8();
      const base = token < 0x20 ? token : (token & 0x1f) + 0x20;
      if (TEXT_OF[token]) {
        const level = LEVEL_OF[token];
        const right = pop();
        const left = pop();
        push(`${wrapped(left, level)}${TEXT_OF[token]}${wrapped(right, level + 1)}`, level);
      } else if (token === TOKEN.plus || token === TOKEN.minus) push(`${token === TOKEN.plus ? '+' : '-'}${wrapped(pop(), UNARY_LEVEL)}`, UNARY_LEVEL);
      else if (token === TOKEN.percent) push(`${wrapped(pop(), UNARY_LEVEL + 1)}%`, UNARY_LEVEL + 1);
      else if (token === TOKEN.group) push(`(${pop().text})`);
      else if (token === TOKEN.missing) push('');
      else if (token === TOKEN.string) {
        const length = wide ? u16() : u8();
        const units = wide || u8() & 1 ? 2 : 1;
        let text = '';
        for (let index = 0; index < length; index += 1) text += String.fromCharCode(units === 2 ? u16() : u8());
        push(`"${text.replaceAll('"', '""')}"`);
      } else if (token === TOKEN.attribute) {
        const kind = u8();
        const extra = u16();
        if (kind === 4) at += (extra + 1) * 2;
        else if (kind === 0x10) call(functionsByName.get('SUM'), 1);
        else if (kind & 0x30) refuse();
      } else if (token === TOKEN.error) {
        const code = u8();
        push(Object.keys(ERRORS).find((name) => ERRORS[name] === code) ?? refuse());
      } else if (token === TOKEN.boolean) push(u8() ? 'TRUE' : 'FALSE');
      else if (token === TOKEN.integer) push(String(u16()));
      else if (token === TOKEN.number) { push(String(view.getFloat64(at, true))); at += 8; }
      else if (base === 0x21) {
        const entry = functionsById.get(u16());
        call(entry, entry?.min ?? 0);
      } else if (base === 0x22) {
        const count = u8() & 0x7f;
        call(functionsById.get(u16() & 0x7fff), count);
      } else if (base === 0x23) push(place.names[u32() - 1] || refuse());
      else if (base === 0x24 || base === 0x2c) {
        const rowAt = row();
        push(cellText(rowAt, u16(), base === 0x2c));
      } else if (base === 0x25 || base === 0x2d) {
        const [top, bottom] = [row(), row()];
        push(areaText(top, bottom, u16(), u16(), base === 0x2d));
      } else if (base === 0x3a || base === 0x3b) {
        const prefix = place.sheets?.(u16());
        if (prefix === undefined) refuse();
        const [top, bottom] = [row(), base === 0x3b ? row() : 0];
        push(prefix + (base === 0x3b ? areaText(top, bottom, u16(), u16(), false) : cellText(top, u16(), false)));
      } else refuse();
    }
    return stack.length === 1 ? stack[0].text : null;
  } catch (error) {
    if (error instanceof Unsupported || error instanceof RangeError) return null;
    throw error;
  }
}
