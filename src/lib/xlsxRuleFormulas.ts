import { cellName } from './sheetShift';
import { tokenizeFormula } from './xlsxFormula';
import type { Range, SheetRule } from './xlsxRuleModel';

const fixedAreas = (ranges: readonly Range[]) => ranges.map(({ top, bottom, left, right }) => {
  const fixed = (row: number, column: number) => cellName(row, column).replace(/([A-Z]+)(\d+)/, '$$$1$$$2');
  return top === bottom && left === right ? fixed(top, left) : `${fixed(top, left)}:${fixed(bottom, right)}`;
});

export type Anchor = { top: number; left: number };

const PERIOD_FORMULAS: Record<string, (cell: string) => string> = {
  today: (cell) => `FLOOR(${cell},1)=TODAY()`,
  yesterday: (cell) => `FLOOR(${cell},1)=TODAY()-1`,
  tomorrow: (cell) => `FLOOR(${cell},1)=TODAY()+1`,
  last7Days: (cell) => `AND(TODAY()-FLOOR(${cell},1)<=6,FLOOR(${cell},1)<=TODAY())`,
  thisWeek: (cell) => `AND(TODAY()-ROUNDDOWN(${cell},0)<=WEEKDAY(TODAY())-1,ROUNDDOWN(${cell},0)-TODAY()<=7-WEEKDAY(TODAY()))`,
  lastWeek: (cell) => `AND(TODAY()-ROUNDDOWN(${cell},0)>=WEEKDAY(TODAY()),TODAY()-ROUNDDOWN(${cell},0)<WEEKDAY(TODAY())+7)`,
  nextWeek: (cell) => `AND(ROUNDDOWN(${cell},0)-TODAY()>7-WEEKDAY(TODAY()),ROUNDDOWN(${cell},0)-TODAY()<15-WEEKDAY(TODAY()))`,
  thisMonth: (cell) => `AND(MONTH(${cell})=MONTH(TODAY()),YEAR(${cell})=YEAR(TODAY()))`,
  lastMonth: (cell) => `AND(MONTH(${cell})=MONTH(TODAY()-DAY(TODAY())),YEAR(${cell})=YEAR(TODAY()-DAY(TODAY())))`,
  nextMonth: (cell) => `AND(MONTH(${cell})=MONTH(DATE(YEAR(TODAY()),MONTH(TODAY())+1,1)),YEAR(${cell})=YEAR(DATE(YEAR(TODAY()),MONTH(TODAY())+1,1)))`,
};

export function wordedFormula(rule: SheetRule, anchor: Anchor): string | undefined {
  const cell = cellName(anchor.top, anchor.left);
  const text = `"${(rule.text ?? '').replaceAll('"', '""')}"`;
  switch (rule.type) {
    case 'containsText': return `NOT(ISERROR(SEARCH(${text},${cell})))`;
    case 'notContainsText': return `ISERROR(SEARCH(${text},${cell}))`;
    case 'beginsWith': return `LEFT(${cell},LEN(${text}))=${text}`;
    case 'endsWith': return `RIGHT(${cell},LEN(${text}))=${text}`;
    case 'containsBlanks': return `LEN(TRIM(${cell}))=0`;
    case 'notContainsBlanks': return `LEN(TRIM(${cell}))>0`;
    case 'containsErrors': return `ISERROR(${cell})`;
    case 'notContainsErrors': return `NOT(ISERROR(${cell}))`;
    case 'timePeriod': return PERIOD_FORMULAS[rule.period ?? '']?.(cell);
    default: return undefined;
  }
}

export function countedFormula(rule: SheetRule, ranges: readonly Range[], anchor: Anchor): string | undefined {
  const cell = cellName(anchor.top, anchor.left);
  const areas = fixedAreas(ranges);
  const counted = areas.map((area) => `COUNTIF(${area},${cell})`).join('+');
  switch (rule.type) {
    case 'duplicateValues': return `AND(${counted}>1,NOT(ISBLANK(${cell})))`;
    case 'uniqueValues': return `AND(${counted}=1,NOT(ISBLANK(${cell})))`;
    case 'aboveAverage': {
      const list = areas.join(',');
      const limit = `AVERAGE(${list})${rule.deviations ? `${rule.below ? '-' : '+'}${rule.deviations}*STDEVP(${list})` : ''}`;
      return `AND(ISNUMBER(${cell}),${cell}${rule.below ? '<' : '>'}${rule.equal ? '=' : ''}${limit})`;
    }
    case 'top10': {
      if (areas.length !== 1) return undefined;
      const rank = rule.rank ?? 10;
      const order = rule.percent ? `MAX(1,INT(COUNT(${areas[0]})*${rank}/100))` : `MIN(${rank},COUNT(${areas[0]}))`;
      return `AND(ISNUMBER(${cell}),${cell}${rule.bottom ? '<' : '>'}=${rule.bottom ? 'SMALL' : 'LARGE'}(${areas[0]},${order}))`;
    }
    default: return undefined;
  }
}

export const fixedFormula = (formula: string) => tokenizeFormula(formula).map((token) => (token.kind === 'ref'
  ? token.prefix + token.text.slice(token.prefix!.length).replace(/\$/g, '').replace(/[A-Za-z]+|\d+/g, (part) => `$${part}`)
  : token.text)).join('');
