import { decodeXmlEntities } from './miniXml';
import type { RuleLosses } from './ruleLosses';
import { elements, EXCEL, value } from './spreadsheetMlStyles';
import { columnName, MAX_SHEET_COLUMN, MAX_SHEET_ROW, parseArea, tokenizeFormula } from './xlsxFormula';
import { countedFormula, wordedFormula } from './xlsxRuleFormulas';
import { boundsOf, hasRules, isScale, rangeName, rangesOf, RULE_SIDES, shownFilter, type BookRules, type ColumnFilter, type Range, type RuleBlock, type RuleLook, type SheetFilter, type SheetRule, type SheetRules } from './xlsxRuleModel';
import { escapeXml } from './xlsxRewrite';

const LAST_COLUMN = 255;
const LAST_ROW = 65_535;
const MOST_CONDITIONS = 3;
const QUALIFIERS: Record<string, string> = {
  between: 'Between', notBetween: 'NotBetween', equal: 'Equal', notEqual: 'NotEqual', greaterThan: 'Greater', lessThan: 'Less', greaterThanOrEqual: 'GreaterOrEqual', lessThanOrEqual: 'LessOrEqual',
};
const OPERATORS: Record<string, string> = {
  equal: 'Equals', notEqual: 'DoesNotEqual', greaterThan: 'GreaterThan', greaterThanOrEqual: 'GreaterThanOrEqual', lessThan: 'LessThan', lessThanOrEqual: 'LessThanOrEqual',
};
const BORDER_LINES: Record<string, string> = {
  thin: '.5pt solid', hair: '.5pt hairline', dotted: '.5pt dotted', dashed: '.5pt dashed', dashDot: '.5pt dot-dash', dashDotDot: '.5pt dot-dot-dash', medium: '1pt solid', mediumDashed: '1pt dashed',
  mediumDashDot: '1pt dot-dash', mediumDashDotDot: '1pt dot-dot-dash', slantDashDot: '1pt dot-dash-slanted', thick: '1.5pt solid', double: '2pt double',
};
const REFERENCE = /"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\p{L}\p{N}_.\]])(?:R(?<row>\[-?\d+\]|\d+)?C(?<column>\[-?\d+\]|\d+)?|(?<axis>[RC])(?<first>\[-?\d+\]|\d+)(?::\k<axis>(?<last>\[-?\d+\]|\d+)?)?)(?![\p{L}\p{N}_.(!])/gu;

type Origin = { row: number; column: number };
const keyOf = (table: Record<string, string>, name: string) => Object.keys(table).find((key) => table[key].toLowerCase() === name.toLowerCase());

export function toR1C1(formula: string, { row, column }: Origin) {
  return tokenizeFormula(formula).map((token) => {
    const area = token.kind === 'ref' ? parseArea(token.text.slice(token.prefix!.length)) : null;
    if (!area) return token.text;
    const axis = (letter: string, at: number, origin: number, fixed: boolean) => letter + (fixed ? at + 1 : at === origin ? '' : `[${at - origin}]`);
    const [start, end] = [area.start, area.end].map((cell) => (area.kind === 'columns' ? '' : axis('R', cell.row, row, cell.rowFixed)) + (area.kind === 'rows' ? '' : axis('C', cell.column, column, cell.columnFixed)));
    return token.prefix + (start === end && (area.single || area.kind !== 'cell') ? start : `${start}:${end}`);
  }).join('');
}

export function fromR1C1(formula: string, { row, column }: Origin) {
  let valid = true;
  const place = (part: string | undefined, origin: number, limit: number) => {
    const fixed = !!part && !part.startsWith('[');
    const at = fixed ? Number(part) - 1 : origin + Number(part?.slice(1, -1) ?? 0);
    if (at < 0 || at > limit) valid = false;
    return { at, sign: fixed ? '$' : '' };
  };
  const named = (axis: string, part: string | undefined) => {
    const { at, sign } = axis === 'R' ? place(part, row, MAX_SHEET_ROW) : place(part, column, MAX_SHEET_COLUMN);
    return sign + (axis === 'R' ? at + 1 : columnName(Math.max(0, at)));
  };
  const text = formula.replace(REFERENCE, (match: string, ...rest) => {
    const groups = rest.at(-1) as Record<string, string | undefined>;
    if (/^["']/.test(match)) return match;
    if (groups.axis) return `${named(groups.axis, groups.first)}:${named(groups.axis, match.includes(':') ? groups.last : groups.first)}`;
    return named('C', groups.column) + named('R', groups.row);
  });
  return valid ? text : null;
}

const clipped = ({ top, bottom, left, right }: Range) => (top > LAST_ROW || left > LAST_COLUMN ? [] : [{ top, left, bottom: Math.min(bottom, LAST_ROW), right: Math.min(right, LAST_COLUMN) }]);
const areaText = ({ top, bottom, left, right }: Range) => `R${top + 1}C${left + 1}${top === bottom && left === right ? '' : `:R${bottom + 1}C${right + 1}`}`;

function styleText({ font, fill, border }: RuleLook) {
  const shade = fill?.back ?? (fill?.pattern === 'solid' ? fill.front : undefined);
  return [
    font?.color && `color:${font.color}`, font?.bold !== undefined && `font-weight:${font.bold ? 700 : 400}`, font?.italic !== undefined && `font-style:${font.italic ? 'italic' : 'normal'}`,
    font?.strike && 'text-line-through:single', font?.underline && font.underline !== 'none' && `text-underline-style:${font.underline.startsWith('double') ? 'double' : 'single'}`, shade && `background:${shade}`,
    ...RULE_SIDES.map((side) => border?.[side] && `border-${side}:${BORDER_LINES[border[side].style] ?? BORDER_LINES.thin} ${border[side].color ?? 'windowtext'}`),
  ].filter(Boolean).join(';');
}

function readStyle(text: string): RuleLook | undefined {
  const styles = new Map(text.split(';').map((part) => [part.split(':')[0].trim().toLowerCase(), part.slice(part.indexOf(':') + 1).trim()]));
  const color = (name: string) => /#[0-9a-f]{6}\b/i.exec(styles.get(name) ?? '')?.[0].toUpperCase();
  const weight = styles.get('font-weight');
  const slant = styles.get('font-style');
  const strike = styles.get('text-line-through');
  const underline = styles.get('text-underline-style');
  const front = color('color');
  const font = {
    ...(weight && { bold: weight === 'bold' || Number(weight) >= 600 }), ...(slant && { italic: slant === 'italic' }), ...(strike && { strike: strike !== 'none' }),
    ...(underline && underline !== 'none' && { underline: underline.startsWith('double') ? 'double' : 'single' }), ...(front && { color: front }),
  };
  const back = color('background') ?? color('background-color');
  const border = Object.fromEntries(RULE_SIDES.flatMap((side) => {
    const name = styles.has(`border-${side}`) ? `border-${side}` : 'border';
    const line = styles.get(name);
    if (!line || line.startsWith('none')) return [];
    const style = Object.keys(BORDER_LINES).find((key) => line.startsWith(BORDER_LINES[key])) ?? 'thin';
    const shade = color(name);
    return [[side, { style, ...(shade && { color: shade }) }]];
  }));
  const look: RuleLook = { ...(Object.keys(font).length && { font }), ...(back && { fill: { back } }), ...(Object.keys(border).length && { border }) };
  return Object.keys(look).length ? look : undefined;
}

function conditionXml(rule: SheetRule, ranges: readonly Range[], anchor: Range) {
  const origin = { row: anchor.top, column: anchor.left };
  const cell = rule.type === 'cellIs';
  const formulas = cell ? rule.formulas.slice(0, /between/i.test(rule.operator ?? '') ? 2 : 1) : [rule.formulas[0] ?? wordedFormula(rule, anchor) ?? countedFormula(rule, ranges, anchor)];
  if (!formulas.length || !formulas.every(Boolean) || (cell && !QUALIFIERS[rule.operator ?? ''])) return null;
  const values = formulas.map((formula, index) => `<Value${index + 1}>${escapeXml(toR1C1(formula!, origin))}</Value${index + 1}>`).join('');
  const style = rule.look && styleText(rule.look);
  return `<Condition>${cell ? `<Qualifier>${QUALIFIERS[rule.operator!]}</Qualifier>` : ''}${values}${style ? `<Format Style="${escapeXml(style)}"/>` : ''}</Condition>`;
}

function blocksXml(blocks: readonly RuleBlock[], sheet: string, losses: RuleLosses) {
  return blocks.flatMap(({ sqref, rules }) => {
    const whole = rangesOf(sqref);
    const ranges = whole.flatMap(clipped);
    if (!ranges.length) return [];
    const anchor = boundsOf(whole);
    const where = `${sheet}!${rangeName(ranges[0])}`;
    const conditions = [...rules].sort((a, b) => a.priority - b.priority).flatMap((rule) => {
      const xml = isScale(rule) ? null : conditionXml(rule, ranges, anchor);
      if (!xml) losses.rules.add(where);
      else if (rule.look?.format) losses.formats.add(where);
      return xml ? [{ xml, priority: rule.priority }] : [];
    });
    if (conditions.length > MOST_CONDITIONS) losses.rules.add(where);
    if (!conditions.length) return [];
    return [{ priority: conditions[0].priority, xml: `<ConditionalFormatting xmlns="${EXCEL}"><Range>${ranges.map(areaText).join(',')}</Range>${conditions.slice(0, MOST_CONDITIONS).map(({ xml }) => xml).join('')}</ConditionalFormatting>` }];
  }).sort((a, b) => a.priority - b.priority).map(({ xml }) => xml).join('');
}

const literal = (text: string) => text.replace(/[~*?]/g, '~$&');
const condition = (operator: string, text: string) => `<AutoFilterCondition x:Operator="${operator}" x:Value="${escapeXml(text)}"/>`;

function columnXml({ column, hidden, values, custom, top }: ColumnFilter) {
  const open = (type: string, more = '') => `<AutoFilterColumn${hidden ? ' x:Hidden="1"' : ''} x:Index="${column + 1}" x:Type="${type}"${more}`;
  if (values) {
    const items = [...values.texts.map(literal), ...(values.blank ? [''] : [])];
    if (values.dates.length || !items.length || items.length > 2) return null;
    if (items.length === 1) return items[0] ? `${open('Custom')}>${condition('Equals', items[0])}</AutoFilterColumn>` : `${open('Blanks')}/>`;
    return `${open('Custom')}><AutoFilterOr>${items.map((item) => condition('Equals', item)).join('')}</AutoFilterOr></AutoFilterColumn>`;
  }
  if (custom?.items.length) {
    const items = custom.items.map(({ operator, value: text }) => (OPERATORS[operator] ? condition(OPERATORS[operator], text.trim() ? text : '') : null));
    if (items.includes(null) || items.length > 2) return null;
    if (items.length === 1 && custom.items[0].operator === 'notEqual' && !custom.items[0].value.trim()) return `${open('NonBlanks')}/>`;
    const join = custom.and ? 'AutoFilterAnd' : 'AutoFilterOr';
    return `${open('Custom')}>${items.length > 1 ? `<${join}>${items.join('')}</${join}>` : items[0]}</AutoFilterColumn>`;
  }
  if (top) return `${open((top.bottom ? 'Bottom' : 'Top') + (top.percent ? 'Percent' : ''), ` x:Value="${top.value}"`)}/>`;
  return hidden ? `${open('All')}/>` : null;
}

function filterXml(filter: SheetFilter, sheet: string, losses: RuleLosses) {
  const area = rangesOf(filter.ref).flatMap(clipped)[0];
  if (!area) return '';
  const columns = [...filter.columns].sort((a, b) => a.column - b.column).filter(({ column }) => column <= area.right - area.left).map((column) => {
    const xml = columnXml(column);
    if (xml === null) losses.filters.add(sheet);
    return xml ?? '';
  });
  return `<AutoFilter x:Range="R${area.top + 1}C${area.left + 1}:R${area.bottom + 1}C${area.right + 1}" xmlns="${EXCEL}">${columns.join('')}</AutoFilter>`;
}

export function withSpreadsheetMlRules(xml: string, rules: BookRules, losses: RuleLosses) {
  return xml.replace(/(<Worksheet\b[^>]*\bss:Name="([^"]*)"[^>]*>)([\s\S]*?)<\/Worksheet>/g, (whole, open: string, encoded: string, body: string) => {
    const name = decodeXmlEntities(encoded);
    const own = rules.get(name);
    if (!hasRules(own)) return whole;
    const filter = shownFilter(own!);
    if (own!.filter ? own!.tables.length : own!.tables.length > 1) losses.tables.add(name);
    const rest = filter ? body.replace(/<AutoFilter\b[^>]*?(?:\/>|>[\s\S]*?<\/AutoFilter>)/, '') : body;
    return `${open}${rest}${filter ? filterXml(filter, name, losses) : ''}${blocksXml(own!.blocks, name, losses)}</Worksheet>`;
  });
}

const excel = (element: Element | undefined, name: string) => value(element, name, EXCEL) ?? value(element, name);

function readArea(text: string): Range[] {
  return text.split(',').flatMap((part) => {
    const area = fromR1C1(part.replace(/^=/, '').trim(), { row: 0, column: 0 });
    return area ? rangesOf(area.replaceAll('$', '')) : [];
  });
}

function readConditions(node: Element, priority: number): RuleBlock | null {
  const text = (parent: Element, name: string) => elements(parent, name)[0]?.textContent?.trim() ?? '';
  const ranges = readArea(text(node, 'Range'));
  if (!ranges.length) return null;
  const { top, left } = boundsOf(ranges);
  const rules = elements(node, 'Condition').flatMap((entry, index): SheetRule[] => {
    const operator = keyOf(QUALIFIERS, text(entry, 'Qualifier'));
    const formulas = ['Value1', 'Value2'].map((name) => text(entry, name).replace(/^=/, '')).filter(Boolean).map((formula) => fromR1C1(formula, { row: top, column: left }));
    if (!formulas.length || formulas.some((formula) => formula === null)) return [];
    const format = elements(entry, 'Format')[0];
    const look = format && readStyle(format.getAttribute('Style') ?? excel(format, 'Style') ?? '');
    return [{ type: operator ? 'cellIs' : 'expression', priority: priority + index, stop: true, formulas: formulas as string[], ...(operator && { operator }), ...(look && { look }) }];
  });
  return rules.length ? { sqref: ranges.map(rangeName).join(' '), rules } : null;
}

const unescaped = (text: string) => text.replace(/~([~*?])/g, '$1');
const isLiteral = (text: string) => !/[*?]/.test(text.replace(/~[~*?]/g, ''));

function readFilterColumn(node: Element, column: number): ColumnFilter {
  const type = (excel(node, 'Type') ?? 'All').toLowerCase();
  const hidden = /^(?:1|true)$/i.test(excel(node, 'Hidden') ?? '') ? { hidden: true } : {};
  if (type === 'blanks') return { column, ...hidden, values: { blank: true, texts: [], dates: [] } };
  if (type === 'nonblanks') return { column, ...hidden, custom: { items: [{ operator: 'notEqual', value: ' ' }] } };
  const ranked = /^(top|bottom)(percent)?$/.exec(type);
  if (ranked) return { column, ...hidden, top: { ...(ranked[1] === 'bottom' && { bottom: true }), ...(ranked[2] && { percent: true }), value: Number(excel(node, 'Value')) || 10 } };
  const both = elements(node, 'AutoFilterAnd')[0];
  const items = elements(both ?? elements(node, 'AutoFilterOr')[0] ?? node, 'AutoFilterCondition').map((entry) => ({ operator: keyOf(OPERATORS, excel(entry, 'Operator') ?? '') ?? 'equal', value: excel(entry, 'Value') ?? '' }));
  if (type !== 'custom' || !items.length) return { column, ...hidden };
  if ((!both || items.length === 1) && items.every(({ operator, value: text }) => operator === 'equal' && isLiteral(text))) {
    const blank = items.some(({ value: text }) => !text);
    return { column, ...hidden, values: { ...(blank && { blank }), texts: items.filter(({ value: text }) => text).map(({ value: text }) => unescaped(text)), dates: [] } };
  }
  return { column, ...hidden, custom: { ...(both && items.length > 1 && { and: true }), items: items.map((item) => ({ ...item, value: item.value || ' ' })) } };
}

export function readSpreadsheetMlRules(root: Element): BookRules {
  const book: BookRules = new Map();
  for (const worksheet of elements(root, 'Worksheet')) {
    try {
      let priority = 1;
      const blocks = elements(worksheet, 'ConditionalFormatting').flatMap((node) => {
        const block = readConditions(node, priority);
        priority += block?.rules.length ?? 0;
        return block ?? [];
      });
      const node = elements(worksheet, 'AutoFilter')[0];
      const area = node && readArea(excel(node, 'Range') ?? '')[0];
      let column = -1;
      const columns = elements(node, 'AutoFilterColumn').map((entry) => readFilterColumn(entry, column = Number(excel(entry, 'Index') ?? column + 2) - 1));
      const rules: SheetRules = { blocks, ...(area && { filter: { ref: rangeName(area), columns: columns.filter((item) => Object.keys(item).length > 1) } }), tables: [] };
      if (hasRules(rules)) book.set(value(worksheet, 'Name') ?? '', rules);
    } catch (error) {
      console.warn('Conditional formats of an Excel XML worksheet could not be read:', error);
    }
  }
  return book;
}
