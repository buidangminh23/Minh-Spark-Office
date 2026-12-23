import type { CellStyle } from './sheetTypes';
import { cellName } from './sheetShift';
import { BORDER_FROM_UNIVER, toArgb } from './xlsxColors';
import type { GridRange } from './xlsxExtras';
import { formatArea, offsetFormula, parseArea } from './xlsxFormula';
import { escapeXml } from './xlsxRewrite';

type StyleBase = { bl?: number; it?: number; ul?: { s?: number }; st?: { s?: number }; cl?: { rgb?: string | null } | null; bg?: { rgb?: string | null } | null; bd?: CellStyle['bd'] | null };
export type ValueConfig = { type: string; value?: number | string };
export type FormatRule = {
  type: string;
  subType?: string;
  operator?: string;
  value?: unknown;
  style?: StyleBase;
  isBottom?: boolean;
  isPercent?: boolean;
  isShowValue?: boolean;
  config?: unknown;
};
type RuleXml = { attributes: string; body: string; styled: boolean; companion?: string; extended?: boolean };
type ReadFormula = (formula: string) => string;

export type ConditionalFormat = { cfId?: string; ranges: GridRange[]; stopIfTrue?: boolean; rule: FormatRule };

const TIME_PERIODS: Record<string, string> = {
  today: 'FLOOR(@,1)=TODAY()',
  yesterday: 'FLOOR(@,1)=TODAY()-1',
  tomorrow: 'FLOOR(@,1)=TODAY()+1',
  last7Days: 'AND(TODAY()-FLOOR(@,1)<=6,FLOOR(@,1)<=TODAY())',
  thisMonth: 'AND(MONTH(@)=MONTH(TODAY()),YEAR(@)=YEAR(TODAY()))',
  lastMonth: 'AND(MONTH(@)=MONTH(EDATE(TODAY(),0-1)),YEAR(@)=YEAR(EDATE(TODAY(),0-1)))',
  nextMonth: 'AND(MONTH(@)=MONTH(EDATE(TODAY(),0+1)),YEAR(@)=YEAR(EDATE(TODAY(),0+1)))',
  thisWeek: 'AND(TODAY()-ROUNDDOWN(@,0)<=WEEKDAY(TODAY())-1,ROUNDDOWN(@,0)-TODAY()<=7-WEEKDAY(TODAY()))',
  lastWeek: 'AND(TODAY()-ROUNDDOWN(@,0)>=(WEEKDAY(TODAY())),TODAY()-ROUNDDOWN(@,0)<(WEEKDAY(TODAY())+7))',
  nextWeek: 'AND(ROUNDDOWN(@,0)-TODAY()>(7-WEEKDAY(TODAY())),ROUNDDOWN(@,0)-TODAY()<(15-WEEKDAY(TODAY())))',
};

const ICON_SETS = /^(?:3(?:Arrows|ArrowsGray|Flags|Signs|Symbols2?|TrafficLights[12])|4(?:Arrows|ArrowsGray|RedToBlack|Rating|TrafficLights)|5(?:Arrows|ArrowsGray|Rating|Quarters))$/;
const EXTENDED_ICON_SETS = /^(?:3Stars|3Triangles|5Boxes)$/;
export const ASCENDING_ICON_SETS = new Set(['4Rating', '5Rating']);
export const EMPTY_ICON = 'EMPTY_ICON_TYPE';
const FACE_ICONS = '_5Felling';

const argb = toArgb;
const toggled = (name: string, value: number | undefined) => (value === undefined ? '' : value ? `<${name}/>` : `<${name} val="0"/>`);

function borderXml(border: StyleBase['bd']) {
  const side = (name: string, line: { s: number; cl?: { rgb?: string } } | null | undefined) =>
    (line?.s ? `<${name} style="${BORDER_FROM_UNIVER[line.s] ?? 'thin'}"><color rgb="${argb(line.cl?.rgb) ?? 'FF000000'}"/></${name}>` : '');
  const sides = side('left', border?.l) + side('right', border?.r) + side('top', border?.t) + side('bottom', border?.b);
  return sides && `<border>${sides}</border>`;
}

export function differentialStyle(style: StyleBase | undefined, source = '') {
  const color = argb(style?.cl?.rgb);
  const fill = argb(style?.bg?.rgb);
  const kept = (name: string) => new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`).exec(source)?.[0] ?? '';
  const font = `${toggled('b', style?.bl)}${toggled('i', style?.it)}${toggled('strike', style?.st?.s)}${style?.ul?.s ? '<u/>' : style?.ul ? '<u val="none"/>' : ''}${color ? `<color rgb="${color}"/>` : ''}`;
  return `<dxf>${font && `<font>${font}</font>`}${kept('numFmt')}${fill ? `<fill><patternFill patternType="solid"><fgColor rgb="${fill}"/><bgColor rgb="${fill}"/></patternFill></fill>` : ''}${kept('alignment')}${borderXml(style?.bd)}${kept('protection')}</dxf>`;
}

function averageArea(ranges: readonly string[]) {
  return ranges.map((range) => {
    const area = parseArea(range);
    if (!area) return range;
    for (const cell of [area.start, area.end]) { cell.rowFixed = true; cell.columnFixed = true; }
    return formatArea(area);
  }).join(',');
}

const styled = (attributes: string, ...formulas: string[]): RuleXml => ({ attributes, body: formulas.map((formula) => `<formula>${escapeXml(formula)}</formula>`).join(''), styled: true });

function textRule(rule: FormatRule, anchor: string): RuleXml | null {
  const value = String(rule.value ?? '');
  const literal = `"${value.replaceAll('"', '""')}"`;
  const matching = (type: string, operator: string, formula: string) => styled(`type="${type}" operator="${operator}" text="${escapeXml(value)}"`, formula);
  const blank = styled('type="containsBlanks"', `LEN(TRIM(${anchor}))=0`);
  const filled = styled('type="notContainsBlanks"', `LEN(TRIM(${anchor}))>0`);
  switch (rule.operator) {
    case 'containsText': return matching('containsText', 'containsText', `NOT(ISERROR(SEARCH(${literal},${anchor})))`);
    case 'notContainsText': return matching('notContainsText', 'notContains', `ISERROR(SEARCH(${literal},${anchor}))`);
    case 'beginsWith': return matching('beginsWith', 'beginsWith', `LEFT(${anchor},LEN(${literal}))=${literal}`);
    case 'endsWith': return matching('endsWith', 'endsWith', `RIGHT(${anchor},LEN(${literal}))=${literal}`);
    case 'equal': return value ? styled('type="cellIs" operator="equal"', literal) : blank;
    case 'notEqual': return value ? styled('type="cellIs" operator="notEqual"', literal) : filled;
    case 'containsBlanks': return blank;
    case 'notContainsBlanks': return filled;
    case 'containsErrors': return styled('type="containsErrors"', `ISERROR(${anchor})`);
    case 'notContainsErrors': return styled('type="notContainsErrors"', `NOT(ISERROR(${anchor}))`);
    default: return null;
  }
}

function highlightRule(rule: FormatRule, ranges: readonly string[], read: ReadFormula, anchor: string): RuleXml | null {
  switch (rule.subType) {
    case 'text': return textRule(rule, anchor);
    case 'number': {
      const values = (Array.isArray(rule.value) ? rule.value : [rule.value]).filter((value) => value !== undefined && value !== null && value !== '').map(String);
      const wanted = rule.operator === 'between' || rule.operator === 'notBetween' ? 2 : 1;
      if (!rule.operator || values.length < wanted) return null;
      return styled(`type="cellIs" operator="${escapeXml(rule.operator)}"`, ...values.slice(0, wanted).map((value) => (value.startsWith('=') ? read(value) : value)));
    }
    case 'timePeriod': {
      const formula = TIME_PERIODS[rule.operator ?? ''];
      return formula ? styled(`type="timePeriod" timePeriod="${rule.operator}"`, formula.replaceAll('@', anchor)) : null;
    }
    case 'duplicateValues':
    case 'uniqueValues': return styled(`type="${rule.subType}"`);
    case 'rank': return styled(`type="top10"${rule.isPercent ? ' percent="1"' : ''}${rule.isBottom ? ' bottom="1"' : ''} rank="${Math.max(1, Math.round(Number(rule.value) || 10))}"`);
    case 'average': {
      const operator = rule.operator ?? 'greaterThan';
      if (operator === 'equal' || operator === 'notEqual') return styled('type="expression"', `${anchor}${operator === 'equal' ? '=' : '<>'}AVERAGE(${averageArea(ranges)})`);
      return styled(`type="aboveAverage"${operator.startsWith('less') ? ' aboveAverage="0"' : ''}${operator.endsWith('OrEqual') ? ' equalAverage="1"' : ''}`);
    }
    case 'formula': return rule.value ? styled('type="expression"', read(String(rule.value))) : null;
    default: return null;
  }
}

function threshold(value: ValueConfig, read: ReadFormula, exclusive = false) {
  const text = value.type === 'formula' ? read(String(value.value ?? '')) : String(value.value ?? 0);
  return `<cfvo type="${escapeXml(value.type)}"${value.type === 'min' || value.type === 'max' ? '' : ` val="${escapeXml(text)}"`}${exclusive ? ' gte="0"' : ''}/>`;
}

function extendedThreshold(value: ValueConfig, read: ReadFormula, exclusive = false) {
  if (value.type === 'min' || value.type === 'max') return `<x14:cfvo type="${value.type}"/>`;
  const text = value.type === 'formula' ? read(String(value.value ?? '')) : String(value.value ?? 0);
  return `<x14:cfvo type="${escapeXml(value.type)}"${exclusive ? ' gte="0"' : ''}><xm:f>${escapeXml(text)}</xm:f></x14:cfvo>`;
}

type IconLevel = { operator: string; value: ValueConfig; iconType: string; iconId: string };

const iconSize = (type: string) => Number(type.replace('_', '')[0]);
const filePosition = ({ iconType, iconId }: IconLevel) => (ASCENDING_ICON_SETS.has(iconType) ? Number(iconId) : iconSize(iconType) - 1 - Number(iconId));

function iconRule(rule: FormatRule, read: ReadFormula, hidden: string): RuleXml | null {
  const levels = ((rule.config ?? []) as IconLevel[]).map((level) => (level.iconType === FACE_ICONS ? { ...level, iconType: '5Arrows' } : level)).reverse();
  if (levels.length < 3 || levels.length > 5) return null;
  if (levels.some((level) => level.iconType !== EMPTY_ICON && !ICON_SETS.test(level.iconType) && !EXTENDED_ICON_SETS.test(level.iconType))) return null;
  const set = levels[0].iconType;
  const uniform = levels.every((level) => level.iconType === set) && set !== EMPTY_ICON && iconSize(set) === levels.length;
  const forward = uniform && levels.every((level, index) => filePosition(level) === index);
  const backward = uniform && levels.every((level, index) => filePosition(level) === levels.length - 1 - index);
  const limits = (write: typeof threshold, first: string) => first + levels.slice(1).map((level) => write(level.value, read, level.operator === 'greaterThan')).join('');
  const reverse = backward ? ' reverse="1"' : '';
  if ((forward || backward) && ICON_SETS.test(set)) return { attributes: 'type="iconSet"', body: `<iconSet iconSet="${set}"${hidden}${reverse}>${limits(threshold, '<cfvo type="percent" val="0"/>')}</iconSet>`, styled: false };
  const custom = !forward && !backward;
  const base = custom ? `${levels.length}${levels.length === 3 ? 'TrafficLights1' : 'Arrows'}` : set;
  const icons = custom ? levels.map((level) => (level.iconType === EMPTY_ICON ? '<x14:cfIcon iconSet="NoIcons" iconId="0"/>' : `<x14:cfIcon iconSet="${level.iconType}" iconId="${filePosition(level)}"/>`)).join('') : '';
  return { attributes: 'type="iconSet"', body: `<x14:iconSet iconSet="${base}"${hidden}${reverse}${custom ? ' custom="1"' : ''}>${limits(extendedThreshold, '<x14:cfvo type="percent"><xm:f>0</xm:f></x14:cfvo>')}${icons}</x14:iconSet>`, styled: false, extended: true };
}

function scaleRule(rule: FormatRule, read: ReadFormula): RuleXml | null {
  const hidden = rule.isShowValue === false ? ' showValue="0"' : '';
  if (rule.type === 'colorScale') {
    const stops = [...((rule.config ?? []) as { index: number; color: string; value: ValueConfig }[])].sort((a, b) => a.index - b.index).slice(0, 3);
    if (stops.length < 2) return null;
    const colors = stops.map((stop) => `<color rgb="${argb(stop.color) ?? 'FFFFFFFF'}"/>`).join('');
    return { attributes: 'type="colorScale"', body: `<colorScale>${stops.map((stop) => threshold(stop.value, read)).join('')}${colors}</colorScale>`, styled: false };
  }
  if (rule.type === 'dataBar') {
    const config = rule.config as { min?: ValueConfig; max?: ValueConfig; positiveColor?: string; nativeColor?: string; isGradient?: boolean } | undefined;
    if (!config?.min || !config.max) return null;
    const positive = argb(config.positiveColor) ?? 'FF638EC6';
    const negative = argb(config.nativeColor) ?? positive;
    const colors = negative === positive ? '' : `<x14:negativeFillColor rgb="${negative}"/>`;
    return {
      attributes: 'type="dataBar"',
      body: `<dataBar${hidden}>${threshold(config.min, read)}${threshold(config.max, read)}<color rgb="${positive}"/></dataBar>`,
      styled: false,
      companion: `<x14:dataBar minLength="0" maxLength="100"${hidden}${config.isGradient === false ? ' gradient="0"' : ''}${colors ? '' : ' negativeBarColorSameAsPositive="1"'}>${extendedThreshold(config.min, read)}${extendedThreshold(config.max, read)}${colors}<x14:axisColor rgb="FF000000"/></x14:dataBar>`,
    };
  }
  return rule.type === 'iconSet' ? iconRule(rule, read, hidden) : null;
}

export function formatRuleXml(rule: FormatRule, ranges: readonly string[], read: ReadFormula) {
  const starts = ranges.flatMap((range) => parseArea(range)?.start ?? []);
  const first = [...starts].sort((a, b) => a.row - b.row || a.column - b.column)[0] ?? { row: 0, column: 0 };
  const corner = { row: first.row, column: Math.min(first.column, ...starts.map((start) => start.column)) };
  const fromCorner = (formula: string) => offsetFormula(read(formula), 0, corner.column - first.column);
  return rule.type === 'highlightCell' ? highlightRule(rule, ranges, fromCorner, cellName(corner.row, corner.column)) : scaleRule(rule, fromCorner);
}

