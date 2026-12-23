import type { GridRange } from './xlsxExtras';
import { formatArea, parseArea } from './xlsxFormula';
import { escapeXml } from './xlsxRewrite';

type StyleBase = { bl?: number; it?: number; ul?: { s?: number }; st?: { s?: number }; cl?: { rgb?: string | null } | null; bg?: { rgb?: string | null } | null };
type ValueConfig = { type: string; value?: number | string };
type FormatRule = {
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
type RuleXml = { attributes: string; body: string; styled: boolean };
type ReadFormula = (formula: string) => string;

export type ConditionalFormat = { ranges: GridRange[]; stopIfTrue?: boolean; rule: FormatRule };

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

function argb(rgb: string | null | undefined) {
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(rgb ?? '')?.[1];
  if (hex) return `FF${(hex.length === 3 ? [...hex].map((char) => char + char).join('') : hex).toUpperCase()}`;
  const channels = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(rgb ?? '');
  return channels ? `FF${channels.slice(1, 4).map((value) => Math.min(255, Number(value)).toString(16).padStart(2, '0')).join('').toUpperCase()}` : undefined;
}

export function differentialStyle(style: StyleBase | undefined) {
  const color = argb(style?.cl?.rgb);
  const fill = argb(style?.bg?.rgb);
  const font = `${style?.bl ? '<b/>' : ''}${style?.it ? '<i/>' : ''}${style?.st?.s ? '<strike/>' : ''}${style?.ul?.s ? '<u/>' : ''}${color ? `<color rgb="${color}"/>` : ''}`;
  return `<dxf>${font && `<font>${font}</font>`}${fill ? `<fill><patternFill patternType="solid"><fgColor rgb="${fill}"/><bgColor rgb="${fill}"/></patternFill></fill>` : ''}</dxf>`;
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

function highlightRule(rule: FormatRule, ranges: readonly string[], read: ReadFormula): RuleXml | null {
  const anchor = ranges[0].split(':')[0];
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

function scaleRule(rule: FormatRule, read: ReadFormula): RuleXml | null {
  const hidden = rule.isShowValue === false ? ' showValue="0"' : '';
  if (rule.type === 'colorScale') {
    const stops = [...((rule.config ?? []) as { index: number; color: string; value: ValueConfig }[])].sort((a, b) => a.index - b.index).slice(0, 3);
    if (stops.length < 2) return null;
    const colors = stops.map((stop) => `<color rgb="${argb(stop.color) ?? 'FFFFFFFF'}"/>`).join('');
    return { attributes: 'type="colorScale"', body: `<colorScale>${stops.map((stop) => threshold(stop.value, read)).join('')}${colors}</colorScale>`, styled: false };
  }
  if (rule.type === 'dataBar') {
    const config = rule.config as { min?: ValueConfig; max?: ValueConfig; positiveColor?: string } | undefined;
    if (!config?.min || !config.max) return null;
    return { attributes: 'type="dataBar"', body: `<dataBar${hidden}>${threshold(config.min, read)}${threshold(config.max, read)}<color rgb="${argb(config.positiveColor) ?? 'FF638EC6'}"/></dataBar>`, styled: false };
  }
  const icons = (rule.config ?? []) as { operator: string; value: ValueConfig; iconType: string; iconId: string }[];
  const set = icons[0]?.iconType ?? '';
  if (rule.type !== 'iconSet' || !ICON_SETS.test(set) || icons.length !== Number(set[0])) return null;
  const limits = icons.slice(0, -1).reverse().map((icon) => threshold(icon.value, read, icon.operator === 'greaterThan')).join('');
  const reversed = Number(icons[0].iconId) > Number(icons[icons.length - 1].iconId) ? ' reverse="1"' : '';
  return { attributes: 'type="iconSet"', body: `<iconSet iconSet="${set}"${hidden}${reversed}><cfvo type="percent" val="0"/>${limits}</iconSet>`, styled: false };
}

export const formatRuleXml = (rule: FormatRule, ranges: readonly string[], read: ReadFormula) =>
  (rule.type === 'highlightCell' ? highlightRule(rule, ranges, read) : scaleRule(rule, read));
