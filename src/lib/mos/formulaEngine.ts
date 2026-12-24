import { parseArea, tokenizeFormula, type FormulaToken } from '../xlsxFormula';

export class FormulaError {
  readonly code: string;

  constructor(code: string) {
    this.code = code;
  }
}

export class UnsupportedFormula extends Error {}

export type Scalar = number | string | boolean | null | FormulaError;
export type Matrix = Scalar[][];
export type FormulaValue = Scalar | Matrix;

export interface FormulaContext {
  sheet: string;
  read: (sheet: string, row: number, column: number) => Scalar;
  extent: (sheet: string) => { rows: number; columns: number };
}

export type FormulaNode =
  | { type: 'value'; value: Scalar }
  | { type: 'omitted' }
  | { type: 'range'; sheet?: string; top: number; left: number; bottom: number; right: number; single: boolean }
  | { type: 'unary'; operator: string; operand: FormulaNode }
  | { type: 'binary'; operator: string; left: FormulaNode; right: FormulaNode }
  | { type: 'call'; name: string; parameters: FormulaNode[] };

const DIV0 = new FormulaError('#DIV/0!');
const NA = new FormulaError('#N/A');
const NUM = new FormulaError('#NUM!');
const REF = new FormulaError('#REF!');
const VALUE = new FormulaError('#VALUE!');

const isMatrix = (value: FormulaValue): value is Matrix => Array.isArray(value);
const isError = (value: unknown): value is FormulaError => value instanceof FormulaError;

const BINARY_LEVELS = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/'], ['^']];

export const functionName = (text: string) => text.replace(/^(?:_xlfn\.|_xlws\.)+/i, '').toUpperCase();

function sheetName(prefix: string | undefined): string | undefined {
  if (!prefix) return undefined;
  const bare = prefix.slice(0, -1);
  return bare.startsWith("'") ? bare.slice(1, -1).replaceAll("''", "'") : bare;
}

export function parseFormula(formula: string): FormulaNode {
  const tokens = tokenizeFormula(formula.trim().replace(/^=/, '')).filter((token) => token.kind !== 'space');
  let position = 0;
  const peek = (): FormulaToken | undefined => tokens[position];
  const isOperator = (text: string) => peek()?.kind === 'op' && peek()?.text === text;
  const isSeparator = () => isOperator(',') || isOperator(';');
  const expectClosing = () => {
    if (!isOperator(')')) throw new UnsupportedFormula(formula);
    position += 1;
  };

  const binary = (level: number): FormulaNode => {
    if (level === BINARY_LEVELS.length) return unary();
    let left = binary(level + 1);
    while (peek()?.kind === 'op' && BINARY_LEVELS[level].includes(peek()!.text)) {
      const operator = tokens[position++].text;
      left = { type: 'binary', operator, left, right: binary(level + 1) };
    }
    return left;
  };

  const unary = (): FormulaNode => {
    if (isOperator('-') || isOperator('+')) {
      const operator = tokens[position++].text;
      return { type: 'unary', operator, operand: unary() };
    }
    if (isOperator('@')) {
      position += 1;
      return unary();
    }
    let node = primary();
    while (isOperator('%')) {
      position += 1;
      node = { type: 'unary', operator: '%', operand: node };
    }
    return node;
  };

  const primary = (): FormulaNode => {
    const token = tokens[position++];
    if (!token) throw new UnsupportedFormula(formula);
    if (token.kind === 'text') {
      if (token.text.startsWith('"')) return { type: 'value', value: token.text.slice(1, -1).replaceAll('""', '"') };
      if (token.text.startsWith('#')) return { type: 'value', value: new FormulaError(token.text.toUpperCase()) };
      return { type: 'value', value: Number(token.text) };
    }
    if (token.kind === 'ref') {
      const area = parseArea(token.text.slice(token.prefix?.length ?? 0));
      if (!area) throw new UnsupportedFormula(formula);
      return {
        type: 'range',
        sheet: sheetName(token.prefix),
        top: Math.min(area.start.row, area.end.row),
        bottom: Math.max(area.start.row, area.end.row),
        left: Math.min(area.start.column, area.end.column),
        right: Math.max(area.start.column, area.end.column),
        single: area.single,
      };
    }
    if (token.kind === 'name' && /^(?:TRUE|FALSE)$/i.test(token.text)) return { type: 'value', value: /^TRUE$/i.test(token.text) };
    if (token.kind === 'op' && token.text === '(') {
      const node = binary(0);
      expectClosing();
      return node;
    }
    if (token.kind === 'func') {
      position += 1;
      const parameters: FormulaNode[] = [];
      if (!isOperator(')')) {
        parameters.push(isSeparator() ? { type: 'omitted' } : binary(0));
        while (isSeparator()) {
          position += 1;
          parameters.push(isSeparator() || isOperator(')') ? { type: 'omitted' } : binary(0));
        }
      }
      expectClosing();
      return { type: 'call', name: functionName(token.text), parameters };
    }
    throw new UnsupportedFormula(formula);
  };

  const root = binary(0);
  if (position !== tokens.length) throw new UnsupportedFormula(formula);
  return root;
}

export function visitFormula(node: FormulaNode, visit: (node: FormulaNode) => void): void {
  visit(node);
  if (node.type === 'unary') visitFormula(node.operand, visit);
  if (node.type === 'binary') {
    visitFormula(node.left, visit);
    visitFormula(node.right, visit);
  }
  if (node.type === 'call') node.parameters.forEach((parameter) => visitFormula(parameter, visit));
}

function numeric(value: Scalar): number | FormulaError {
  if (isError(value)) return value;
  if (value === null) return 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return value;
  const parsed = value.trim() ? Number(value.trim().replace(/%$/, '')) : Number.NaN;
  if (Number.isNaN(parsed)) return VALUE;
  return value.trim().endsWith('%') ? parsed / 100 : parsed;
}

const asText = (value: Scalar): string => {
  if (value === null || isError(value)) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return typeof value === 'number' ? String(Number(value.toPrecision(15))) : value;
};

const foldText = (value: string) => value.normalize('NFC').toLowerCase();

function compare(left: Scalar, right: Scalar): number {
  const a = left === null ? (typeof right === 'string' ? '' : typeof right === 'boolean' ? false : 0) : left;
  const b = right === null ? (typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0) : right;
  const rank = (value: Scalar) => (typeof value === 'number' ? 0 : typeof value === 'string' ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === 'string' && typeof b === 'string') {
    const x = foldText(a);
    const y = foldText(b);
    return x === y ? 0 : x < y ? -1 : 1;
  }
  const difference = Number(a) - Number(b);
  return Math.abs(difference) <= 1e-12 * Math.max(Math.abs(Number(a)), Math.abs(Number(b))) ? 0 : difference;
}

function applyBinary(operator: string, left: Scalar, right: Scalar): Scalar {
  if (isError(left)) return left;
  if (isError(right)) return right;
  if (operator === '&') return asText(left) + asText(right);
  if (BINARY_LEVELS[0].includes(operator)) {
    const order = compare(left, right);
    if (operator === '=') return order === 0;
    if (operator === '<>') return order !== 0;
    if (operator === '<') return order < 0;
    if (operator === '>') return order > 0;
    return operator === '<=' ? order <= 0 : order >= 0;
  }
  const a = numeric(left);
  const b = numeric(right);
  if (isError(a)) return a;
  if (isError(b)) return b;
  if (operator === '+') return a + b;
  if (operator === '-') return a - b;
  if (operator === '*') return a * b;
  if (operator === '/') return b === 0 ? DIV0 : a / b;
  const power = a ** b;
  return Number.isFinite(power) ? power : NUM;
}

function broadcast(left: FormulaValue, right: FormulaValue, combine: (a: Scalar, b: Scalar) => Scalar): FormulaValue {
  if (!isMatrix(left) && !isMatrix(right)) return combine(left, right);
  const height = Math.max(isMatrix(left) ? left.length : 1, isMatrix(right) ? right.length : 1);
  const width = Math.max(isMatrix(left) ? left[0]?.length ?? 0 : 1, isMatrix(right) ? right[0]?.length ?? 0 : 1);
  const pick = (value: FormulaValue, row: number, column: number): Scalar => {
    if (!isMatrix(value)) return value;
    const line = value[value.length === 1 ? 0 : row];
    return line?.[line.length === 1 ? 0 : column] ?? null;
  };
  return Array.from({ length: height }, (_, row) => Array.from({ length: width }, (_unused, column) => combine(pick(left, row, column), pick(right, row, column))));
}

const cells = (value: FormulaValue): Scalar[] => (isMatrix(value) ? value.flat() : [value]);

function wildcard(pattern: string): RegExp {
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const letter = pattern[index];
    if (letter === '~' && /[*?~]/.test(pattern[index + 1] ?? '')) source += `\\${pattern[++index]}`;
    else if (letter === '*') source += '[\\s\\S]*';
    else if (letter === '?') source += '[\\s\\S]';
    else source += letter.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`, 'u');
}

function criterion(raw: Scalar): (value: Scalar) => boolean {
  if (typeof raw === 'number') return (value) => typeof value === 'number' && compare(value, raw) === 0;
  if (typeof raw === 'boolean') return (value) => value === raw;
  const [, operator, operand] = /^(<>|<=|>=|=|<|>)?([\s\S]*)$/.exec(asText(raw)) ?? [];
  const number = operand.trim() ? numeric(operand) : VALUE;
  if (typeof number === 'number') {
    if (operator === '<>') return (value) => !(typeof value === 'number' && compare(value, number) === 0);
    return (value) => {
      const candidate = typeof value === 'number' ? value : typeof value === 'string' && (!operator || operator === '=') && value.trim() ? numeric(value) : null;
      return typeof candidate === 'number' && applyBinary(operator || '=', candidate, number) === true;
    };
  }
  if (operator === '<' || operator === '>' || operator === '<=' || operator === '>=') {
    return (value) => typeof value === 'string' && applyBinary(operator, value, operand) === true;
  }
  const pattern = wildcard(foldText(operand));
  const matches = (value: Scalar) => (operand === '' ? value === null || value === '' : typeof value === 'string' && pattern.test(foldText(value)));
  return operator === '<>' ? (value) => !matches(value) : matches;
}

const statistics: Record<string, (numbers: number[]) => Scalar> = {
  SUM: (numbers) => numbers.reduce((total, number) => total + number, 0),
  PRODUCT: (numbers) => (numbers.length ? numbers.reduce((total, number) => total * number, 1) : 0),
  AVERAGE: (numbers) => (numbers.length ? numbers.reduce((total, number) => total + number, 0) / numbers.length : DIV0),
  MAX: (numbers) => (numbers.length ? Math.max(...numbers) : 0),
  MIN: (numbers) => (numbers.length ? Math.min(...numbers) : 0),
  COUNT: (numbers) => numbers.length,
  MEDIAN: (numbers) => {
    if (!numbers.length) return NUM;
    const sorted = numbers.toSorted((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  },
};

const CONDITIONAL: Record<string, keyof typeof statistics> = {
  SUMIFS: 'SUM',
  AVERAGEIFS: 'AVERAGE',
  MAXIFS: 'MAX',
  MINIFS: 'MIN',
};

const INFO_TESTS: Record<string, (value: Scalar) => boolean> = {
  ISERROR: isError,
  ISERR: (value) => isError(value) && value.code !== '#N/A',
  ISNA: (value) => isError(value) && value.code === '#N/A',
  ISBLANK: (value) => value === null,
  ISNUMBER: (value) => typeof value === 'number',
  ISTEXT: (value) => typeof value === 'string',
};

const TEXT_CASE: Record<string, (text: string) => string> = {
  UPPER: (text) => text.toUpperCase(),
  LOWER: (text) => text.toLowerCase(),
  PROPER: (text) => text.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase()),
  TRIM: (text) => text.trim().replace(/ {2,}/g, ' '),
};

const ROUNDING: Record<string, (value: number) => number> = {
  ROUND: (value) => Math.sign(value) * Math.round(Number(Math.abs(value).toPrecision(15))),
  ROUNDUP: (value) => Math.sign(value) * Math.ceil(Number(Math.abs(value).toPrecision(15))),
  ROUNDDOWN: (value) => Math.sign(value) * Math.floor(Number(Math.abs(value).toPrecision(15))),
};

export function evaluateFormula(root: FormulaNode, context: FormulaContext): FormulaValue {
  const evaluate = (node: FormulaNode): FormulaValue => {
    switch (node.type) {
      case 'value':
        return node.value;
      case 'omitted':
        return null;
      case 'range': {
        const sheet = node.sheet ?? context.sheet;
        if (node.single) return context.read(sheet, node.top, node.left);
        const extent = context.extent(sheet);
        const bottom = Math.max(node.top, Math.min(node.bottom, extent.rows - 1));
        const right = Math.max(node.left, Math.min(node.right, extent.columns - 1));
        return Array.from({ length: bottom - node.top + 1 }, (_, row) =>
          Array.from({ length: right - node.left + 1 }, (_unused, column) => context.read(sheet, node.top + row, node.left + column)));
      }
      case 'unary': {
        const apply = (value: Scalar): Scalar => {
          const number = numeric(value);
          if (isError(number)) return number;
          return node.operator === '%' ? number / 100 : node.operator === '-' ? -number : number;
        };
        const operand = evaluate(node.operand);
        if (node.operator === '+') return operand;
        return isMatrix(operand) ? operand.map((row) => row.map(apply)) : apply(operand);
      }
      case 'binary':
        return broadcast(evaluate(node.left), evaluate(node.right), (a, b) => applyBinary(node.operator, a, b));
      case 'call':
        return call(node.name, node.parameters);
    }
  };

  const single = (node: FormulaNode | undefined): Scalar => {
    if (!node) return null;
    const value = evaluate(node);
    if (!isMatrix(value)) return value;
    if (value.length === 1 && value[0].length === 1) return value[0][0];
    throw new UnsupportedFormula('array');
  };

  const numbersOf = (nodes: FormulaNode[]): number[] | FormulaError => {
    const numbers: number[] = [];
    for (const node of nodes) {
      const value = evaluate(node);
      const reference = node.type === 'range' || isMatrix(value);
      for (const cell of cells(value)) {
        if (isError(cell)) return cell;
        if (reference) {
          if (typeof cell === 'number') numbers.push(cell);
        } else {
          const number = numeric(cell);
          if (isError(number)) return number;
          numbers.push(number);
        }
      }
    }
    return numbers;
  };

  const span = (node: FormulaNode) => (node.type === 'range' ? `${node.bottom - node.top}x${node.right - node.left}` : null);

  const resized = (node: FormulaNode, like: FormulaNode): FormulaNode =>
    node.type === 'range' && node.single && like.type === 'range' ? { ...node, bottom: node.top + like.bottom - like.top, right: node.left + like.right - like.left, single: like.single } : node;

  const alignedCells = (nodes: FormulaNode[]): Scalar[][] => {
    const lists = nodes.map((node) => cells(evaluate(node)));
    const shape = span(nodes[0]);
    if (shape === null || nodes.some((node) => span(node) !== shape)) return lists;
    const size = Math.max(...lists.map((list) => list.length));
    return lists.map((list) => (list.length < size ? [...list, ...Array.from({ length: size - list.length }, () => null)] : list));
  };

  const selection = (pairs: FormulaNode[], ranges: Scalar[][], size: number): boolean[] => {
    const selected = Array.from({ length: size }, () => true);
    ranges.forEach((range, pair) => {
      if (range.length !== size) throw VALUE;
      const test = criterion(single(pairs[pair * 2 + 1]));
      range.forEach((cell, at) => {
        if (selected[at] && !test(cell)) selected[at] = false;
      });
    });
    return selected;
  };

  const testedRanges = (pairs: FormulaNode[]) => pairs.filter((_, index) => index % 2 === 0 && index + 1 < pairs.length);

  const matchIndex = (target: Scalar, list: Scalar[], mode: number): number => {
    if (mode === 0) {
      const pattern = typeof target === 'string' && /[*?~]/.test(target) ? wildcard(foldText(target)) : null;
      return list.findIndex((cell) => cell !== null && !isError(cell) && (pattern ? typeof cell === 'string' && pattern.test(foldText(cell)) : typeof cell === typeof target && compare(cell, target) === 0));
    }
    let found = -1;
    for (let index = 0; index < list.length; index += 1) {
      const cell = list[index];
      if (cell === null || typeof cell !== typeof target) continue;
      const order = compare(cell, target);
      if (mode > 0 ? order > 0 : order < 0) break;
      found = index;
    }
    return found;
  };

  const integer = (node: FormulaNode | undefined, fallback: number): number => {
    if (!node) return fallback;
    const value = numeric(single(node));
    if (isError(value)) throw value;
    return Math.trunc(value);
  };

  const textOf = (node: FormulaNode | undefined): string => {
    const value = single(node);
    if (isError(value)) throw value;
    return asText(value);
  };

  const truth = (value: Scalar): boolean => {
    if (isError(value)) throw value;
    if (typeof value === 'string') {
      if (/^(?:true|false)$/i.test(value)) return /^true$/i.test(value);
      throw VALUE;
    }
    return Boolean(value);
  };

  const run = (name: string, nodes: FormulaNode[]): FormulaValue => {
    if (statistics[name]) {
      const numbers = numbersOf(nodes);
      return isError(numbers) ? numbers : statistics[name](numbers);
    }
    if (CONDITIONAL[name]) {
      const pairs = nodes.slice(1);
      const [values, ...ranges] = alignedCells([nodes[0], ...testedRanges(pairs)]);
      const selected = selection(pairs, ranges, values.length);
      return statistics[CONDITIONAL[name]](values.filter((value, index): value is number => selected[index] && typeof value === 'number'));
    }
    if (TEXT_CASE[name]) return TEXT_CASE[name](textOf(nodes[0]));
    if (INFO_TESTS[name]) return INFO_TESTS[name](single(nodes[0]));
    if (ROUNDING[name]) {
      const value = numeric(single(nodes[0]));
      if (isError(value)) return value;
      const scale = 10 ** integer(nodes[1], 0);
      return ROUNDING[name](value * scale) / scale;
    }
    switch (name) {
      case 'TRUE':
      case 'FALSE':
        return name === 'TRUE';
      case 'NA':
        return NA;
      case 'IF': {
        if (truth(single(nodes[0]))) return nodes[1] ? evaluate(nodes[1]) ?? 0 : true;
        return nodes[2] ? evaluate(nodes[2]) ?? 0 : false;
      }
      case 'IFS':
        for (let index = 0; index + 1 < nodes.length; index += 2) if (truth(single(nodes[index]))) return evaluate(nodes[index + 1]);
        return NA;
      case 'SWITCH': {
        const target = single(nodes[0]);
        for (let index = 1; index + 1 < nodes.length; index += 2) if (compare(target, single(nodes[index])) === 0) return evaluate(nodes[index + 1]);
        return nodes.length % 2 === 0 ? evaluate(nodes[nodes.length - 1]) : NA;
      }
      case 'AND':
      case 'OR':
      case 'XOR': {
        const flags = nodes.flatMap((node) => cells(evaluate(node))).filter((value) => value !== null).map(truth);
        if (name === 'AND') return flags.every(Boolean);
        return name === 'OR' ? flags.some(Boolean) : flags.filter(Boolean).length % 2 === 1;
      }
      case 'NOT':
        return !truth(single(nodes[0]));
      case 'IFERROR':
      case 'IFNA': {
        const value = single(nodes[0]);
        return isError(value) && (name === 'IFERROR' || value.code === '#N/A') ? evaluate(nodes[1]) : value;
      }
      case 'LEFT':
        return textOf(nodes[0]).slice(0, Math.max(0, integer(nodes[1], 1)));
      case 'RIGHT': {
        const count = integer(nodes[1], 1);
        return count > 0 ? textOf(nodes[0]).slice(-count) : '';
      }
      case 'MID': {
        const start = integer(nodes[1], 1);
        return start < 1 ? VALUE : textOf(nodes[0]).slice(start - 1, start - 1 + Math.max(0, integer(nodes[2], 0)));
      }
      case 'LEN':
        return textOf(nodes[0]).length;
      case 'CONCAT':
      case 'CONCATENATE': {
        const parts = nodes.flatMap((node) => cells(evaluate(node)));
        return parts.find(isError) ?? parts.map(asText).join('');
      }
      case 'TEXTJOIN': {
        const separator = textOf(nodes[0]);
        const skipBlank = truth(single(nodes[1]));
        const parts = nodes.slice(2).flatMap((node) => cells(evaluate(node)));
        return parts.find(isError) ?? parts.map(asText).filter((part) => !skipBlank || part !== '').join(separator);
      }
      case 'EXACT':
        return textOf(nodes[0]) === textOf(nodes[1]);
      case 'VALUE':
      case 'NUMBERVALUE':
        return numeric(single(nodes[0]));
      case 'FIND':
      case 'SEARCH': {
        const fold = name === 'FIND' ? (text: string) => text : foldText;
        const index = fold(textOf(nodes[1])).indexOf(fold(textOf(nodes[0])), integer(nodes[2], 1) - 1);
        return index < 0 ? VALUE : index + 1;
      }
      case 'SUBSTITUTE':
        if (nodes.length > 3) throw new UnsupportedFormula(name);
        return textOf(nodes[1]) ? textOf(nodes[0]).replaceAll(textOf(nodes[1]), textOf(nodes[2])) : textOf(nodes[0]);
      case 'REPT':
        return textOf(nodes[0]).repeat(Math.max(0, integer(nodes[1], 0)));
      case 'ABS':
      case 'INT': {
        const value = numeric(single(nodes[0]));
        if (isError(value)) return value;
        return name === 'ABS' ? Math.abs(value) : Math.floor(value);
      }
      case 'TRUNC': {
        const value = numeric(single(nodes[0]));
        if (isError(value)) return value;
        const scale = 10 ** integer(nodes[1], 0);
        return ROUNDING.ROUNDDOWN(value * scale) / scale;
      }
      case 'MOD':
      case 'QUOTIENT':
      case 'POWER': {
        const value = numeric(single(nodes[0]));
        const other = numeric(single(nodes[1]));
        if (isError(value)) return value;
        if (isError(other)) return other;
        if (name === 'POWER') return value ** other;
        if (other === 0) return DIV0;
        return name === 'MOD' ? value - other * Math.floor(value / other) : Math.trunc(value / other);
      }
      case 'COUNTA':
        return nodes.flatMap((node) => cells(evaluate(node))).filter((value) => value !== null).length;
      case 'COUNTBLANK': {
        const [area] = nodes;
        const filled = cells(evaluate(area)).filter((value) => value !== null && value !== '').length;
        const size = area.type === 'range' ? (area.bottom - area.top + 1) * (area.right - area.left + 1) : cells(evaluate(area)).length;
        return size - filled;
      }
      case 'COUNTIF':
      case 'COUNTIFS': {
        const ranges = alignedCells(testedRanges(nodes));
        return selection(nodes, ranges, ranges[0].length).filter(Boolean).length;
      }
      case 'SUMIF':
      case 'AVERAGEIF': {
        const test = criterion(single(nodes[1]));
        const target = nodes[2] && nodes[2].type !== 'omitted' ? resized(nodes[2], nodes[0]) : nodes[0];
        const [tested, values] = alignedCells([nodes[0], target]);
        if (values.length !== tested.length) throw new UnsupportedFormula(name);
        const chosen = tested.map((value, index) => (test(value) ? values[index] : null)).filter((value): value is number => typeof value === 'number');
        return statistics[name === 'SUMIF' ? 'SUM' : 'AVERAGE'](chosen);
      }
      case 'SUMPRODUCT': {
        const columns = alignedCells(nodes);
        if (columns.some((column) => column.length !== columns[0].length)) return VALUE;
        const failed = columns.flat().find(isError);
        if (failed) return failed;
        return columns[0].reduce<number>((total, _, index) => total + columns.reduce((product, column) => product * (typeof column[index] === 'number' ? (column[index] as number) : 0), 1), 0);
      }
      case 'SUBTOTAL': {
        const kind = ({ 1: 'AVERAGE', 2: 'COUNT', 4: 'MAX', 5: 'MIN', 6: 'PRODUCT', 9: 'SUM' } as Record<number, string>)[integer(nodes[0], 0) % 100];
        if (!kind) throw new UnsupportedFormula(name);
        return run(kind, nodes.slice(1));
      }
      case 'LARGE':
      case 'SMALL': {
        const numbers = numbersOf([nodes[0]]);
        if (isError(numbers)) return numbers;
        const sorted = numbers.toSorted((a, b) => (name === 'LARGE' ? b - a : a - b));
        return sorted[integer(nodes[1], 1) - 1] ?? NUM;
      }
      case 'RANK':
      case 'RANK.EQ': {
        const value = numeric(single(nodes[0]));
        const numbers = numbersOf([nodes[1]]);
        if (isError(value)) return value;
        if (isError(numbers)) return numbers;
        if (!numbers.some((number) => compare(number, value) === 0)) return NA;
        const ascending = integer(nodes[2], 0) !== 0;
        return 1 + numbers.filter((number) => (ascending ? compare(number, value) < 0 : compare(number, value) > 0)).length;
      }
      case 'ROW':
      case 'COLUMN':
        if (nodes[0]?.type !== 'range') throw new UnsupportedFormula(name);
        return (name === 'ROW' ? nodes[0].top : nodes[0].left) + 1;
      case 'ROWS':
      case 'COLUMNS':
        if (nodes[0]?.type !== 'range') throw new UnsupportedFormula(name);
        return name === 'ROWS' ? nodes[0].bottom - nodes[0].top + 1 : nodes[0].right - nodes[0].left + 1;
      case 'MATCH':
      case 'XMATCH': {
        const target = single(nodes[0]);
        if (isError(target)) return target;
        const mode = integer(nodes[2], name === 'MATCH' ? 1 : 0);
        if (name === 'XMATCH' && (mode !== 0 || nodes.length > 3)) throw new UnsupportedFormula(name);
        const index = matchIndex(target, cells(evaluate(nodes[1])), mode);
        return index < 0 ? NA : index + 1;
      }
      case 'INDEX': {
        const table = evaluate(nodes[0]);
        const matrix = isMatrix(table) ? table : [[table]];
        const first = integer(nodes[1], 0);
        const flat = matrix.length === 1 && nodes.length < 3;
        const row = flat ? 1 : first;
        const column = flat ? first : integer(nodes[2], matrix[0].length === 1 ? 1 : 0);
        if (row < 0 || column < 0 || row > matrix.length || column > matrix[0].length) return REF;
        if (row === 0 && column === 0) return matrix;
        if (row === 0) return matrix.map((line) => [line[column - 1]]);
        return column === 0 ? [matrix[row - 1]] : matrix[row - 1][column - 1];
      }
      case 'VLOOKUP':
      case 'HLOOKUP': {
        const target = single(nodes[0]);
        if (isError(target)) return target;
        const table = evaluate(nodes[1]);
        if (!isMatrix(table)) throw new UnsupportedFormula(name);
        const vertical = name === 'VLOOKUP';
        const keys = vertical ? table.map((row) => row[0]) : table[0];
        const offset = integer(nodes[2], 1);
        if (offset < 1) return VALUE;
        if (offset > (vertical ? table[0].length : table.length)) return REF;
        const approximate = !nodes[3] || (nodes[3].type !== 'omitted' && truth(single(nodes[3])));
        const index = matchIndex(target, keys, approximate ? 1 : 0);
        if (index < 0) return NA;
        return vertical ? table[index][offset - 1] : table[offset - 1][index];
      }
      case 'XLOOKUP': {
        const target = single(nodes[0]);
        if (isError(target)) return target;
        const mode = nodes[4] && nodes[4].type !== 'omitted' ? integer(nodes[4], 0) : 0;
        const direction = nodes[5] && nodes[5].type !== 'omitted' ? integer(nodes[5], 1) : 1;
        if (mode !== 0 || direction !== 1) throw new UnsupportedFormula(name);
        const [keys, results] = alignedCells([nodes[1], nodes[2]]);
        if (keys.length !== results.length) return VALUE;
        const index = matchIndex(typeof target === 'string' ? target.replace(/[*?~]/g, '~$&') : target, keys, 0);
        if (index >= 0) return results[index];
        return nodes[3] && nodes[3].type !== 'omitted' ? evaluate(nodes[3]) : NA;
      }
      default:
        throw new UnsupportedFormula(name);
    }
  };

  const call = (name: string, nodes: FormulaNode[]): FormulaValue => {
    try {
      return run(name, nodes);
    } catch (error) {
      if (isError(error)) return error;
      throw error;
    }
  };

  return evaluate(root);
}
