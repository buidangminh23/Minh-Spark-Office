import { parseXml, localName, type XmlNode } from './miniXml';
import type { CellStyle, SheetData } from './sheetTypes';
import { cellName } from './sheetShift';
import { BORDER_TO_UNIVER, colorAttributes, readColor, readFillColor } from './xlsxColors';
import type { ConditionalFormat, FormatRule, ValueConfig } from './xlsxConditionalFormat';
import { ASCENDING_ICON_SETS, EMPTY_ICON } from './xlsxConditionalFormat';
import type { GridRange } from './xlsxExtras';
import { formulaFromExcel, offsetFormula, parseArea, tokenizeFormula } from './xlsxFormula';
import { readAttribute, writeAttribute } from './xlsxRewrite';

type FallbackKind = 'letterCase' | 'shortList' | 'negativeMax';
export type SourceFormat = {
  id: string;
  priority: number;
  extended: boolean;
  open: string;
  sqref: string;
  xml: string;
  companion?: string;
  differential?: string;
  model?: ConditionalFormat;
  fallback?: { kind: FallbackKind; model: ConditionalFormat };
};
export type FormatStyles = { differentials: string[]; theme: readonly string[] };

const child = (node: XmlNode | undefined, name: string) => node?.children.find((item) => localName(item.name) === name);
const childrenOf = (node: XmlNode | undefined, name: string) => node?.children.filter((item) => localName(item.name) === name) ?? [];
const enabled = (value: string | undefined, fallback = false) => (value === undefined ? fallback : value === '1' || value === 'true');
const numberText = (text: string) => text.trim() !== '' && Number.isFinite(Number(text));
const RULE = /<cfRule\b[^>]*?(?:\/>|>[\s\S]*?<\/cfRule>)/g;
const EXTENDED_RULE = /<x14:cfRule\b[^>]*?(?:\/>|>[\s\S]*?<\/x14:cfRule>)/g;
const BLOCK = /(<conditionalFormatting\b[^>]*>)([\s\S]*?)<\/conditionalFormatting>/g;
const EXTENDED_BLOCK = /(<x14:conditionalFormatting\b[^>]*>)([\s\S]*?)<\/x14:conditionalFormatting>/g;
const PRIORITIZED = /<(?:x14:)?cfRule\b[^>]*>/g;

export const readDifferentials = (styleSheet: string) => {
  const list = /<dxfs\b[^>]*>([\s\S]*?)<\/dxfs>/.exec(styleSheet)?.[1] ?? '';
  return list.match(/<dxf\b[^>]*?(?:\/>|>[\s\S]*?<\/dxf>)/g) ?? [];
};

export function uniquePriorities(xml: string): string {
  const tags = xml.match(PRIORITIZED);
  if (!tags) return xml;
  const priorities = tags.flatMap((tag, index) => {
    const value = readAttribute(tag, 'priority');
    return value === undefined && tag.startsWith('<x14:') ? [] : [{ index, priority: numberText(value ?? '') ? Number(value) : Number.MAX_SAFE_INTEGER }];
  });
  if (new Set(priorities.map((item) => item.priority)).size === priorities.length && priorities.every((item) => item.priority > 0 && item.priority !== Number.MAX_SAFE_INTEGER)) return xml;
  const assigned = new Map([...priorities].sort((a, b) => a.priority - b.priority || a.index - b.index).map((item, rank) => [item.index, rank + 1]));
  let at = -1;
  return xml.replace(PRIORITIZED, (tag) => {
    at += 1;
    return assigned.has(at) ? writeAttribute(tag, 'priority', String(assigned.get(at))) : tag;
  });
}

export function readRanges(sqref: string, rowCount: number, columnCount: number): GridRange[] {
  const ranges: GridRange[] = [];
  for (const part of sqref.split(/\s+/).filter(Boolean)) {
    const area = parseArea(part);
    if (!area) continue;
    const startRow = Math.min(area.start.row, area.end.row);
    const startColumn = Math.min(area.start.column, area.end.column);
    if (startRow >= rowCount || startColumn >= columnCount) continue;
    ranges.push({ startRow, endRow: Math.min(Math.max(area.start.row, area.end.row), rowCount - 1), startColumn, endColumn: Math.min(Math.max(area.start.column, area.end.column), columnCount - 1) });
  }
  return ranges;
}

export function differentialLook(xml: string | undefined, theme: readonly string[]): CellStyle {
  const style: CellStyle = {};
  const node = xml ? parseXml(xml).children[0] : undefined;
  if (!node) return style;
  const font = child(node, 'font');
  const toggle = (name: string) => {
    const entry = child(font, name);
    return entry && (enabled(entry.attrs.val, true) ? 1 : 0);
  };
  const bold = toggle('b');
  const italic = toggle('i');
  const strike = toggle('strike');
  const underline = child(font, 'u');
  if (bold !== undefined) style.bl = bold;
  if (italic !== undefined) style.it = italic;
  if (strike !== undefined) style.st = { s: strike };
  if (underline) style.ul = { s: underline.attrs.val === 'none' ? 0 : 1 };
  const color = readColor(colorAttributes(child(font, 'color')?.attrs), theme);
  if (color) style.cl = { rgb: color };
  const fill = child(node, 'fill');
  const pattern = child(fill, 'patternFill');
  if (pattern) {
    const foreground = readFillColor(colorAttributes(child(pattern, 'fgColor')?.attrs), theme);
    const background = readFillColor(colorAttributes(child(pattern, 'bgColor')?.attrs), theme);
    const kind = pattern.attrs.patternType;
    const shown = kind === 'none' ? undefined : !kind || kind === 'solid' ? background ?? foreground : foreground ?? background;
    if (shown) style.bg = { rgb: shown };
  } else {
    const stop = child(child(child(fill, 'gradientFill'), 'stop'), 'color');
    const shown = readColor(colorAttributes(stop?.attrs), theme);
    if (shown) style.bg = { rgb: shown };
  }
  const border = child(node, 'border');
  const sides: NonNullable<CellStyle['bd']> = {};
  for (const [name, key] of [['left', 'l'], ['start', 'l'], ['right', 'r'], ['end', 'r'], ['top', 't'], ['bottom', 'b']] as const) {
    const side = child(border, name);
    const line = side?.attrs.style;
    if (line && line !== 'none') sides[key] = { s: BORDER_TO_UNIVER[line] ?? 1, cl: { rgb: readColor(colorAttributes(child(side, 'color')?.attrs), theme) ?? '#000000' } };
  }
  if (Object.keys(sides).length) style.bd = sides;
  return style;
}

type Place = { ranges: GridRange[]; anchor: string; list: string; shift: (formula: string) => string };

function placeOf(ranges: GridRange[], sqref: string): Place {
  const top = Math.min(...ranges.map((range) => range.startRow));
  const left = Math.min(...ranges.map((range) => range.startColumn));
  const first = [...ranges].sort((a, b) => a.startRow - b.startRow || a.startColumn - b.startColumn)[0];
  const fixed = sqref.split(/\s+/).filter(Boolean).map((part) => {
    const area = parseArea(part);
    if (!area) return part;
    const corner = (cell: { row: number; column: number }) => cellName(cell.row, cell.column).replace(/([A-Z]+)(\d+)/, '$$$1$$$2');
    return area.single ? corner(area.start) : `${corner(area.start)}:${corner(area.end)}`;
  });
  return {
    ranges,
    anchor: cellName(first.startRow, first.startColumn),
    list: fixed.join(','),
    shift: (formula) => `=${offsetFormula(formulaFromExcel(formula.trim().replace(/^=/, '')), first.startRow - top, first.startColumn - left)}`,
  };
}

const quoted = (text: string) => `"${text.replaceAll('"', '""')}"`;
const literalOf = (formula: string) => (/^"(?:[^"]|"")*"$/.test(formula.trim()) ? formula.trim().slice(1, -1).replaceAll('""', '"') : undefined);
const cased = (text: string) => text.toLowerCase() !== text.toUpperCase();

type Reading = { rule: FormatRule; fallback?: { kind: FallbackKind; rule: FormatRule } };

const formulaRule = (formula: string, style: CellStyle): FormatRule => ({ type: 'highlightCell', subType: 'formula', value: formula.startsWith('=') ? formula : `=${formula}`, style: style as FormatRule['style'] });
const COMPARISONS: Record<string, string> = { equal: '=', notEqual: '<>', greaterThan: '>', greaterThanOrEqual: '>=', lessThan: '<', lessThanOrEqual: '<=' };

function textReading(operator: string, value: string, style: CellStyle, anchor: string): Reading {
  const text = quoted(value);
  const formula = {
    containsText: `NOT(ISERROR(SEARCH(${text},${anchor})))`,
    notContainsText: `ISERROR(SEARCH(${text},${anchor}))`,
    beginsWith: `LEFT(${anchor},LEN(${text}))=${text}`,
    endsWith: `RIGHT(${anchor},LEN(${text}))=${text}`,
    equal: `${anchor}=${text}`,
    notEqual: `${anchor}<>${text}`,
  }[operator]!;
  const exact = formulaRule(formula, style);
  if (/[*?~]/.test(value) && operator.endsWith('ontainsText')) return { rule: exact };
  const rule: FormatRule = { type: 'highlightCell', subType: 'text', operator, value, style: style as FormatRule['style'] };
  return cased(value) ? { rule, fallback: { kind: 'letterCase', rule: exact } } : { rule };
}

function highlightReading(node: XmlNode, formulas: string[], style: CellStyle, place: Place): Reading | null {
  const { anchor, list, shift } = place;
  const look = style as FormatRule['style'];
  const highlight = (rule: Partial<FormatRule>): Reading => ({ rule: { type: 'highlightCell', ...rule, style: look } });
  const written = formulas[0] === undefined ? null : { rule: formulaRule(shift(formulas[0]), style) };
  const operator = node.attrs.operator ?? '';
  switch (node.attrs.type) {
    case 'cellIs': {
      const ranged = operator === 'between' || operator === 'notBetween';
      const wanted = formulas.slice(0, ranged ? 2 : 1);
      if (wanted.length < (ranged ? 2 : 1) || (!ranged && !COMPARISONS[operator])) return null;
      if (wanted.every(numberText)) return highlight({ subType: 'number', operator, value: ranged ? wanted.map(Number) : Number(wanted[0]) });
      const literal = ranged ? undefined : literalOf(wanted[0]);
      if (literal && (operator === 'equal' || operator === 'notEqual')) return textReading(operator, literal, style, anchor);
      const values = wanted.map((formula) => shift(formula).slice(1));
      if (!ranged) return { rule: formulaRule(`${anchor}${COMPARISONS[operator]}${/^(?:[\w$.!']+|"[^"]*"|[\w.]+\([^()]*\))$/.test(values[0]) ? values[0] : `(${values[0]})`}`, style) };
      const inside = `AND(${anchor}>=MIN(${values[0]},${values[1]}),${anchor}<=MAX(${values[0]},${values[1]}))`;
      return { rule: formulaRule(operator === 'between' ? inside : `NOT(${inside})`, style) };
    }
    case 'containsText':
    case 'notContainsText':
    case 'beginsWith':
    case 'endsWith': {
      const text = node.attrs.text;
      if (text && (!formulas.length || formulas[0].includes(quoted(text)))) return textReading(node.attrs.type, text, style, anchor);
      return written;
    }
    case 'containsBlanks':
    case 'notContainsBlanks':
    case 'containsErrors':
    case 'notContainsErrors': return highlight({ subType: 'text', operator: node.attrs.type, value: '' });
    case 'timePeriod': return node.attrs.timePeriod ? highlight({ subType: 'timePeriod', operator: node.attrs.timePeriod }) : written;
    case 'duplicateValues':
    case 'uniqueValues': return highlight({ subType: node.attrs.type });
    case 'top10': {
      const value = Number(node.attrs.rank ?? 10);
      const isBottom = enabled(node.attrs.bottom);
      const isPercent = enabled(node.attrs.percent);
      const reading = highlight({ subType: 'rank', isBottom, isPercent, value });
      if (isBottom && !isPercent) reading.fallback = { kind: 'shortList', rule: formulaRule(`AND(ISNUMBER(${anchor}),${anchor}<=SMALL((${list}),MIN(${value},COUNT(${list}))))`, style) };
      return reading;
    }
    case 'aboveAverage': {
      const above = enabled(node.attrs.aboveAverage, true);
      const equal = enabled(node.attrs.equalAverage);
      const deviations = Number(node.attrs.stdDev ?? 0);
      const compare = `${above ? '>' : '<'}${equal ? '=' : ''}`;
      if (deviations) return { rule: formulaRule(`AND(ISNUMBER(${anchor}),${anchor}${compare}AVERAGE(${list})${above ? '+' : '-'}${deviations}*STDEV.P(${list}))`, style) };
      return highlight({ subType: 'average', operator: `${above ? 'greater' : 'less'}Than${equal ? 'OrEqual' : ''}` });
    }
    case 'expression': return written;
    default: return null;
  }
}

function threshold(node: XmlNode | undefined, place: Place): ValueConfig | null {
  if (!node) return null;
  const raw = child(node, 'f')?.text ?? node.attrs.val ?? '';
  const type = node.attrs.type;
  switch (type) {
    case 'min':
    case 'max': return { type };
    case 'autoMin': return { type: 'formula', value: `=MIN(0,${place.list})` };
    case 'autoMax': return { type: 'formula', value: `=MAX(0,${place.list})` };
    case 'formula': return raw ? { type, value: place.shift(raw) } : null;
    case 'num': return numberText(raw) ? { type, value: Number(raw) } : raw ? { type: 'formula', value: place.shift(raw) } : null;
    case 'percent':
    case 'percentile': return numberText(raw) ? { type, value: Number(raw) } : null;
    default: return null;
  }
}

const withReach = (value: ValueConfig, list: string): ValueConfig => (value.type === 'max' ? { type: 'formula', value: `=MAX(${list})` } : value);

function scaleReading(node: XmlNode, companion: XmlNode | undefined, theme: readonly string[], place: Place): Reading | null {
  const color = (entry: XmlNode | undefined) => readColor(colorAttributes(entry?.attrs), theme);
  if (node.attrs.type === 'colorScale') {
    const scale = child(node, 'colorScale');
    const values = childrenOf(scale, 'cfvo').map((entry) => threshold(entry, place));
    const colors = childrenOf(scale, 'color').map(color);
    if (values.length < 2 || values.length > 3 || values.length !== colors.length || values.includes(null) || colors.includes(undefined)) return null;
    const build = (reach: boolean): FormatRule => ({ type: 'colorScale', config: values.map((value, index) => ({ index, color: colors[index]!, value: reach ? withReach(value!, place.list) : value! })) });
    return { rule: build(false), ...(values.some((value) => value!.type === 'max') && { fallback: { kind: 'negativeMax' as const, rule: build(true) } }) };
  }
  if (node.attrs.type === 'dataBar') {
    const plain = child(node, 'dataBar');
    const detailed = child(companion, 'dataBar') ?? (localName(node.name) !== node.name ? plain : undefined);
    const [min, max] = childrenOf(detailed ?? plain, 'cfvo').map((entry) => threshold(entry, place));
    const positiveColor = color(child(plain, 'color')) ?? color(child(detailed, 'fillColor'));
    if (!min || !max || !positiveColor) return null;
    const negative = detailed && !enabled(detailed.attrs.negativeBarColorSameAsPositive) ? color(child(detailed, 'negativeFillColor')) : undefined;
    const isShowValue = enabled(plain?.attrs.showValue, true) && enabled(detailed?.attrs.showValue, true);
    const build = (reach: boolean): FormatRule => ({ type: 'dataBar', isShowValue, config: { min, max: reach ? withReach(max, place.list) : max, isGradient: enabled(detailed?.attrs.gradient, true), positiveColor, nativeColor: negative ?? positiveColor } });
    return { rule: build(false), ...(max.type === 'max' && { fallback: { kind: 'negativeMax' as const, rule: build(true) } }) };
  }
  const icons = child(node, 'iconSet');
  if (node.attrs.type !== 'iconSet' || !icons) return null;
  const set = icons.attrs.iconSet ?? '3TrafficLights1';
  const thresholds = childrenOf(icons, 'cfvo');
  const count = thresholds.length;
  const chosen = childrenOf(icons, 'cfIcon');
  const reversed = enabled(icons.attrs.reverse);
  if (count < 3 || (!chosen.length && count !== Number(set[0])) || (chosen.length && chosen.length !== count)) return null;
  const config: { operator: string; value: ValueConfig; iconType: string; iconId: string }[] = [];
  for (let at = count - 1; at >= 0; at -= 1) {
    const value = threshold(thresholds[at], place);
    if (!value) return null;
    const picked = reversed ? count - 1 - at : at;
    const iconType = chosen[picked]?.attrs.iconSet ?? set;
    const position = chosen.length ? Number(chosen[picked].attrs.iconId ?? 0) : picked;
    const none = iconType === 'NoIcons';
    config.push({ operator: thresholds[at].attrs.gte === '0' ? 'greaterThan' : 'greaterThanOrEqual', value, iconType: none ? EMPTY_ICON : iconType, iconId: none ? '' : String(ASCENDING_ICON_SETS.has(iconType) ? position : Number(iconType[0]) - 1 - position) });
  }
  return { rule: { type: 'iconSet', isShowValue: enabled(icons.attrs.showValue, true), config } };
}

export function readConditionalFormats(xml: string, styles: FormatStyles, rowCount: number, columnCount: number, prefix: string): SourceFormat[] {
  if (!xml.includes('cfRule')) return [];
  const companions = new Map<string, string>();
  const blocks: { open: string; sqref: string; extended: boolean; rules: string[] }[] = [];
  for (const [, open, body] of xml.matchAll(BLOCK)) blocks.push({ open, sqref: readAttribute(open, 'sqref') ?? '', extended: false, rules: body.match(RULE) ?? [] });
  for (const [, open, body] of xml.matchAll(EXTENDED_BLOCK)) {
    const rules: string[] = [];
    for (const rule of body.match(EXTENDED_RULE) ?? []) {
      if (readAttribute(rule, 'priority') === undefined) companions.set(readAttribute(rule, 'id') ?? '', `${open}${rule}${/<xm:sqref>[^<]*<\/xm:sqref>/.exec(body)?.[0] ?? ''}</x14:conditionalFormatting>`);
      else rules.push(rule);
    }
    if (rules.length) blocks.push({ open, sqref: /<xm:sqref>([^<]*)<\/xm:sqref>/.exec(body)?.[1] ?? '', extended: true, rules });
  }
  const looks = new Map<string, CellStyle>();
  const lookOf = (differential: string | undefined) => {
    const key = differential ?? '';
    if (!looks.has(key)) looks.set(key, differentialLook(differential, styles.theme));
    return looks.get(key)!;
  };
  const found: SourceFormat[] = [];
  for (const { open, sqref, extended, rules } of blocks) {
    const ranges = readRanges(sqref, rowCount, columnCount);
    const place = ranges.length ? placeOf(ranges, sqref) : undefined;
    for (const rule of rules) {
      const node = parseXml(rule).children[0];
      const priority = Number(node.attrs.priority ?? 0);
      const companion = companions.get(/<x14:id>([^<]*)<\/x14:id>/.exec(rule)?.[1] ?? '\n');
      const differential = extended ? /<x14:dxf\b[^>]*?(?:\/>|>[\s\S]*?<\/x14:dxf>)/.exec(rule)?.[0] : node.attrs.dxfId === undefined ? undefined : styles.differentials[Number(node.attrs.dxfId)];
      const source: SourceFormat = { id: `${prefix}-${priority}`, priority, extended, open, sqref, xml: rule, companion, differential };
      if (place) {
        const formulas = childrenOf(node, extended ? 'f' : 'formula').map((entry) => entry.text);
        const detail = companion ? parseXml(/<x14:cfRule\b[\s\S]*<\/x14:cfRule>/.exec(companion)?.[0] ?? '').children[0] : undefined;
        const reading = scaleReading(node, detail, styles.theme, place) ?? highlightReading(node, formulas, lookOf(differential), place);
        const format = (item: FormatRule): ConditionalFormat & { cfId: string } => ({ cfId: source.id, ranges, stopIfTrue: item.type === 'highlightCell' && enabled(node.attrs.stopIfTrue), rule: item });
        if (reading) source.model = format(reading.rule);
        if (reading?.fallback) source.fallback = { kind: reading.fallback.kind, model: format(reading.fallback.rule) };
      }
      found.push(source);
    }
  }
  return found.sort((a, b) => a.priority - b.priority);
}

const CHECK_LIMIT = 5_000_000;

export function shownFormats(sources: readonly SourceFormat[], sheet: SheetData): ConditionalFormat[] {
  const wanting = sources.filter((source) => source.fallback);
  const cells: { row: number; column: number; value: string | number }[] = [];
  if (wanting.length) {
    for (const [row, columns] of Object.entries(sheet.cellData)) {
      for (const [column, cell] of Object.entries(columns ?? {})) {
        if (typeof cell?.v === 'string' || (typeof cell?.v === 'number' && cell.t === 2)) cells.push({ row: Number(row), column: Number(column), value: cell.v });
      }
    }
  }
  const affordable = wanting.length * cells.length <= CHECK_LIMIT;
  const inside = (model: ConditionalFormat) => cells.filter((cell) => model.ranges.some((range) => cell.row >= range.startRow && cell.row <= range.endRow && cell.column >= range.startColumn && cell.column <= range.endColumn));
  const needsFallback = ({ fallback, model }: SourceFormat) => {
    if (!fallback || !affordable) return false;
    const covered = inside(model!);
    if (fallback.kind === 'letterCase') {
      const text = String(model!.rule.value);
      const lowered = text.toLowerCase();
      return covered.some(({ value }) => typeof value === 'string' && value.toLowerCase().includes(lowered) && !value.includes(text));
    }
    const numbers = covered.filter((cell) => typeof cell.value === 'number');
    if (fallback.kind === 'shortList') return numbers.length < Number(model!.rule.value);
    return numbers.length > 0 && numbers.every((cell) => Number(cell.value) < 0);
  };
  return sources.flatMap((source) => (source.model ? [needsFallback(source) ? source.fallback!.model : source.model] : []));
}

export const usesReferences = (xml: string) => {
  const node = parseXml(xml).children[0];
  const texts: string[] = [];
  const visit = (entry: XmlNode) => {
    if (['formula', 'f'].includes(localName(entry.name))) texts.push(entry.text);
    if (localName(entry.name) === 'cfvo' && entry.attrs.val) texts.push(entry.attrs.val);
    entry.children.forEach(visit);
  };
  if (node) visit(node);
  return texts.some((text) => tokenizeFormula(text).some((token) => token.kind === 'ref'));
};
