import { signedRadixValue } from './vbaLexer';

export const NOTHING: unique symbol = Symbol('Nothing');
export const MISSING: unique symbol = Symbol('Missing');

export class VbaDate {
  readonly serial: number;
  constructor(serial: number) {
    this.serial = serial;
  }
}

export class VbaErrorValue {
  readonly code: number;
  constructor(code: number) {
    this.code = code;
  }
}

export class VbaArray {
  bounds: Array<{ lb: number; ub: number }>;
  data: VbaValue[];
  constructor(bounds: Array<{ lb: number; ub: number }>, fill: VbaValue = undefined) {
    this.bounds = bounds;
    const size = bounds.reduce((total, bound) => total * Math.max(0, bound.ub - bound.lb + 1), bounds.length ? 1 : 0);
    this.data = new Array(size).fill(fill);
  }

  static fromList(values: VbaValue[], lb = 0): VbaArray {
    const array = new VbaArray([{ lb, ub: lb + values.length - 1 }]);
    array.data = [...values];
    return array;
  }

  static fromGrid(rows: VbaValue[][]): VbaArray {
    const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
    const array = new VbaArray([{ lb: 1, ub: rows.length }, { lb: 1, ub: columns }]);
    rows.forEach((row, r) => row.forEach((value, c) => (array.data[r * columns + c] = value)));
    return array;
  }

  clone(): VbaArray {
    const copy = new VbaArray([]);
    copy.bounds = this.bounds.map((bound) => ({ ...bound }));
    copy.data = this.data.map((value) => (value instanceof VbaArray || value instanceof VbaRecord ? value.clone() : value));
    return copy;
  }

  columnFirst(): VbaValue[] {
    if (this.bounds.length < 2) return this.data.slice();
    const sizes = this.bounds.map(({ lb, ub }) => ub - lb + 1);
    const weights = sizes.map((_, d) => sizes.slice(d + 1).reduce((total, size) => total * size, 1));
    return this.data.map((_, index) => {
      let rest = index;
      let position = 0;
      sizes.forEach((size, d) => {
        position += (rest % size) * weights[d];
        rest = Math.floor(rest / size);
      });
      return this.data[position];
    });
  }

  offset(indices: number[]): number {
    if (indices.length !== this.bounds.length) throw new VbaError(9, 'Số chỉ số không khớp với số chiều của mảng');
    let position = 0;
    for (let d = 0; d < indices.length; d++) {
      const { lb, ub } = this.bounds[d];
      const index = indices[d];
      if (index < lb || index > ub) throw new VbaError(9, `Chỉ số ${index} nằm ngoài mảng (${lb} To ${ub})`);
      position = position * (ub - lb + 1) + (index - lb);
    }
    return position;
  }

  get(indices: number[]): VbaValue {
    return this.data[this.offset(indices)];
  }

  set(indices: number[], value: VbaValue) {
    this.data[this.offset(indices)] = value;
  }

  rows(): VbaValue[][] {
    if (this.bounds.length === 1) return [this.data.slice()];
    const [rowBound, colBound] = this.bounds;
    const columns = colBound.ub - colBound.lb + 1;
    const result: VbaValue[][] = [];
    for (let r = 0; r <= rowBound.ub - rowBound.lb; r++) result.push(this.data.slice(r * columns, (r + 1) * columns));
    return result;
  }
}

export type VbaArgs = { values: VbaValue[]; names: Array<string | undefined> };

export abstract class VbaObject {
  abstract readonly typeName: string;
  get(name: string, _args: VbaArgs): VbaValue {
    throw new VbaError(438, `Đối tượng ${this.typeName} không có thuộc tính hoặc phương thức "${name}"`);
  }
  set(_name: string, _args: VbaArgs, _value: VbaValue): boolean {
    return false;
  }
  defaultGet(args: VbaArgs): VbaValue {
    if (!args.values.length) throw new VbaError(438, `Đối tượng ${this.typeName} không có giá trị mặc định`);
    throw new VbaError(438, `Đối tượng ${this.typeName} không nhận chỉ số`);
  }
  defaultSet(_args: VbaArgs, _value: VbaValue): void {
    throw new VbaError(438, `Không gán giá trị trực tiếp cho ${this.typeName}`);
  }
  items(): VbaValue[] {
    throw new VbaError(438, `Không duyệt For Each được trên ${this.typeName}`);
  }
  hasMember?(name: string): boolean;
  unload?(): void;
  load?(): void;
}

export class VbaRecord extends VbaObject {
  readonly typeName: string;
  readonly fields = new Map<string, { value: VbaValue; typeName: string }>();
  private readonly coerce: (value: VbaValue, typeName: string) => VbaValue;
  constructor(typeName: string, coerce: (value: VbaValue, typeName: string) => VbaValue) {
    super();
    this.typeName = typeName;
    this.coerce = coerce;
  }

  clone(): VbaRecord {
    const copy = new VbaRecord(this.typeName, this.coerce);
    for (const [name, { value, typeName }] of this.fields) copy.fields.set(name, { value: value instanceof VbaArray || value instanceof VbaRecord ? value.clone() : value, typeName });
    return copy;
  }

  get(name: string, args: VbaArgs): VbaValue {
    const field = this.fields.get(name);
    if (!field) return super.get(name, args);
    if (!args.values.length) return field.value;
    if (field.value instanceof VbaArray) return field.value.get(args.values.map((item) => toInteger(item)));
    if (field.value instanceof VbaObject) return field.value.defaultGet(args);
    return super.defaultGet(args);
  }

  set(name: string, args: VbaArgs, value: VbaValue): boolean {
    const field = this.fields.get(name);
    if (!field) return false;
    if (args.values.length) {
      if (!(field.value instanceof VbaArray)) return false;
      field.value.set(args.values.map((item) => toInteger(item)), this.coerce(value, field.typeName));
      return true;
    }
    field.value = value instanceof VbaArray ? value.clone() : this.coerce(value, field.typeName);
    return true;
  }
}

export type VbaValue = number | string | boolean | null | undefined | VbaDate | VbaErrorValue | VbaArray | VbaObject | typeof NOTHING | typeof MISSING;

export class VbaError extends Error {
  readonly number: number;
  line = 0;
  source = '';
  cellError: number | null = null;
  constructor(number: number, message: string) {
    super(message);
    this.number = number;
  }
}

export class VbaSuspend {
  readonly wait: Promise<unknown>;
  constructor(wait: Promise<unknown>) {
    this.wait = wait;
  }
}

export const noArgs: VbaArgs = { values: [], names: [] };
export const argsOf = (...values: VbaValue[]): VbaArgs => ({ values, names: values.map(() => undefined) });

export function arg(args: VbaArgs, index: number, name?: string): VbaValue {
  if (name) {
    const named = args.names.indexOf(name.toLowerCase());
    if (named >= 0) return args.values[named];
  }
  const value = args.values[index];
  if (value === MISSING) return undefined;
  return args.names[index] === undefined ? value : undefined;
}

export const isMissing = (value: VbaValue) => value === undefined || value === MISSING;
export const isObject = (value: VbaValue): value is VbaObject => value instanceof VbaObject;

export function scalar(value: VbaValue): VbaValue {
  if (value instanceof VbaObject) return value.defaultGet(noArgs);
  if (value === NOTHING) throw new VbaError(91, 'Biến đối tượng chưa được gán (Nothing)');
  return value;
}

const EPOCH_MS = Date.UTC(1899, 11, 30);

export function dateToSerial(date: Date): number {
  const utc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds());
  return (utc - EPOCH_MS) / 86400000;
}

export function serialToParts(serial: number) {
  const date = new Date(EPOCH_MS + Math.round(serial * 86400000));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
    weekday: date.getUTCDay() + 1,
  };
}

export function partsToSerial(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  return (Date.UTC(year, month - 1, day, hour, minute, second) - EPOCH_MS) / 86400000;
}

const pad = (value: number, length = 2) => String(value).padStart(length, '0');

const validCalendarDate = (year: number, month: number, day: number): boolean =>
  month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();

const MONTH_PREFIXES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_WORD = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const CLOCK = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?\s*(AM|PM)?$/i;
const DAY_MONTH_YEAR = new RegExp(`^(\\d{1,2})[\\s-]+(${MONTH_WORD})[\\s,-]+(\\d{4}|\\d{2})$`, 'i');
const MONTH_DAY_YEAR = new RegExp(`^(${MONTH_WORD})\\s+(\\d{1,2}),?\\s+(\\d{4})$`, 'i');

const fullYear = (text: string): number => (text.length > 2 ? +text : +text + (+text < 30 ? 2000 : 1900));

function parseClock(text: string): number | null {
  const match = CLOCK.exec(text);
  if (!match) return null;
  const half = match[4]?.toUpperCase();
  let hour = +match[1];
  if (hour > 23 || (half === 'AM' && hour > 12) || +match[2] > 59 || +(match[3] ?? 0) > 59) return null;
  if (half === 'PM' && hour < 12) hour += 12;
  if (half === 'AM' && hour === 12) hour = 0;
  return (hour * 3600 + +match[2] * 60 + +(match[3] ?? 0)) / 86400;
}

function parseCalendar(text: string, order: 'dmy' | 'mdy'): number | null {
  const build = (year: number, month: number, day: number) => (validCalendarDate(year, month, day) ? partsToSerial(year, month, day) : null);
  let match = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(text);
  if (match) return build(+match[1], +match[2], +match[3]);
  match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/.exec(text);
  if (match) {
    const [day, month] = order === 'dmy' ? [+match[1], +match[2]] : [+match[2], +match[1]];
    const year = fullYear(match[3]);
    return month > 12 && day <= 12 ? build(year, day, month) : build(year, month, day);
  }
  const monthOf = (word: string) => MONTH_PREFIXES.indexOf(word.slice(0, 3).toLowerCase()) + 1;
  match = DAY_MONTH_YEAR.exec(text);
  if (match) return build(fullYear(match[3]), monthOf(match[2]), +match[1]);
  match = MONTH_DAY_YEAR.exec(text);
  return match ? build(+match[3], monthOf(match[1]), +match[2]) : null;
}

export function parseDateText(text: string, order: 'dmy' | 'mdy' = 'dmy'): number | null {
  const trimmed = text.trim();
  const clockOnly = parseClock(trimmed);
  if (clockOnly !== null) return clockOnly;
  const split = /^(.*\d)(?:[ T]+)(\d{1,2}:.*)$/.exec(trimmed);
  const calendar = parseCalendar(split ? split[1] : trimmed, order);
  if (calendar === null || !split) return calendar;
  const clock = parseClock(split[2]);
  return clock === null ? null : calendar + clock;
}

export function formatDate(serial: number): string {
  const p = serialToParts(serial);
  const hasDate = Math.floor(serial) !== 0;
  const hasTime = Math.abs(serial - Math.floor(serial)) > 1e-9;
  const datePart = `${pad(p.day)}/${pad(p.month)}/${p.year}`;
  const timePart = `${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
  if (hasDate && hasTime) return `${datePart} ${timePart}`;
  return hasDate ? datePart : timePart;
}

export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const rounded = Number(value.toPrecision(15));
  const size = Math.abs(rounded);
  if (size === 0 || (size >= 1e-4 && size < 1e15)) return String(rounded);
  const [mantissa, exponent] = rounded.toExponential().split('e');
  return `${mantissa}E${exponent[0]}${exponent.slice(1).padStart(2, '0')}`;
}

export function toStr(value: VbaValue): string {
  const v = scalar(value);
  if (v === undefined || v === MISSING) return '';
  if (v === null) throw new VbaError(94, 'Dùng Null không hợp lệ');
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (typeof v === 'number') return formatNumber(v);
  if (v instanceof VbaDate) return formatDate(v.serial);
  if (v instanceof VbaErrorValue) return `Error ${v.code}`;
  if (v instanceof VbaArray) throw new VbaError(13, 'Không đổi được mảng thành chuỗi');
  return '';
}

export function tryNumber(value: VbaValue): number | null {
  const v = scalar(value);
  if (v === undefined || v === MISSING) return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? -1 : 0;
  if (v instanceof VbaDate) return v.serial;
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (!trimmed) return null;
    const radix = /^&(?:H([0-9a-f]+)|O([0-7]+))&?$/i.exec(trimmed);
    if (radix) return radix[1] ? signedRadixValue(radix[1], 16) : signedRadixValue(radix[2], 8);
    const normalized = trimmed.replace(/,(?=\d{3}(\D|$))/g, '');
    if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(normalized)) {
      const number = Number(normalized);
      if (Number.isFinite(number)) return number;
    }
    const date = parseDateText(trimmed);
    return date;
  }
  return null;
}

export function toNumber(value: VbaValue): number {
  const number = tryNumber(value);
  if (number === null) {
    const v = scalar(value);
    if (v === null) throw new VbaError(94, 'Dùng Null không hợp lệ');
    if (v instanceof VbaErrorValue) throw new VbaError(13, `Kiểu không khớp: giá trị lỗi ${v.code} không phải số`);
    throw new VbaError(13, `Kiểu không khớp: "${typeof v === 'string' ? v : typeNameOf(v)}" không phải số`);
  }
  return number;
}

export function toBool(value: VbaValue): boolean {
  const v = scalar(value);
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const lower = v.trim().toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
  }
  return toNumber(v) !== 0;
}

export function bankersRound(value: number, digits = 0): number {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  let rounded: number;
  if (Math.abs(diff - 0.5) <= Math.max(Math.abs(scaled), 1) * 4e-16) rounded = floor % 2 === 0 ? floor : floor + 1;
  else rounded = Math.round(scaled);
  return rounded / factor;
}

export function toInteger(value: VbaValue): number {
  return bankersRound(toNumber(value));
}

export function toWholeNumber(value: VbaValue): number {
  const result = toInteger(value);
  if (!Number.isSafeInteger(result)) throw new VbaError(6, `Tràn số: ${result} quá lớn để giữ chính xác`);
  return result;
}

export function typeNameOf(value: VbaValue): string {
  if (value === undefined) return 'Empty';
  if (value === null) return 'Null';
  if (value === NOTHING) return 'Nothing';
  if (typeof value === 'string') return 'String';
  if (typeof value === 'boolean') return 'Boolean';
  if (typeof value === 'number') return Number.isInteger(value) && Math.abs(value) < 2 ** 31 ? 'Long' : 'Double';
  if (value instanceof VbaDate) return 'Date';
  if (value instanceof VbaErrorValue) return 'Error';
  if (value instanceof VbaArray) return 'Variant()';
  if (value instanceof VbaObject) return value.typeName;
  return 'Variant';
}

export function likeToRegExp(pattern: string, ignoreCase: boolean): RegExp {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === '*') source += '[\\s\\S]*';
    else if (char === '?') source += '[\\s\\S]';
    else if (char === '#') source += '\\d';
    else if (char === '[') {
      const close = pattern.indexOf(']', i);
      if (close < 0) {
        source += '\\[';
        continue;
      }
      let inner = pattern.slice(i + 1, close);
      const negate = inner.startsWith('!');
      if (negate) inner = inner.slice(1);
      source += `[${negate ? '^' : ''}${inner.replace(/[\\\]^]/g, '\\$&')}]`;
      i = close;
    } else source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`, ignoreCase ? 'i' : '');
}

export function compareValues(left: VbaValue, right: VbaValue, textCompare: boolean): number {
  const a = scalar(left);
  const b = scalar(right);
  if (a === null || b === null) return NaN;
  const aIsText = typeof a === 'string';
  const bIsText = typeof b === 'string';
  if (aIsText && bIsText) {
    const x = textCompare ? (a as string).toLowerCase() : (a as string);
    const y = textCompare ? (b as string).toLowerCase() : (b as string);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if ((aIsText && b === undefined) || (bIsText && a === undefined)) {
    const x = aIsText ? (a as string) : '';
    const y = bIsText ? (b as string) : '';
    return x < y ? -1 : x > y ? 1 : 0;
  }
  const x = tryNumber(a);
  const y = tryNumber(b);
  if (x === null || y === null) {
    const sx = toStr(a);
    const sy = toStr(b);
    return sx < sy ? -1 : sx > sy ? 1 : 0;
  }
  return x < y ? -1 : x > y ? 1 : 0;
}

const ERROR_COMPARISONS = new Set(['=', '<>', '<', '>', '<=', '>=']);

const finite = (value: number): number => {
  if (!Number.isFinite(value)) throw new VbaError(6, 'Tràn số: kết quả vượt giới hạn Double');
  return value;
};

const power = (base: number, exponent: number): number => {
  if (base === 0 && exponent < 0) throw new VbaError(11, 'Chia cho 0');
  const result = base ** exponent;
  if (Number.isNaN(result)) throw new VbaError(5, 'Không lấy được luỹ thừa lẻ của số âm');
  return finite(result);
};

export function binaryOp(op: string, left: VbaValue, right: VbaValue, textCompare: boolean): VbaValue {
  if (op === 'is') return left === right || (left === NOTHING && right === NOTHING);
  const a = scalar(left);
  const b = scalar(right);
  const isErrorLeft = a instanceof VbaErrorValue;
  const isErrorRight = b instanceof VbaErrorValue;
  if ((isErrorLeft || isErrorRight) && !(isErrorLeft && isErrorRight && ERROR_COMPARISONS.has(op))) throw new VbaError(13, 'Kiểu không khớp: phép tính có giá trị lỗi');
  switch (op) {
    case '&':
      if (a === null && b === null) return null;
      return toStr(a === null ? '' : a) + toStr(b === null ? '' : b);
    case '+':
      if (a === null || b === null) return null;
      if (typeof a === 'string' && (typeof b === 'string' || b === undefined)) return a + (b ?? '');
      if (a === undefined && typeof b === 'string') return b;
      if (a instanceof VbaDate || b instanceof VbaDate) return new VbaDate(toNumber(a) + toNumber(b));
      return finite(toNumber(a) + toNumber(b));
    case '-':
      if (a === null || b === null) return null;
      if (a instanceof VbaDate && !(b instanceof VbaDate)) return new VbaDate(toNumber(a) - toNumber(b));
      return finite(toNumber(a) - toNumber(b));
    case '*':
      if (a === null || b === null) return null;
      return finite(toNumber(a) * toNumber(b));
    case '/': {
      if (a === null || b === null) return null;
      const divisor = toNumber(b);
      if (divisor === 0) throw new VbaError(11, 'Chia cho 0');
      return finite(toNumber(a) / divisor);
    }
    case '\\': {
      if (a === null || b === null) return null;
      const divisor = toInteger(b);
      if (divisor === 0) throw new VbaError(11, 'Chia cho 0');
      return Math.trunc(toInteger(a) / divisor);
    }
    case 'mod': {
      if (a === null || b === null) return null;
      const divisor = toInteger(b);
      if (divisor === 0) throw new VbaError(11, 'Chia cho 0');
      return toInteger(a) % divisor;
    }
    case '^':
      if (a === null || b === null) return null;
      return power(toNumber(a), toNumber(b));
    case '=':
    case '<>':
    case '<':
    case '>':
    case '<=':
    case '>=': {
      if (a === null || b === null) return null;
      const result = compareValues(a, b, textCompare);
      if (op === '=') return result === 0;
      if (op === '<>') return result !== 0;
      if (op === '<') return result < 0;
      if (op === '>') return result > 0;
      if (op === '<=') return result <= 0;
      return result >= 0;
    }
    case 'like':
      return likeToRegExp(toStr(b), textCompare).test(toStr(a));
    case 'and':
    case 'or':
    case 'xor':
    case 'eqv':
    case 'imp': {
      if (a === null || b === null) {
        const known = a === null ? b : a;
        if (known !== null && op === 'and' && !toBool(known)) return known;
        if (known !== null && op === 'or' && toBool(known)) return known;
        return null;
      }
      if (typeof a === 'boolean' && typeof b === 'boolean') {
        if (op === 'and') return a && b;
        if (op === 'or') return a || b;
        if (op === 'xor') return a !== b;
        if (op === 'eqv') return a === b;
        return !a || b;
      }
      const x = toInteger(a);
      const y = toInteger(b);
      if (op === 'and') return x & y;
      if (op === 'or') return x | y;
      if (op === 'xor') return x ^ y;
      if (op === 'eqv') return ~(x ^ y);
      return ~x | y;
    }
    default:
      throw new VbaError(5, `Phép toán "${op}" chưa được hỗ trợ`);
  }
}

export function unaryOp(op: string, operand: VbaValue): VbaValue {
  const v = scalar(operand);
  if (op === 'not') {
    if (typeof v === 'boolean') return !v;
    if (v === null) return null;
    return ~toInteger(v);
  }
  if (v === null) return null;
  return -toNumber(v);
}

export class VbaCollection extends VbaObject {
  readonly typeName = 'Collection';
  private entries: Array<{ key: string | undefined; value: VbaValue }> = [];

  private indexOf(key: VbaValue): number {
    if (typeof key === 'string') {
      const index = this.entries.findIndex((entry) => entry.key?.toLowerCase() === key.toLowerCase());
      if (index < 0) throw new VbaError(5, `Không có phần tử khoá "${key}" trong Collection`);
      return index;
    }
    const position = toInteger(key) - 1;
    if (position < 0 || position >= this.entries.length) throw new VbaError(9, `Collection không có phần tử thứ ${position + 1}`);
    return position;
  }

  get(name: string, args: VbaArgs): VbaValue {
    switch (name) {
      case 'count':
        return this.entries.length;
      case 'add': {
        const value = arg(args, 0, 'item');
        const key = arg(args, 1, 'key');
        const keyText = isMissing(key) ? undefined : toStr(key);
        if (keyText && this.entries.some((entry) => entry.key?.toLowerCase() === keyText.toLowerCase())) throw new VbaError(457, `Khoá "${keyText}" đã có trong Collection`);
        const before = arg(args, 2, 'before');
        const after = arg(args, 3, 'after');
        const entry: { key: string | undefined; value: VbaValue } = { key: keyText, value };
        if (!isMissing(before)) this.entries.splice(this.indexOf(before), 0, entry);
        else if (!isMissing(after)) this.entries.splice(this.indexOf(after) + 1, 0, entry);
        else this.entries.push(entry);
        return undefined;
      }
      case 'item':
        return this.entries[this.indexOf(scalar(arg(args, 0)))].value;
      case 'remove':
        this.entries.splice(this.indexOf(scalar(arg(args, 0))), 1);
        return undefined;
      default:
        return super.get(name, args);
    }
  }

  defaultGet(args: VbaArgs): VbaValue {
    if (!args.values.length) return super.defaultGet(args);
    return this.get('item', args);
  }

  items(): VbaValue[] {
    return this.entries.map((entry) => entry.value);
  }
}

export class VbaDictionary extends VbaObject {
  readonly typeName = 'Dictionary';
  private map = new Map<string, { key: VbaValue; value: VbaValue }>();
  compareMode = 0;

  private keyOf(key: VbaValue): string {
    const v = scalar(key);
    const text = typeof v === 'number' ? `n:${v}` : `s:${toStr(v)}`;
    return this.compareMode === 1 ? text.toLowerCase() : text;
  }

  get(name: string, args: VbaArgs): VbaValue {
    switch (name) {
      case 'count':
        return this.map.size;
      case 'add': {
        const key = arg(args, 0, 'key');
        const id = this.keyOf(key);
        if (this.map.has(id)) throw new VbaError(457, `Khoá "${toStr(key)}" đã có trong Dictionary`);
        this.map.set(id, { key: scalar(key), value: arg(args, 1, 'item') });
        return undefined;
      }
      case 'exists':
        return this.map.has(this.keyOf(arg(args, 0)));
      case 'item':
        return this.map.get(this.keyOf(arg(args, 0)))?.value;
      case 'keys':
        return VbaArray.fromList([...this.map.values()].map((entry) => entry.key));
      case 'items':
        return VbaArray.fromList([...this.map.values()].map((entry) => entry.value));
      case 'remove': {
        const id = this.keyOf(arg(args, 0));
        if (!this.map.delete(id)) throw new VbaError(32811, 'Khoá không có trong Dictionary');
        return undefined;
      }
      case 'removeall':
        this.map.clear();
        return undefined;
      case 'comparemode':
        return this.compareMode;
      default:
        return super.get(name, args);
    }
  }

  set(name: string, args: VbaArgs, value: VbaValue): boolean {
    if (name === 'item') {
      this.defaultSet(args, value);
      return true;
    }
    if (name === 'comparemode') {
      this.compareMode = toInteger(value);
      return true;
    }
    return false;
  }

  defaultGet(args: VbaArgs): VbaValue {
    if (!args.values.length) return super.defaultGet(args);
    const id = this.keyOf(arg(args, 0));
    if (!this.map.has(id)) this.map.set(id, { key: scalar(arg(args, 0)), value: undefined });
    return this.map.get(id)?.value;
  }

  defaultSet(args: VbaArgs, value: VbaValue) {
    const key = arg(args, 0);
    this.map.set(this.keyOf(key), { key: scalar(key), value });
  }

  items(): VbaValue[] {
    return [...this.map.values()].map((entry) => entry.key);
  }
}

export class VbaErrObject extends VbaObject {
  readonly typeName = 'ErrObject';
  number = 0;
  description = '';
  source = '';

  capture(error: VbaError) {
    this.number = error.number;
    this.description = error.message;
    this.source = error.source;
  }

  clear() {
    this.number = 0;
    this.description = '';
    this.source = '';
  }

  get(name: string, args: VbaArgs): VbaValue {
    switch (name) {
      case 'number':
        return this.number;
      case 'description':
        return this.description;
      case 'source':
        return this.source;
      case 'clear':
        this.clear();
        return undefined;
      case 'raise': {
        const number = toInteger(arg(args, 0, 'number'));
        const description = arg(args, 2, 'description');
        const error = new VbaError(number, isMissing(description) ? `Lỗi ${number}` : toStr(description));
        const source = arg(args, 1, 'source');
        if (!isMissing(source)) error.source = toStr(source);
        throw error;
      }
      default:
        return super.get(name, args);
    }
  }

  set(name: string, _args: VbaArgs, value: VbaValue): boolean {
    if (name === 'number') this.number = toInteger(value);
    else if (name === 'description') this.description = toStr(value);
    else if (name === 'source') this.source = toStr(value);
    else return false;
    return true;
  }

  defaultGet(): VbaValue {
    return this.number;
  }
}

export function vbaColorToHex(color: number): string {
  const value = Math.max(0, Math.trunc(color)) & 0xffffff;
  const r = value & 0xff;
  const g = (value >> 8) & 0xff;
  const b = (value >> 16) & 0xff;
  return `#${[r, g, b].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
}

export function hexToVbaColor(hex: string | undefined): number {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!match) return 0;
  const value = parseInt(match[1], 16);
  const r = (value >> 16) & 0xff;
  const g = (value >> 8) & 0xff;
  const b = value & 0xff;
  return r + g * 256 + b * 65536;
}

export const COLOR_INDEX = [
  0x000000, 0xffffff, 0xff0000, 0x00ff00, 0x0000ff, 0xffff00, 0xff00ff, 0x00ffff, 0x800000, 0x008000, 0x000080, 0x808000, 0x800080, 0x008080, 0xc0c0c0, 0x808080,
  0x9999ff, 0x993366, 0xffffcc, 0xccffff, 0x660066, 0xff8080, 0x0066cc, 0xccccff, 0x000080, 0xff00ff, 0xffff00, 0x00ffff, 0x800080, 0x800000, 0x008080, 0x0000ff,
  0x00ccff, 0xccffff, 0xccffcc, 0xffff99, 0x99ccff, 0xff99cc, 0xcc99ff, 0xffcc99, 0x3366ff, 0x33cccc, 0x99cc00, 0xffcc00, 0xff9900, 0xff6600, 0x666699, 0x969696,
  0x003366, 0x339966, 0x003300, 0x333300, 0x993300, 0x993366, 0x333399, 0x333333,
];

export function colorIndexToHex(index: number): string | null {
  const rgb = COLOR_INDEX[index - 1];
  return rgb === undefined ? null : `#${rgb.toString(16).padStart(6, '0')}`;
}
