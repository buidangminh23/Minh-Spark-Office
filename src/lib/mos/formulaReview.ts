import type { SheetContent } from '../storage';
import type { CellValue, SheetData, WorkbookData } from '../sheetTypes';
import { columnNumber, offsetFormula, tokenizeFormula } from '../xlsxFormula';
import { cellAt, findSheet, primarySheet } from './excelHelpers';
import {
  evaluateFormula,
  FormulaError,
  functionName,
  parseFormula,
  UnsupportedFormula,
  visitFormula,
  type FormulaContext,
  type FormulaNode,
  type FormulaValue,
  type Scalar,
} from './formulaEngine';
import type { MosTaskCheckResult } from './types';

export interface FormulaGoal {
  at: string;
  formula: string | readonly string[];
  uses?: readonly string[];
  avoid?: readonly string[];
  exactCase?: boolean;
}

export interface FormulaReview {
  total: number;
  matched: number;
  wrong: string[];
  passed: boolean;
}

type Position = { row: number; column: number };
type Overrides = Map<string, Scalar>;

const RANDOM_ROUNDS = 24;
const MAX_THRESHOLDS = 8;
const HUGE = 1_000_000_000_000;
const UNKNOWN_TEXT = 'ZZ-99';
const NEAR_LIMIT = [-1, -0.5, -0.001, 0, 1];

function positions(area: string): Position[] {
  const [first, last = first] = area.split(':').map((part) => {
    const [, letters, digits] = /^([A-Z]+)(\d+)$/.exec(part)!;
    return { row: Number(digits) - 1, column: columnNumber(letters) };
  });
  const out: Position[] = [];
  for (let row = first.row; row <= last.row; row += 1) for (let column = first.column; column <= last.column; column += 1) out.push({ row, column });
  return out;
}

const address = ({ row, column }: Position) => `${String.fromCharCode(65 + column)}${row + 1}`;
const cellKey = (sheet: string, row: number, column: number) => `${sheet.toLowerCase()}!${row},${column}`;

export function resolveSharedFormulas(content: SheetContent): SheetContent {
  const { workbook } = content;
  let changed = false;
  const sheets: WorkbookData['sheets'] = {};
  for (const [id, sheet] of Object.entries(workbook.sheets)) {
    const masters = new Map<string, Position & { formula: string }>();
    const shared: Array<Position & { cell: CellValue }> = [];
    for (const [row, columns] of Object.entries(sheet.cellData ?? {})) {
      for (const [column, cell] of Object.entries(columns ?? {})) {
        if (!cell?.si) continue;
        if (cell.f) masters.set(cell.si, { row: Number(row), column: Number(column), formula: cell.f });
        else shared.push({ row: Number(row), column: Number(column), cell });
      }
    }
    const resolved = shared.filter(({ cell }) => masters.has(cell.si!));
    if (!resolved.length) {
      sheets[id] = sheet;
      continue;
    }
    changed = true;
    const cellData = { ...sheet.cellData };
    for (const row of new Set(resolved.map((item) => item.row))) cellData[row] = { ...cellData[row] };
    for (const { row, column, cell } of resolved) {
      const master = masters.get(cell.si!)!;
      cellData[row][column] = { ...cell, f: offsetFormula(master.formula, row - master.row, column - master.column) };
    }
    sheets[id] = { ...sheet, cellData };
  }
  return changed ? { ...content, workbook: { ...workbook, sheets } } : content;
}

const strictTokens = (formula: string) => tokenizeFormula(formula.trim().replace(/^=/, ''))
  .filter((token) => token.kind !== 'space')
  .map((token) => {
    if (token.kind === 'text') return token.text;
    if (token.kind === 'func') return functionName(token.text);
    return token.text === ';' ? ',' : token.text.replaceAll('$', '').toUpperCase();
  })
  .join('\u0001');

const calledFunctions = (formula: string) => new Set(tokenizeFormula(formula).filter((token) => token.kind === 'func').map((token) => functionName(token.text)));

const usesRequired = (formula: string, { uses, avoid }: FormulaGoal) => {
  const called = calledFunctions(formula);
  if (avoid?.some((name) => called.has(name))) return false;
  return !uses?.length || uses.some((group) => group.split('+').every((name) => called.has(name)));
};

function sameResult(actual: FormulaValue, expected: FormulaValue, exactCase: boolean): boolean {
  if (Array.isArray(actual) || Array.isArray(expected) || actual instanceof FormulaError) return false;
  const left = actual ?? 0;
  const right = expected ?? 0;
  if (typeof left === 'number' && typeof right === 'number') return Math.abs(left - right) <= 1e-9 * Math.max(1, Math.abs(left), Math.abs(right));
  if (typeof left === 'string' && typeof right === 'string') {
    const fold = (text: string) => (exactCase ? text.normalize('NFC') : text.normalize('NFC').toLowerCase());
    return fold(left) === fold(right);
  }
  return left === right || (left === '' && expected === null) || (right === '' && actual === null);
}

function scalarOf(cell: CellValue | undefined): Scalar {
  const value = cell?.v;
  if (value === undefined || value === null || value === '') return null;
  if (cell?.t === 3) return Boolean(value);
  if (typeof value === 'string' && cell?.t === 2 && Number.isFinite(Number(value))) return Number(value);
  return value;
}

class Workspace {
  readonly sheets = new Map<string, SheetData>();
  readonly extents = new Map<string, { rows: number; columns: number }>();
  readonly parsed = new Map<string, FormulaNode>();
  readonly model = new Map<string, string>();
  readonly target: string;

  constructor(workbook: WorkbookData, target: SheetData, model: readonly FormulaGoal[]) {
    this.target = target.name;
    for (const id of workbook.sheetOrder) if (workbook.sheets[id]) this.sheets.set(workbook.sheets[id].name.toLowerCase(), workbook.sheets[id]);
    for (const goal of model) {
      const area = positions(goal.at);
      const formula = typeof goal.formula === 'string' ? goal.formula : goal.formula[0];
      for (const at of area) this.model.set(cellKey(this.target, at.row, at.column), offsetFormula(formula, at.row - area[0].row, at.column - area[0].column));
    }
  }

  parse(formula: string): FormulaNode {
    let node = this.parsed.get(formula);
    if (!node) {
      node = parseFormula(formula);
      this.parsed.set(formula, node);
    }
    return node;
  }

  formulaAt(sheet: string, row: number, column: number): string | undefined {
    return this.model.get(cellKey(sheet, row, column)) ?? cellAt(this.sheets.get(sheet.toLowerCase()), row, column)?.f;
  }

  extent(sheet: string) {
    const name = sheet.toLowerCase();
    let extent = this.extents.get(name);
    if (!extent) {
      extent = { rows: 1, columns: 1 };
      for (const [row, columns] of Object.entries(this.sheets.get(name)?.cellData ?? {})) {
        for (const column of Object.keys(columns ?? {})) {
          extent.rows = Math.max(extent.rows, Number(row) + 1);
          extent.columns = Math.max(extent.columns, Number(column) + 1);
        }
      }
      this.extents.set(name, extent);
    }
    return extent;
  }

  run(formula: string | FormulaNode, origin: string, overrides: Overrides): FormulaValue {
    const cache = new Map<string, Scalar>();
    const active = new Set<string>([origin]);
    const evaluate = (source: string | FormulaNode, sheet: string): FormulaValue => evaluateFormula(typeof source === 'string' ? this.parse(source) : source, context(sheet));
    const context = (sheet: string): FormulaContext => ({
      sheet,
      extent: (name) => this.extent(name),
      read: (name, row, column) => {
        const key = cellKey(name, row, column);
        const known = cache.get(key);
        if (known !== undefined) return known;
        const data = this.sheets.get(name.toLowerCase());
        if (!data || active.has(key)) return new FormulaError('#REF!');
        const own = this.formulaAt(name, row, column);
        let value: Scalar;
        if (own) {
          active.add(key);
          const result = evaluate(own, name);
          active.delete(key);
          value = Array.isArray(result) ? result[0]?.[0] ?? null : result;
        } else {
          value = overrides.has(key) ? overrides.get(key)! : scalarOf(cellAt(data, row, column));
        }
        cache.set(key, value);
        return value;
      },
    });
    return evaluate(formula, this.target);
  }

  inputs(formula: string): Array<{ key: string; column: string; row: number; value: Scalar }> {
    const found = new Map<string, { key: string; column: string; row: number; value: Scalar }>();
    const seen = new Set<string>();
    const walk = (source: string, sheet: string) => visitFormula(this.parse(source), (node) => {
      if (node.type !== 'range') return;
      const name = node.sheet ?? sheet;
      const extent = this.extent(name);
      for (let row = node.top; row <= Math.min(node.bottom, extent.rows - 1); row += 1) {
        for (let column = node.left; column <= Math.min(node.right, extent.columns - 1); column += 1) {
          const key = cellKey(name, row, column);
          if (seen.has(key)) continue;
          seen.add(key);
          const own = this.formulaAt(name, row, column);
          if (own) walk(own, name);
          else found.set(key, { key, column: `${name.toLowerCase()}!${column}`, row, value: scalarOf(cellAt(this.sheets.get(name.toLowerCase()), row, column)) });
        }
      }
    });
    walk(formula, this.target);
    return [...found.values()];
  }
}

function literals(nodes: readonly FormulaNode[]) {
  const numbers = new Set<number>();
  const texts = new Set<string>();
  for (const root of nodes) {
    visitFormula(root, (node) => {
      if (node.type !== 'value') return;
      if (typeof node.value === 'number') numbers.add(node.value);
      if (typeof node.value !== 'string') return;
      const [, operand] = /^(?:<>|<=|>=|=|<|>)?([\s\S]*)$/.exec(node.value)!;
      if (operand.trim() && Number.isFinite(Number(operand))) numbers.add(Number(operand));
      else if (operand.trim()) texts.add(operand);
    });
  }
  return { numbers: [...numbers].toSorted((a, b) => b - a).slice(0, MAX_THRESHOLDS), texts: [...texts] };
}

function randomSource(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296) * limit);
  };
}

const isCode = (text: string) => /[\d\-_/.]/.test(text) && !/\s/.test(text);
const codeShape = (text: string) => text.replace(/\p{L}/gu, 'Z').replace(/\d/g, '9');

function unseenTexts(known: readonly string[], candidates: readonly string[]): string[] {
  const words = candidates.filter((text) => /[\p{L}\p{N}]/u.test(text));
  if (!known.some(isCode)) return [...words, UNKNOWN_TEXT];
  const shapes = [...new Set(known.map(codeShape))];
  return [...words.filter((text) => shapes.includes(codeShape(text))), ...shapes];
}

function scenarios(workspace: Workspace, reference: string, actual: string): Overrides[] {
  const inputs = workspace.inputs(reference);
  const modelNodes = [...new Set(inputs.length ? [reference, actual, ...workspace.model.values()] : [reference, actual])].map((formula) => workspace.parse(formula));
  const { numbers, texts } = literals(modelNodes);
  const numericInputs = inputs.filter((input) => typeof input.value === 'number');
  const textInputs = inputs.filter((input) => typeof input.value === 'string');
  const columns = [...new Set(numericInputs.map((input) => input.column))];
  const out: Overrides[] = [new Map()];

  for (const limit of numbers) {
    const step = Number.isInteger(limit) ? 1 : 0.1;
    for (const column of columns) {
      for (const others of ['same', 0, 1, HUGE] as const) {
        for (let turn = 0; turn < NEAR_LIMIT.length; turn += 1) {
          const overrides: Overrides = new Map();
          for (const input of numericInputs) {
            const near = limit + NEAR_LIMIT[(input.row + turn) % NEAR_LIMIT.length] * step;
            overrides.set(input.key, input.column === column || others === 'same' ? near : others);
          }
          out.push(overrides);
        }
      }
    }
  }

  const random = randomSource(20_260_102);
  const originals = numericInputs.map((input) => input.value as number);
  const pool = [...originals, ...numbers.flatMap((limit) => [limit - 1, limit - 0.5, limit, limit + 1]), 0, 1, 7];
  const spike = Math.max(1, ...originals.map(Math.abs)) * 10;
  for (const input of numericInputs) for (const value of [spike, 0]) out.push(new Map([[input.key, value]]));
  const textPools = new Map<string, string[]>();
  for (const input of textInputs) textPools.set(input.column, [...(textPools.get(input.column) ?? []), input.value as string]);
  const emptiesMatter = [...calledFunctions(reference)].some((name) => name === 'COUNTA' || name === 'COUNTBLANK' || name === 'TEXTJOIN');
  for (let round = 0; round < RANDOM_ROUNDS; round += 1) {
    const overrides: Overrides = new Map();
    for (const input of numericInputs) overrides.set(input.key, round % 2 ? pool[random(pool.length)] : originals[random(originals.length)] + random(9));
    for (const input of textInputs) {
      const choices = round % 3 === 2 ? [...textPools.get(input.column)!, ...unseenTexts(textPools.get(input.column)!, texts)] : textPools.get(input.column)!;
      overrides.set(input.key, choices[random(choices.length)]);
    }
    if (emptiesMatter) for (const input of inputs) if (random(3) === 0) overrides.set(input.key, null);
    out.push(overrides);
  }
  return out;
}

const criteriaOf = ({ name, parameters }: { name: string; parameters: FormulaNode[] }): number[] => {
  if (name === 'SUMIF' || name === 'AVERAGEIF' || name === 'COUNTIF') return [1];
  const first = name === 'COUNTIFS' ? 1 : /^(?:SUM|AVERAGE|MAX|MIN)IFS$/.test(name) ? 2 : parameters.length;
  return parameters.flatMap((_, index) => (index >= first && (index - first) % 2 === 0 ? [index] : []));
};

function bindCriteria(workspace: Workspace, actual: FormulaNode, reference: FormulaNode): FormulaNode {
  const named = new Set<string>();
  visitFormula(reference, (node) => {
    if (node.type !== 'call') return;
    for (const index of criteriaOf(node)) {
      const criterion = node.parameters[index];
      if (criterion?.type === 'value' && typeof criterion.value === 'string') named.add(criterion.value.toLowerCase());
    }
  });
  const criterionText = (node: FormulaNode): string | null => {
    if (node.type !== 'range' || !node.single) return null;
    const sheet = node.sheet ?? workspace.target;
    if (workspace.formulaAt(sheet, node.top, node.left)) return null;
    const value = scalarOf(cellAt(workspace.sheets.get(sheet.toLowerCase()), node.top, node.left));
    return typeof value === 'string' && named.has(value.toLowerCase()) ? value : null;
  };
  const bind = (node: FormulaNode): FormulaNode => {
    if (node.type === 'unary') return { ...node, operand: bind(node.operand) };
    if (node.type === 'binary') return { ...node, left: bind(node.left), right: bind(node.right) };
    if (node.type !== 'call') return node;
    const criteria = criteriaOf(node);
    return { ...node, parameters: node.parameters.map((parameter, index) => {
      const value = criteria.includes(index) ? criterionText(parameter) : null;
      return value === null ? bind(parameter) : { type: 'value', value };
    }) };
  };
  return named.size ? bind(actual) : actual;
}

function matchesReference(workspace: Workspace, actual: string, reference: string, origin: string, exactCase: boolean): boolean {
  if (strictTokens(actual) === strictTokens(reference)) return true;
  try {
    let compared = 0;
    const answer = bindCriteria(workspace, workspace.parse(actual), workspace.parse(reference));
    for (const overrides of scenarios(workspace, reference, actual)) {
      const expected = workspace.run(reference, origin, overrides);
      if (expected instanceof FormulaError) continue;
      if (!sameResult(workspace.run(answer, origin, overrides), expected, exactCase)) return false;
      compared += 1;
    }
    return compared > 0;
  } catch (error) {
    if (error instanceof UnsupportedFormula) return false;
    throw error;
  }
}

export function reviewFormulas(
  content: SheetContent,
  sheet: SheetData | undefined,
  goals: readonly FormulaGoal[],
  model: readonly FormulaGoal[] = [],
): FormulaReview {
  const wrong: string[] = [];
  let total = 0;
  const workspace = sheet ? new Workspace(content.workbook, sheet, model) : null;
  for (const goal of goals) {
    const area = positions(goal.at);
    const references = typeof goal.formula === 'string' ? [goal.formula] : goal.formula;
    for (const at of area) {
      total += 1;
      const actual = cellAt(sheet, at.row, at.column)?.f;
      const accepted = Boolean(workspace && actual && usesRequired(actual, goal) && references.some((reference) =>
        matchesReference(workspace, actual, offsetFormula(reference, at.row - area[0].row, at.column - area[0].column), cellKey(sheet!.name, at.row, at.column), goal.exactCase ?? false)));
      if (!accepted) wrong.push(address(at));
    }
  }
  return { total, matched: total - wrong.length, wrong, passed: wrong.length === 0 };
}

export function formulaCheck(options: {
  sheet?: string;
  goals: readonly FormulaGoal[];
  model?: readonly FormulaGoal[];
  done: string;
}): (content: SheetContent) => MosTaskCheckResult {
  return (content) => {
    const sheet = (options.sheet ? findSheet(content.workbook, options.sheet) : undefined) ?? primarySheet(content.workbook);
    const review = reviewFormulas(content, sheet, options.goals, options.model);
    if (review.passed) return { passed: true, detail: options.done };
    const cells = review.wrong.join(', ');
    return {
      passed: false,
      detail: `Mới đúng ${review.matched}/${review.total} ô công thức. Cần xem lại: ${cells}.`,
      detailEn: `${review.matched} of ${review.total} formula cells are correct. Check again: ${cells}.`,
    };
  };
}

export const groupedThousands = (pattern: string | undefined, decimals = true) => {
  const section = (pattern ?? '').split(';')[0].replace(/"[^"]*"|\\./g, '');
  return /[#0],[#0]{2}[#0]/.test(section) && !section.includes('%') && (decimals || !/\.[0#?]/.test(section));
};
