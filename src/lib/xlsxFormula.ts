export type FormulaToken = { kind: 'ref' | 'name' | 'func' | 'text' | 'space' | 'bracket' | 'op'; text: string; prefix?: string };
type Cell = { row: number; column: number; rowFixed: boolean; columnFixed: boolean };

export const MAX_SHEET_ROW = 1_048_575;
export const MAX_SHEET_COLUMN = 16_383;

const SHEET_PREFIX = String.raw`(?:'(?:[^']|'')+'|(?:\[[^\[\]]+\])?[\p{L}_][\p{L}\p{N}_.]*(?::[\p{L}_][\p{L}\p{N}_.]*)?)!`;
const CELL = String.raw`\$?[A-Za-z]{1,3}\$?\d{1,7}(?![\p{L}\p{N}_.(!])`;
const TOKEN = new RegExp([
  String.raw`(?<text>"(?:[^"]|"")*"|#(?:N/A|[A-Z][A-Z0-9/_]*[!?]))`,
  String.raw`(?<ref>(?<prefix>${SHEET_PREFIX})?(?:${CELL}(?:\s*:\s*${CELL})?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}(?![\p{L}\p{N}_.(!])|\$?\d{1,7}:\$?\d{1,7}(?![\p{L}\p{N}_.(!])))`,
  String.raw`(?<name>(?:${SHEET_PREFIX})?[\p{L}_\\][\p{L}\p{N}_.\\?]*)`,
  String.raw`(?<number>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)`,
  String.raw`(?<space>\s+)`,
  String.raw`(?<op><>|<=|>=|[\s\S])`,
].join('|'), 'uy');

function bracketEnd(formula: string, from: number) {
  let depth = 0;
  for (let index = from; index < formula.length; index += 1) {
    if (formula[index] === "'") index += 1;
    else if (formula[index] === '[') depth += 1;
    else if (formula[index] === ']' && (depth -= 1) === 0) return index + 1;
  }
  return formula.length;
}

export function tokenizeFormula(formula: string): FormulaToken[] {
  const tokens: FormulaToken[] = [];
  let position = 0;
  while (position < formula.length) {
    TOKEN.lastIndex = position;
    const groups = TOKEN.exec(formula)?.groups;
    if (!groups) break;
    if (groups.op === '[') {
      const end = bracketEnd(formula, position);
      tokens.push({ kind: 'bracket', text: formula.slice(position, end) });
      position = end;
      continue;
    }
    if (groups.ref) tokens.push({ kind: 'ref', text: groups.ref, prefix: groups.prefix ?? '' });
    else if (groups.name) tokens.push({ kind: formula[position + groups.name.length] === '(' ? 'func' : 'name', text: groups.name });
    else if (groups.space) tokens.push({ kind: 'space', text: groups.space });
    else if (groups.op) tokens.push({ kind: 'op', text: groups.op });
    else tokens.push({ kind: 'text', text: groups.text ?? groups.number });
    position = TOKEN.lastIndex;
  }
  return tokens;
}

export const joinFormula = (tokens: readonly FormulaToken[]) => tokens.map((token) => token.text).join('');

export const columnNumber = (letters: string) => [...letters.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;

export function columnName(index: number) {
  let name = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) name = String.fromCharCode(65 + ((value - 1) % 26)) + name;
  return name;
}

export type ReferenceArea = { kind: 'cell' | 'columns' | 'rows'; start: Cell; end: Cell; single: boolean };

export function parseArea(body: string): ReferenceArea | null {
  const [first, last = first] = body.split(':').map((part) => part.trim());
  const parts = [first, last].map((part) => /^(\$?)([A-Za-z]{0,3})(\$?)(\d{0,7})$/.exec(part));
  if (!parts[0] || !parts[1]) return null;
  const kind = parts[0][2] && parts[0][4] ? 'cell' : parts[0][2] ? 'columns' : parts[0][4] ? 'rows' : null;
  if (!kind) return null;
  const corner = (part: RegExpExecArray, end: boolean): Cell => ({
    column: kind === 'rows' ? (end ? MAX_SHEET_COLUMN : 0) : columnNumber(part[2]),
    row: kind === 'columns' ? (end ? MAX_SHEET_ROW : 0) : Number(part[4]) - 1,
    columnFixed: kind === 'rows' || part[1] === '$',
    rowFixed: kind === 'columns' || (kind === 'rows' ? part[1] === '$' || part[3] === '$' : part[3] === '$'),
  });
  const area = { kind, start: corner(parts[0], false), end: corner(parts[1], true), single: !body.includes(':') } as ReferenceArea;
  const inside = [area.start, area.end].every((cell) => cell.row >= 0 && cell.row <= MAX_SHEET_ROW && cell.column >= 0 && cell.column <= MAX_SHEET_COLUMN);
  return inside ? area : null;
}

export function formatArea(area: ReferenceArea) {
  const corner = (cell: Cell) => (area.kind === 'rows' ? '' : `${cell.columnFixed ? '$' : ''}${columnName(cell.column)}`)
    + (area.kind === 'columns' ? '' : `${cell.rowFixed ? '$' : ''}${cell.row + 1}`);
  return area.single ? corner(area.start) : `${corner(area.start)}:${corner(area.end)}`;
}

export function offsetFormula(formula: string, rows: number, columns: number) {
  if (!rows && !columns) return formula;
  const tokens = tokenizeFormula(formula);
  for (const token of tokens) {
    if (token.kind !== 'ref') continue;
    const area = parseArea(token.text.slice(token.prefix!.length));
    if (!area) continue;
    for (const cell of [area.start, area.end]) {
      if (!cell.rowFixed) cell.row += rows;
      if (!cell.columnFixed) cell.column += columns;
    }
    const valid = [area.start, area.end].every((cell) => cell.row >= 0 && cell.row <= MAX_SHEET_ROW && cell.column >= 0 && cell.column <= MAX_SHEET_COLUMN);
    token.text = token.prefix + (valid ? formatArea(area) : '#REF!');
  }
  return joinFormula(tokens);
}

const words = (text: string) => new Set(text.trim().split(/\s+/));

const FUTURE_FUNCTIONS = words(`
  ACOT ACOTH AGGREGATE ANCHORARRAY ARABIC ARRAYTOTEXT BASE BETA.DIST BETA.INV BINOM.DIST BINOM.DIST.RANGE BINOM.INV BITAND BITLSHIFT BITOR BITRSHIFT BITXOR
  BYCOL BYROW CEILING.MATH CEILING.PRECISE CHISQ.DIST CHISQ.DIST.RT CHISQ.INV CHISQ.INV.RT CHISQ.TEST CHOOSECOLS CHOOSEROWS COMBINA CONCAT CONFIDENCE.NORM
  CONFIDENCE.T COT COTH COVARIANCE.P COVARIANCE.S CSC CSCH DAYS DECIMAL DROP ENCODEURL ERF.PRECISE ERFC.PRECISE EXPAND EXPON.DIST F.DIST F.DIST.RT F.INV
  F.INV.RT F.TEST FILTER FILTERXML FLOOR.MATH FLOOR.PRECISE FORECAST.ETS FORECAST.ETS.CONFINT FORECAST.ETS.SEASONALITY FORECAST.ETS.STAT FORECAST.LINEAR
  FORMULATEXT GAMMA GAMMA.DIST GAMMA.INV GAMMALN.PRECISE GAUSS GROUPBY HSTACK HYPGEOM.DIST IFNA IFS IMAGE IMCOSH IMCOT IMCSC IMCSCH IMSEC IMSECH IMSINH
  IMTAN ISFORMULA ISOMITTED ISOWEEKNUM LAMBDA LET LOGNORM.DIST LOGNORM.INV MAKEARRAY MAP MAXIFS MINIFS MODE.MULT MODE.SNGL MUNIT NEGBINOM.DIST NORM.DIST
  NORM.INV NORM.S.DIST NORM.S.INV NUMBERVALUE PDURATION PERCENTILE.EXC PERCENTILE.INC PERCENTOF PERCENTRANK.EXC PERCENTRANK.INC PERMUTATIONA PHI PIVOTBY
  POISSON.DIST QUARTILE.EXC QUARTILE.INC RANDARRAY RANK.AVG RANK.EQ REDUCE REGEXEXTRACT REGEXREPLACE REGEXTEST RRI SCAN SEC SECH SEQUENCE SHEET SHEETS SINGLE
  SKEW.P SORT SORTBY STDEV.P STDEV.S SWITCH T.DIST T.DIST.2T T.DIST.RT T.INV T.INV.2T T.TEST TAKE TEXTAFTER TEXTBEFORE TEXTJOIN TEXTSPLIT TOCOL TOROW
  TRIMRANGE UNICHAR UNICODE UNIQUE VALUETOTEXT VAR.P VAR.S VSTACK WEBSERVICE WEIBULL.DIST WRAPCOLS WRAPROWS XLOOKUP XMATCH XOR Z.TEST`);
const WORKSHEET_FUTURE_FUNCTIONS = words('FILTER SORT');
const ARRAY_FUNCTIONS = words(`
  BYCOL BYROW CHOOSECOLS CHOOSEROWS DROP EXPAND FILTER FILTERXML FREQUENCY GROUPBY GROWTH HSTACK LINEST LOGEST MAKEARRAY MAP MINVERSE MMULT MODE.MULT MUNIT
  PIVOTBY RANDARRAY REDUCE REGEXEXTRACT SCAN SEQUENCE SORT SORTBY TAKE TEXTSPLIT TOCOL TOROW TRANSPOSE TREND TRIMRANGE UNIQUE VSTACK WRAPCOLS WRAPROWS`);
const RANGE_FUNCTIONS = words(`
  AGGREGATE AND AREAS ARRAYTOTEXT AVEDEV AVERAGE AVERAGEA AVERAGEIF AVERAGEIFS CELL CHISQ.TEST CHITEST CONCAT CORREL COUNT COUNTA COUNTBLANK COUNTIF COUNTIFS
  COVAR COVARIANCE.P COVARIANCE.S DAVERAGE DCOUNT DCOUNTA DEVSQ DGET DMAX DMIN DPRODUCT DSTDEV DSTDEVP DSUM DVAR DVARP F.TEST FORECAST FORECAST.ETS
  FORECAST.ETS.CONFINT FORECAST.ETS.SEASONALITY FORECAST.ETS.STAT FORECAST.LINEAR FTEST FVSCHEDULE GCD GEOMEAN GETPIVOTDATA HARMEAN HLOOKUP INDEX INTERCEPT IRR
  ISREF KURT LARGE LCM LOOKUP MATCH MAX MAXA MAXIFS MDETERM MEDIAN MIN MINA MINIFS MIRR MODE MODE.SNGL MULTINOMIAL NETWORKDAYS NETWORKDAYS.INTL NPV OFFSET OR
  PEARSON PERCENTILE PERCENTILE.EXC PERCENTILE.INC PERCENTOF PERCENTRANK PERCENTRANK.EXC PERCENTRANK.INC PROB PRODUCT QUARTILE QUARTILE.EXC QUARTILE.INC RANK
  RANK.AVG RANK.EQ ROWS COLUMNS RSQ SERIESSUM SHEET SINGLE SKEW SKEW.P SLOPE SMALL STDEV STDEV.P STDEV.S STDEVA STDEVP STDEVPA STEYX SUBTOTAL SUM SUMIF SUMIFS
  SUMPRODUCT SUMSQ SUMX2MY2 SUMX2PY2 SUMXMY2 T.TEST TEXTJOIN TRIMMEAN TTEST VAR VAR.P VAR.S VARA VARP VARPA VLOOKUP WORKDAY WORKDAY.INTL XIRR XLOOKUP XMATCH
  XNPV XOR Z.TEST ZTEST`);
const HIGHER_ORDER_FUNCTIONS = words('BYCOL BYROW GROUPBY MAKEARRAY MAP PIVOTBY REDUCE SCAN');
const REDUCERS = words('ARRAYTOTEXT AVERAGE CONCAT COUNT COUNTA MAX MEDIAN MIN MODE.SNGL PERCENTOF PRODUCT STDEV.P STDEV.S SUM VAR.P VAR.S');

const STORAGE_PREFIX = /^(?:_xlfn\.|_xlws\.|_xlpm\.|_xleta\.)+/i;
const HAS_STORAGE_PREFIX = /_xl(?:fn|ws|pm|eta)\./i;

const NATIVE_ARRAY_FUNCTIONS = words('AGGREGATE FREQUENCY INDEX LOOKUP MDETERM MINVERSE MMULT SUMPRODUCT');
const operator = (text: string): FormulaToken => ({ kind: 'op', text });

function takesScalar(name: string, argument: number) {
  if (/^(?:VLOOKUP|HLOOKUP|MATCH|XLOOKUP|XMATCH)$/.test(name)) return argument === 0;
  if (/^(?:SUMIF|COUNTIF|AVERAGEIF|SMALL|LARGE)$/.test(name)) return argument === 1;
  if (name === 'INDEX') return argument > 0;
  if (name === 'COUNTIFS') return argument % 2 === 1;
  return /^(?:SUMIFS|AVERAGEIFS|MAXIFS|MINIFS)$/.test(name) && argument > 0 && argument % 2 === 0;
}

const neighbour = (tokens: readonly FormulaToken[], index: number, step: 1 | -1) => {
  let at = index + step;
  while (tokens[at]?.kind === 'space') at += step;
  return tokens[at];
};

function withoutStoragePrefixes(tokens: FormulaToken[]) {
  tokens.forEach((token, index) => {
    if (token.kind !== 'func' && token.kind !== 'name') return;
    const bare = token.text.replace(STORAGE_PREFIX, '');
    if (bare === token.text) return;
    if (bare.toUpperCase() === 'SINGLE' && token.kind === 'func' && tokens[index + 2]?.kind === 'ref' && tokens[index + 3]?.text === ')') {
      tokens[index] = operator('@');
      tokens[index + 1] = operator('');
      tokens[index + 3] = operator('');
      return;
    }
    if (bare) token.text = bare;
  });
  return tokens;
}

export function formulaFromExcel(formula: string, array = true): string {
  const prefixed = HAS_STORAGE_PREFIX.test(formula);
  if (!prefixed && (array || !formula.includes(':'))) return formula;
  const tokens = prefixed ? withoutStoragePrefixes(tokenizeFormula(formula)) : tokenizeFormula(formula);
  if (!array && !tokens.some((token) => token.kind === 'func' && ARRAY_FUNCTIONS.has(token.text.toUpperCase()))) {
    for (const token of arrayOperands(tokens)) if (!/^(?:ROW|COLUMN|OFFSET|CHOOSE|N|T|IF)$/.test(token.enclosing) || !token.alone) tokens[token.index] = { ...tokens[token.index], text: `@${tokens[token.index].text}` };
  }
  return joinFormula(tokens);
}

function localNames(tokens: readonly FormulaToken[]) {
  const names = new Set<string>();
  const stack: { name: string; argument: number; sole: string }[] = [];
  const close = (separator: boolean) => {
    const frame = stack[stack.length - 1];
    if (frame && separator && frame.sole && (frame.name === 'LAMBDA' || (frame.name === 'LET' && frame.argument % 2 === 0))) names.add(frame.sole);
  };
  tokens.forEach((token, index) => {
    if (token.text === '(' && token.kind === 'op') stack.push({ name: tokens[index - 1]?.kind === 'func' ? tokens[index - 1].text.toUpperCase() : '', argument: 0, sole: '' });
    else if (token.text === ')' && token.kind === 'op') { close(false); stack.pop(); }
    else if (token.text === ',' && token.kind === 'op') {
      close(true);
      const frame = stack[stack.length - 1];
      if (frame) { frame.argument += 1; frame.sole = ''; }
    } else if (token.kind === 'name' && stack.length) {
      const before = neighbour(tokens, index, -1);
      const after = neighbour(tokens, index, 1);
      if ((before?.text === '(' || before?.text === ',') && after?.text === ',') stack[stack.length - 1].sole = token.text.toUpperCase();
    }
  });
  return names;
}

function withSpillReferences(tokens: FormulaToken[]) {
  const result: FormulaToken[] = [];
  for (const token of tokens) {
    const last = result[result.length - 1];
    if (token.kind === 'op' && token.text === '#' && (last?.kind === 'ref' || last?.kind === 'name')) {
      result.splice(-1, 1, { kind: 'func', text: 'ANCHORARRAY' }, operator('('), last, operator(')'));
    } else result.push(token);
  }
  return result;
}

function withImplicitIntersections(tokens: FormulaToken[]) {
  const result: FormulaToken[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const operand = tokens[index + 1];
    if (tokens[index].kind === 'op' && tokens[index].text === '@' && (operand?.kind === 'ref' || operand?.kind === 'name')) {
      result.push({ kind: 'func', text: 'SINGLE' }, operator('('), operand, operator(')'));
      index += 1;
    } else if (!(tokens[index].kind === 'op' && tokens[index].text === '@')) result.push(tokens[index]);
  }
  return result;
}

export function formulaToExcel(formula: string, array = false): string {
  if (!/[(#@]/.test(formula)) return formula;
  let tokens = tokenizeFormula(formula);
  if (formula.includes('#')) tokens = withSpillReferences(tokens);
  if (formula.includes('@')) tokens = array ? withImplicitIntersections(tokens) : tokens.filter((token) => token.kind !== 'op' || token.text !== '@');
  const calls = new Set(tokens.filter((token) => token.kind === 'func').map((token) => token.text.toUpperCase()));
  const locals = calls.has('LET') || calls.has('LAMBDA') ? localNames(tokens) : new Set<string>();
  const reducers = [...calls].some((name) => HIGHER_ORDER_FUNCTIONS.has(name));
  tokens.forEach((token, index) => {
    if (token.kind !== 'func' && token.kind !== 'name') return;
    const name = token.text.toUpperCase();
    if (locals.has(name)) token.text = `_xlpm.${token.text}`;
    else if (token.kind === 'func') {
      if (WORKSHEET_FUTURE_FUNCTIONS.has(name)) token.text = `_xlfn._xlws.${name}`;
      else if (FUTURE_FUNCTIONS.has(name)) token.text = `_xlfn.${name}`;
    } else if (reducers && REDUCERS.has(name) && neighbour(tokens, index, -1)?.text === ',' && /^[,)]$/.test(neighbour(tokens, index, 1)?.text ?? '')) token.text = `_xleta.${name}`;
  });
  return joinFormula(tokens);
}

type ArrayOperand = { index: number; enclosing: string; alone: boolean };

function arrayOperands(tokens: readonly FormulaToken[], isRangeName?: (name: string) => boolean): ArrayOperand[] {
  const found: ArrayOperand[] = [];
  const stack: { name: string; argument: number }[] = [];
  tokens.forEach((token, index) => {
    if (token.kind === 'op') {
      if (token.text === '(') stack.push({ name: tokens[index - 1]?.kind === 'func' ? tokens[index - 1].text.toUpperCase() : '', argument: 0 });
      else if (token.text === ')') stack.pop();
      else if (token.text === ',' && stack.length) stack[stack.length - 1].argument += 1;
      return;
    }
    const wide = token.kind === 'ref' ? token.text.slice(token.prefix!.length).includes(':') : token.kind === 'name' && isRangeName?.(token.text);
    const before = neighbour(tokens, index, -1)?.text ?? '';
    if (!wide || before === '@') return;
    const frame = stack[stack.length - 1];
    const enclosing = frame?.name ?? '';
    if (enclosing === 'ANCHORARRAY' || enclosing === 'SINGLE') return;
    const alone = (before === '(' || before === ',') && /^[),]$/.test(neighbour(tokens, index, 1)?.text ?? '');
    if (alone && RANGE_FUNCTIONS.has(enclosing) && !takesScalar(enclosing, frame.argument)) return;
    const functions = stack.map((item) => item.name);
    if (functions.some((name) => NATIVE_ARRAY_FUNCTIONS.has(name)) && !functions.includes('IF') && !(alone && enclosing === 'INDEX')) return;
    found.push({ index, enclosing, alone });
  });
  return found;
}

export function needsArrayEvaluation(formula: string, isRangeName?: (name: string) => boolean): boolean {
  if (!/[:({#]/.test(formula) && !isRangeName) return false;
  const tokens = formula.includes('#') ? withSpillReferences(tokenizeFormula(formula)) : tokenizeFormula(formula);
  let depth = 0;
  for (const [index, token] of tokens.entries()) {
    if (token.kind === 'func') {
      const name = token.text.toUpperCase();
      if (ARRAY_FUNCTIONS.has(name) || (name === 'ANCHORARRAY' && !depth)) return true;
    } else if (token.kind === 'op') {
      if (token.text === '(') depth += 1;
      else if (token.text === ')') depth -= 1;
      else if (token.text === '{' && (!depth || !/^[(,]$/.test(neighbour(tokens, index, -1)?.text ?? ''))) return true;
    }
  }
  return arrayOperands(tokens, isRangeName).length > 0;
}
