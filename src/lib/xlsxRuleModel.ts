import type JSZip from 'jszip';
import { localName, parseXml, type XmlNode } from './miniXml';
import { cellName } from './sheetShift';
import { colorAttributes, readColor } from './xlsxColors';
import { readDifferentials, uniquePriorities } from './xlsxConditionalImport';
import { readWorkbookFonts } from './xlsxExtras';
import { filterElement, tableName } from './xlsxFilters';
import { parseArea } from './xlsxFormula';
import { readRelationships, relsPathOf, resolveTarget } from './xlsxPreserve';
import { readAttribute } from './xlsxRewrite';

export const RULE_SIDES = ['left', 'right', 'top', 'bottom'] as const;
export type RuleSide = (typeof RULE_SIDES)[number];
export type RuleLook = {
  font?: { bold?: boolean; italic?: boolean; strike?: boolean; underline?: string; color?: string };
  fill?: { pattern?: string; front?: string; back?: string };
  border?: Partial<Record<RuleSide, { style: string; color?: string }>>;
  format?: { id: number; code: string };
};
export type Threshold = { type: string; value?: string; strict?: boolean };
export type BarDetail = {
  thresholds: Threshold[]; min: number; max: number; gradient: boolean; border?: string; direction?: string;
  negative?: string; negativeBorder?: string; axis: 'automatic' | 'middle' | 'none'; axisColor?: string;
};
export type IconPick = { set: string; index: number };
export type SheetRule = {
  type: string; priority: number; stop?: boolean; look?: RuleLook; formulas: string[];
  operator?: string; text?: string; period?: string; rank?: number; percent?: boolean; bottom?: boolean; below?: boolean; equal?: boolean; deviations?: number;
  scale?: { thresholds: Threshold[]; colors: string[] };
  bar?: { thresholds: Threshold[]; color: string; min: number; max: number; hideValue?: boolean; detail?: BarDetail };
  icons?: { set: string; thresholds: Threshold[]; reverse?: boolean; hideValue?: boolean; picks?: IconPick[] };
};
export type RuleBlock = { sqref: string; rules: SheetRule[] };
export type DateGroup = { year: number; month?: number; day?: number; hour?: number; minute?: number; second?: number; grouping: string };
export type ColumnFilter = {
  column: number; hidden?: boolean;
  values?: { blank?: boolean; texts: string[]; dates: DateGroup[] };
  custom?: { and?: boolean; items: { operator: string; value: string }[] };
  top?: { bottom?: boolean; percent?: boolean; value: number; limit?: number };
  dynamic?: { type: string; value?: number; limit?: number };
  color?: { look: RuleLook; font?: boolean };
  icon?: { set: string; index?: number };
};
export type SheetFilter = { ref: string; columns: ColumnFilter[]; table?: string };
export type SheetRules = { blocks: RuleBlock[]; filter?: SheetFilter; tables: SheetFilter[] };
export type BookRules = Map<string, SheetRules>;
export type Range = { top: number; bottom: number; left: number; right: number };

export const ICON_SETS = [
  '3Arrows', '3ArrowsGray', '3Flags', '3TrafficLights1', '3TrafficLights2', '3Signs', '3Symbols', '3Symbols2', '4Arrows', '4ArrowsGray', '4RedToBlack', '4Rating', '4TrafficLights',
  '5Arrows', '5ArrowsGray', '5Rating', '5Quarters', '3Stars', '3Triangles', '5Boxes',
];
export const CLASSIC_ICON_SETS = 17;
export const CELL_OPERATORS = ['', 'between', 'notBetween', 'equal', 'notEqual', 'greaterThan', 'lessThan', 'greaterThanOrEqual', 'lessThanOrEqual'];
export const TEXT_TYPES = ['containsText', 'notContainsText', 'beginsWith', 'endsWith'];
export const PERIODS = ['today', 'yesterday', 'last7Days', 'thisWeek', 'lastWeek', 'lastMonth', 'tomorrow', 'nextWeek', 'nextMonth', 'thisMonth'];
export const THRESHOLD_TYPES = ['', 'num', 'min', 'max', 'percent', 'percentile', '', 'formula', 'autoMin', 'autoMax'];
export const DYNAMIC_FILTERS: Record<string, number> = {
  aboveAverage: 1, belowAverage: 2, tomorrow: 8, today: 9, yesterday: 10, nextWeek: 11, thisWeek: 12, lastWeek: 13, nextMonth: 14, thisMonth: 15, lastMonth: 16, nextQuarter: 17, thisQuarter: 18, lastQuarter: 19,
  nextYear: 20, thisYear: 21, lastYear: 22, yearToDate: 23, Q1: 24, Q2: 25, Q3: 26, Q4: 27, M1: 28, M2: 29, M3: 30, M4: 31, M5: 32, M6: 33, M7: 34, M8: 35, M9: 36, M10: 37, M11: 38, M12: 39,
};
export const DATE_PARTS = ['month', 'day', 'hour', 'minute', 'second'] as const;
export const DATE_GROUPINGS = ['year', ...DATE_PARTS];
export const FILTER_OPERATORS = ['', 'lessThan', 'equal', 'lessThanOrEqual', 'greaterThan', 'notEqual', 'greaterThanOrEqual'];
const PERIOD_TEMPLATES: Record<string, number> = { today: 15, tomorrow: 16, yesterday: 17, last7Days: 18, lastMonth: 19, nextMonth: 20, thisWeek: 21, nextWeek: 22, lastWeek: 23, thisMonth: 24 };
const TEMPLATES: Record<string, number> = {
  cellIs: 0, expression: 1, colorScale: 2, dataBar: 3, iconSet: 4, top10: 5, uniqueValues: 7, containsText: 8, notContainsText: 8, beginsWith: 8, endsWith: 8,
  containsBlanks: 9, notContainsBlanks: 10, containsErrors: 11, notContainsErrors: 12, duplicateValues: 27,
};

export const enabled = (value: string | undefined, fallback = false) => (value === undefined ? fallback : value === '1' || value === 'true');
const child = (node: XmlNode | undefined, name: string) => node?.children.find((item) => localName(item.name) === name);
const childrenOf = (node: XmlNode | undefined, name: string) => node?.children.filter((item) => localName(item.name) === name) ?? [];
export const isScale = ({ type }: SheetRule) => type === 'colorScale' || type === 'dataBar' || type === 'iconSet';
export const needsExtension = ({ icons }: SheetRule) => !!icons && (!!icons.picks || ICON_SETS.indexOf(icons.set) >= CLASSIC_ICON_SETS);
export const hasCriteria = (filter: SheetFilter) => filter.columns.some((column) => column.values || column.custom || column.top || column.dynamic || column.color || column.icon);
export const shownFilter = ({ filter, tables }: SheetRules) => filter ?? tables[0];
export const hasRules = (rules: SheetRules | undefined) => !!rules && (rules.blocks.length > 0 || !!rules.filter || rules.tables.length > 0);

export function ruleTemplate(rule: SheetRule) {
  if (rule.type === 'timePeriod') return PERIOD_TEMPLATES[rule.period ?? ''] ?? 1;
  if (rule.type === 'aboveAverage') return 25 + (rule.below ? 1 : 0) + (rule.equal ? 4 : 0);
  return TEMPLATES[rule.type] ?? 1;
}

export function templateRule(template: number, parameter: number): Pick<SheetRule, 'type'> & Partial<SheetRule> {
  const period = Object.keys(PERIOD_TEMPLATES).find((name) => PERIOD_TEMPLATES[name] === template);
  if (period) return { type: 'timePeriod', period };
  if (template === 8) return { type: TEXT_TYPES[parameter] ?? 'containsText' };
  if ([25, 26, 29, 30].includes(template)) {
    const below = template === 26 || template === 30;
    return { type: 'aboveAverage', ...(below && { below }), ...(template > 28 && { equal: true }), ...(parameter > 0 && { deviations: parameter }) };
  }
  return { type: Object.keys(TEMPLATES).find((name) => TEMPLATES[name] === template) ?? 'expression' };
}

export function rangesOf(sqref: string): Range[] {
  return sqref.split(/\s+/).filter(Boolean).flatMap((part) => {
    const area = parseArea(part);
    if (!area) return [];
    const { start, end } = area;
    return [{ top: Math.min(start.row, end.row), bottom: Math.max(start.row, end.row), left: Math.min(start.column, end.column), right: Math.max(start.column, end.column) }];
  });
}

export const boundsOf = (ranges: readonly Range[]): Range => ranges.reduce((all, item) => ({
  top: Math.min(all.top, item.top), bottom: Math.max(all.bottom, item.bottom), left: Math.min(all.left, item.left), right: Math.max(all.right, item.right),
}), { top: Infinity, bottom: 0, left: Infinity, right: 0 });

export const rangeName = ({ top, bottom, left, right }: Range) => (top === bottom && left === right ? cellName(top, left) : `${cellName(top, left)}:${cellName(bottom, right)}`);

export function lookOfXml(xml: string | undefined, theme: readonly string[]): RuleLook | undefined {
  const node = xml ? parseXml(xml).children[0] : undefined;
  if (!node) return undefined;
  const color = (entry: XmlNode | undefined) => readColor(colorAttributes(entry?.attrs), theme);
  const look: RuleLook = {};
  const font = child(node, 'font');
  if (font) {
    const underline = child(font, 'u');
    const front = color(child(font, 'color'));
    const toggles = Object.fromEntries(([['bold', 'b'], ['italic', 'i'], ['strike', 'strike']] as const).flatMap(([key, name]) => {
      const entry = child(font, name);
      return entry ? [[key, enabled(entry.attrs.val, true)]] : [];
    }));
    const shown = { ...toggles, ...(underline && { underline: underline.attrs.val ?? 'single' }), ...(front && { color: front }) };
    if (Object.keys(shown).length) look.font = shown;
  }
  const fill = child(node, 'fill');
  const pattern = child(fill, 'patternFill');
  if (pattern) {
    const front = color(child(pattern, 'fgColor'));
    const back = color(child(pattern, 'bgColor'));
    look.fill = { ...(pattern.attrs.patternType && { pattern: pattern.attrs.patternType }), ...(front && { front }), ...(back && { back }) };
  } else if (fill) {
    const stop = color(child(child(child(fill, 'gradientFill'), 'stop'), 'color'));
    if (stop) look.fill = { pattern: 'solid', back: stop };
  }
  const border = child(node, 'border');
  const sides: NonNullable<RuleLook['border']> = {};
  for (const [name, side] of [['left', 'left'], ['start', 'left'], ['right', 'right'], ['end', 'right'], ['top', 'top'], ['bottom', 'bottom']] as const) {
    const line = child(border, name);
    const front = color(child(line, 'color'));
    if (line?.attrs.style) sides[side] = { style: line.attrs.style, ...(front && { color: front }) };
  }
  if (Object.keys(sides).length) look.border = sides;
  const format = child(node, 'numFmt');
  if (format?.attrs.formatCode) look.format = { id: Number(format.attrs.numFmtId ?? 164), code: format.attrs.formatCode };
  return look;
}

const threshold = (node: XmlNode): Threshold => {
  const value = child(node, 'f')?.text ?? node.attrs.val;
  return { type: node.attrs.type ?? 'num', ...(value !== undefined && value !== '' && { value }), ...(node.attrs.gte === '0' && { strict: true }) };
};

function barDetail(node: XmlNode | undefined, theme: readonly string[], fill: string): BarDetail | undefined {
  if (!node) return undefined;
  const color = (name: string) => readColor(colorAttributes(child(node, name)?.attrs), theme);
  const border = enabled(node.attrs.border) ? color('borderColor') ?? fill : undefined;
  const negative = enabled(node.attrs.negativeBarColorSameAsPositive) ? undefined : color('negativeFillColor');
  const negativeBorder = border && !enabled(node.attrs.negativeBarBorderColorSameAsPositive, true) ? color('negativeBorderColor') : undefined;
  const axisColor = color('axisColor');
  const axis = node.attrs.axisPosition;
  return {
    thresholds: childrenOf(node, 'cfvo').map(threshold), min: Number(node.attrs.minLength ?? 10), max: Number(node.attrs.maxLength ?? 90), gradient: enabled(node.attrs.gradient, true),
    ...(border && { border }), ...(node.attrs.direction && node.attrs.direction !== 'context' && { direction: node.attrs.direction }), ...(negative && { negative }), ...(negativeBorder && { negativeBorder }),
    axis: axis === 'middle' || axis === 'none' ? axis : 'automatic', ...(axisColor && { axisColor }),
  };
}

function scaleParts(node: XmlNode, companion: XmlNode | undefined, theme: readonly string[], extended: boolean): Partial<SheetRule> | null {
  const color = (entry: XmlNode | undefined) => readColor(colorAttributes(entry?.attrs), theme);
  if (node.attrs.type === 'colorScale') {
    const scale = child(node, 'colorScale');
    const colors = childrenOf(scale, 'color').map(color).filter((item) => item !== undefined);
    const thresholds = childrenOf(scale, 'cfvo').map(threshold);
    return thresholds.length >= 2 && thresholds.length <= 3 && colors.length === thresholds.length ? { scale: { thresholds, colors } } : null;
  }
  if (node.attrs.type === 'dataBar') {
    const plain = child(node, 'dataBar');
    const detailed = child(companion, 'dataBar') ?? (extended ? plain : undefined);
    const fill = color(child(plain, 'color')) ?? color(child(detailed, 'fillColor'));
    const thresholds = childrenOf(plain, 'cfvo').map(threshold);
    if (!fill || thresholds.length !== 2) return null;
    const detail = barDetail(detailed, theme, fill);
    const hidden = !enabled(plain?.attrs.showValue, true) || !enabled(detailed?.attrs.showValue, true);
    return { bar: { thresholds, color: fill, min: Number(plain?.attrs.minLength ?? 10), max: Number(plain?.attrs.maxLength ?? 90), ...(hidden && { hideValue: true }), ...(detail?.thresholds.length === 2 && { detail }) } };
  }
  const icons = child(node, 'iconSet');
  const thresholds = childrenOf(icons, 'cfvo').map(threshold);
  const picks = childrenOf(icons, 'cfIcon').map((entry) => ({ set: entry.attrs.iconSet ?? 'NoIcons', index: Number(entry.attrs.iconId ?? 0) }));
  if (!icons || thresholds.length < 3 || thresholds.length > 5) return null;
  return { icons: {
    set: icons.attrs.iconSet ?? '3TrafficLights1', thresholds, ...(enabled(icons.attrs.reverse) && { reverse: true }), ...(!enabled(icons.attrs.showValue, true) && { hideValue: true }),
    ...(picks.length === thresholds.length && { picks }),
  } };
}

function readRule(xml: string, companion: XmlNode | undefined, differentials: readonly string[], theme: readonly string[]): SheetRule | null {
  const node = parseXml(xml).children[0];
  if (!node?.attrs.type) return null;
  const extended = node.name.includes(':');
  const { attrs } = node;
  const { type } = attrs;
  const differential = extended ? /<x14:dxf\b[^>]*?(?:\/>|>[\s\S]*?<\/x14:dxf>)/.exec(xml)?.[0] : attrs.dxfId === undefined ? undefined : differentials[Number(attrs.dxfId)];
  const look = lookOfXml(differential, theme);
  const formulas = childrenOf(node, extended ? 'f' : 'formula').map((entry) => entry.text.trim().replace(/^=/, '')).filter(Boolean);
  const literal = extended && TEXT_TYPES.includes(type) ? /^"((?:[^"]|"")*)"$/.exec(formulas[1] ?? '')?.[1].replaceAll('""', '"') : undefined;
  const text = attrs.text ?? literal;
  const rule: SheetRule = {
    type, priority: Number(attrs.priority) || 1, formulas: literal === undefined ? formulas : formulas.slice(0, 1), ...(enabled(attrs.stopIfTrue) && { stop: true }), ...(look && { look }),
    ...(attrs.operator && { operator: attrs.operator }), ...(text !== undefined && { text }), ...(attrs.timePeriod && { period: attrs.timePeriod }),
  };
  if (type === 'top10') return { ...rule, rank: Number(attrs.rank ?? 10), ...(enabled(attrs.percent) && { percent: true }), ...(enabled(attrs.bottom) && { bottom: true }) };
  if (type === 'aboveAverage') return { ...rule, ...(!enabled(attrs.aboveAverage, true) && { below: true }), ...(enabled(attrs.equalAverage) && { equal: true }), ...(Number(attrs.stdDev) > 0 && { deviations: Number(attrs.stdDev) }) };
  if (!isScale(rule)) return rule;
  const parts = scaleParts(node, companion, theme, extended);
  return parts && { ...rule, ...parts };
}

export function readRuleBlocks(xml: string, differentials: readonly string[], theme: readonly string[]): RuleBlock[] {
  if (!/<(?:x14:)?cfRule\b/.test(xml)) return [];
  const source = uniquePriorities(xml);
  const blocks: RuleBlock[] = [];
  const companions = new Map<string, XmlNode>();
  const extended: { sqref: string; rules: string[] }[] = [];
  for (const [, body] of source.matchAll(/<x14:conditionalFormatting\b[^>]*>([\s\S]*?)<\/x14:conditionalFormatting>/g)) {
    const rules: string[] = [];
    for (const rule of body.match(/<x14:cfRule\b[^>]*?(?:\/>|>[\s\S]*?<\/x14:cfRule>)/g) ?? []) {
      if (readAttribute(rule, 'priority') === undefined) companions.set(readAttribute(rule, 'id') ?? '', parseXml(rule).children[0]);
      else rules.push(rule);
    }
    if (rules.length) extended.push({ sqref: /<xm:sqref>([^<]*)<\/xm:sqref>/.exec(body)?.[1] ?? '', rules });
  }
  const add = (sqref: string, rules: readonly string[]) => {
    const found = rules.flatMap((rule) => readRule(rule, companions.get(/<x14:id>([^<]*)<\/x14:id>/.exec(rule)?.[1] ?? '\n'), differentials, theme) ?? []);
    if (found.length && rangesOf(sqref).length) blocks.push({ sqref: sqref.trim(), rules: found });
  };
  for (const [, open, body] of source.matchAll(/(<conditionalFormatting\b[^>]*>)([\s\S]*?)<\/conditionalFormatting>/g)) add(readAttribute(open, 'sqref') ?? '', body.match(/<cfRule\b[^>]*?(?:\/>|>[\s\S]*?<\/cfRule>)/g) ?? []);
  for (const { sqref, rules } of extended) add(sqref, rules);
  return blocks;
}

function readColumnFilter(entry: XmlNode, differentials: readonly string[], theme: readonly string[]): ColumnFilter | null {
  const column: ColumnFilter = { column: Number(entry.attrs.colId ?? 0), ...((enabled(entry.attrs.hiddenButton) || !enabled(entry.attrs.showButton, true)) && { hidden: true }) };
  const values = child(entry, 'filters');
  const custom = child(entry, 'customFilters');
  const top = child(entry, 'top10');
  const dynamic = child(entry, 'dynamicFilter');
  const color = child(entry, 'colorFilter');
  const icon = child(entry, 'iconFilter');
  if (values) {
    const dates = childrenOf(values, 'dateGroupItem').map((item): DateGroup => ({
      year: Number(item.attrs.year), ...Object.fromEntries(DATE_PARTS.flatMap((name) => (item.attrs[name] === undefined ? [] : [[name, Number(item.attrs[name])]]))), grouping: item.attrs.dateTimeGrouping ?? 'year',
    }));
    return { ...column, values: { ...(enabled(values.attrs.blank) && { blank: true }), texts: childrenOf(values, 'filter').map((item) => item.attrs.val ?? ''), dates } };
  }
  if (custom) return { ...column, custom: { ...(enabled(custom.attrs.and) && { and: true }), items: childrenOf(custom, 'customFilter').slice(0, 2).map((item) => ({ operator: item.attrs.operator ?? 'equal', value: item.attrs.val ?? '' })) } };
  if (top) return { ...column, top: { ...(!enabled(top.attrs.top, true) && { bottom: true }), ...(enabled(top.attrs.percent) && { percent: true }), value: Number(top.attrs.val ?? 10), ...(top.attrs.filterVal !== undefined && { limit: Number(top.attrs.filterVal) }) } };
  if (dynamic?.attrs.type) return { ...column, dynamic: { type: dynamic.attrs.type, ...(dynamic.attrs.val !== undefined && { value: Number(dynamic.attrs.val) }), ...(dynamic.attrs.maxVal !== undefined && { limit: Number(dynamic.attrs.maxVal) }) } };
  if (color) return { ...column, color: { look: lookOfXml(differentials[Number(color.attrs.dxfId ?? -1)], theme) ?? {}, ...(!enabled(color.attrs.cellColor, true) && { font: true }) } };
  if (icon) return { ...column, icon: { set: icon.attrs.iconSet ?? '3Arrows', ...(icon.attrs.iconId !== undefined && { index: Number(icon.attrs.iconId) }) } };
  return column.hidden ? column : null;
}

export function readFilterModel(xml: string | undefined, differentials: readonly string[], theme: readonly string[], table?: string): SheetFilter | undefined {
  const node = xml ? parseXml(xml).children[0] : undefined;
  const ref = node?.attrs.ref;
  if (!node || !ref || !rangesOf(ref).length) return undefined;
  return { ref, columns: childrenOf(node, 'filterColumn').flatMap((entry) => readColumnFilter(entry, differentials, theme) ?? []), ...(table && { table }) };
}

export async function readXlsxRules(zip: JSZip, sheets: readonly { path: string; name: string }[], locale = 'viVN'): Promise<BookRules> {
  const differentials = readDifferentials(await zip.file('xl/styles.xml')?.async('string') ?? '');
  const { theme } = await readWorkbookFonts(zip, locale);
  const book: BookRules = new Map();
  for (const { path, name } of sheets) {
    const xml = await zip.file(path)?.async('string');
    if (!xml) continue;
    const tail = xml.replace(/<sheetData\b[^>]*>[\s\S]*<\/sheetData>/, '').replace(/<customSheetViews\b[\s\S]*?<\/customSheetViews>/, '');
    const tables: SheetFilter[] = [];
    for (const item of readRelationships(await zip.file(relsPathOf(path))?.async('string'))) {
      if (!item.type.endsWith('/table') || item.external) continue;
      const table = await zip.file(resolveTarget(path, item.target))?.async('string') ?? '';
      const filter = readFilterModel(filterElement(table), differentials, theme, tableName(table) || 'Table');
      if (filter && hasCriteria(filter)) tables.push(filter);
    }
    const filter = readFilterModel(filterElement(tail), differentials, theme);
    const rules: SheetRules = { blocks: readRuleBlocks(tail, differentials, theme), ...(filter && { filter }), tables };
    if (hasRules(rules)) book.set(name, rules);
  }
  return book;
}
