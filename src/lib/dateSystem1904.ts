import type JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { localName } from './miniXml';
import type { SheetData, WorkbookData } from './sheetTypes';
import { readRanges } from './xlsxConditionalImport';
import type { GridRange } from './xlsxExtras';
import { joinFormula, parseArea, tokenizeFormula, type FormulaToken } from './xlsxFormula';
import { readRelationships, relsPathOf, resolveTarget } from './xlsxPreserve';
import { resolveCellStyle } from './xlsxShared';
import { applyPatches, escapeXml, parseSpans, part, partsOf, withAttribute, type Patch, type SpanNode } from './xmlSpans';

export const DATE_1904_OFFSET = 1462;

export const calendarFormat = (pattern: string) => {
  const format = pattern.replace(/"[^"]*"|\\.|\[(?![hms]+\])[^\]]*\]/gi, '');
  if (/\[[hms]+\]/i.test(format)) return false;
  return XLSX.SSF.is_date(pattern) && (/[yd]/i.test(format) || /m/i.test(format) && !/[hs]/i.test(format));
};

export const workbookUses1904 = (workbookXml: string) => /<(?:\w+:)?workbookPr\b[^>]*\bdate1904\s*=\s*["'](?:1|true)["']/.test(workbookXml);

type Host = { sheet: SheetData; range: GridRange };

const RULE_PARTS = /<((?:\w+:)?(?:conditionalFormatting|dataValidation|autoFilter))\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1>/g;
const COMPARISONS = new Set(['=', '<>', '<', '>', '<=', '>=']);
const DATE_KEEPING = /^(?:MAX|MIN|INT|TRUNC|LARGE|SMALL|MEDIAN|AVERAGE)$/i;
const PLAIN_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const DATE_DYNAMICS = /^(?:today|yesterday|tomorrow|(?:this|last|next)(?:Week|Month|Quarter|Year)|yearToDate|aboveAverage|belowAverage)$/;

const later = (text: string) => String(Number((Number(text) + DATE_1904_OFFSET).toFixed(10)));

export function dateReader(data: WorkbookData) {
  const calendars = new Map<string, boolean>();
  const known = new Map<string, boolean>();
  const isCalendar = (pattern: string) => {
    if (!calendars.has(pattern)) calendars.set(pattern, calendarFormat(pattern));
    return calendars.get(pattern)!;
  };
  return (sheet: SheetData, { startRow, endRow, startColumn, endColumn }: GridRange): boolean => {
    const key = [sheet.id, startRow, endRow, startColumn, endColumn].join(':');
    const before = known.get(key);
    if (before !== undefined) return before;
    let [dates, others, blankDates] = [0, 0, 0];
    const visit = (columns: SheetData['cellData'][number] | undefined) => {
      for (const [name, cell] of Object.entries(columns ?? {})) {
        const column = Number(name);
        if (!cell || column < startColumn || column > endColumn) continue;
        const pattern = resolveCellStyle(data, cell.s)?.n?.pattern;
        const calendar = !!pattern && isCalendar(pattern);
        if (typeof cell.v !== 'number' || cell.t === 3) blankDates += calendar ? 1 : 0;
        else if (calendar) dates += 1;
        else others += 1;
      }
    };
    if (startRow === endRow) visit(sheet.cellData[startRow]);
    else for (const [row, columns] of Object.entries(sheet.cellData)) if (Number(row) >= startRow && Number(row) <= endRow) visit(columns);
    const found = dates || others ? dates > others : blankDates > 0;
    known.set(key, found);
    return found;
  };
}

type DateReader = ReturnType<typeof dateReader>;

function namedSheet(data: WorkbookData, prefix: string | undefined, own: SheetData): SheetData | undefined {
  if (!prefix) return own;
  const name = prefix.slice(0, -1).replace(/^'|'$/g, '').replaceAll("''", "'").toLowerCase();
  return data.sheetOrder.map((id) => data.sheets[id]).find((sheet) => sheet?.name.toLowerCase() === name);
}

function pointsAtDates(token: FormulaToken | undefined, data: WorkbookData, { sheet, range }: Host, holdsDates: DateReader): boolean {
  if (token?.kind !== 'ref') return false;
  const area = parseArea(token.text.slice(token.prefix?.length ?? 0));
  const target = namedSheet(data, token.prefix, sheet);
  if (!area || !target) return false;
  const followed = area.single && !area.start.rowFixed ? range.endRow - range.startRow : 0;
  return holdsDates(target, { startRow: area.start.row, endRow: area.end.row + followed, startColumn: area.start.column, endColumn: area.end.column });
}

export function laterComparisons(formula: string, data: WorkbookData, host: Host, holdsDates: DateReader): string {
  if (!/\d/.test(formula) || !/[<>=]/.test(formula.slice(1))) return formula;
  const tokens = tokenizeFormula(formula);
  const solid = tokens.flatMap((token, index) => (token.kind === 'space' ? [] : [index]));
  const at = (index: number) => tokens[solid[index]];
  const opens = (index: number) => index < 0 || (index === 0 && at(0).text === '=') || ['(', ','].includes(at(index).text) || COMPARISONS.has(at(index).text);
  const closes = (index: number) => index >= solid.length || [')', ','].includes(at(index).text) || COMPARISONS.has(at(index).text);
  const isNumber = (index: number) => at(index)?.kind === 'text' && PLAIN_NUMBER.test(at(index).text);
  const pastWrapped = (index: number) => (at(index)?.kind === 'func' && DATE_KEEPING.test(at(index).text) && at(index + 1)?.text === '(' && pointsAtDates(at(index + 2), data, host, holdsDates)
    ? solid.findIndex((_, next) => next > index + 2 && at(next).text === ')') + 1 : 0);
  const dateEndingAt = (index: number) => {
    if (pointsAtDates(at(index), data, host, holdsDates)) return opens(index - 1);
    if (at(index)?.text !== ')') return false;
    for (let start = index - 3; start >= 0; start -= 1) if (at(start).kind === 'func') return pastWrapped(start) === index + 1 && opens(start - 1);
    return false;
  };
  const dateStartingAt = (index: number) => {
    if (pointsAtDates(at(index), data, host, holdsDates)) return closes(index + 1);
    const end = pastWrapped(index);
    return end > 0 && closes(end);
  };
  const changed = new Set<number>();
  solid.forEach((_, index) => {
    if (!COMPARISONS.has(at(index).text) || index === 0) return;
    if (isNumber(index + 1) && closes(index + 2) && dateEndingAt(index - 1)) changed.add(solid[index + 1]);
    if (isNumber(index - 1) && opens(index - 2) && dateStartingAt(index + 1)) changed.add(solid[index - 1]);
  });
  return changed.size ? joinFormula(tokens.map((token, index) => (changed.has(index) ? { ...token, text: later(token.text) } : token))) : formula;
}

const named = (node: SpanNode, ...names: string[]): SpanNode[] =>
  [...(names.includes(localName(node.name)) ? [node] : []), ...node.children.flatMap((child) => named(child, ...names))];

export function laterRules(xml: string, data: WorkbookData, sheet: SheetData, holdsDates: DateReader): string {
  return xml.replace(RULE_PARTS, (source) => {
    const root = parseSpans(source);
    if (!root) return source;
    const patches: Patch[] = [];
    const rewrite = (node: SpanNode, text: string) => {
      if (text !== node.text) patches.push({ start: node.inner, end: node.close, text: escapeXml(text) });
    };
    const attribute = (node: SpanNode, names: string[]) => {
      const before = source.slice(node.start, node.inner);
      const after = names.reduce((tag, name) => (PLAIN_NUMBER.test(node.attrs[name] ?? '') ? withAttribute(tag, name, later(node.attrs[name])) : tag), before);
      if (after !== before) patches.push({ start: node.start, end: node.inner, text: after });
    };
    if (localName(root.name) === 'autoFilter') {
      const [area] = readRanges(root.attrs.ref ?? '', sheet.rowCount, sheet.columnCount);
      if (!area) return source;
      for (const column of partsOf(root, 'filterColumn')) {
        const index = area.startColumn + Number(column.attrs.colId ?? 0);
        if (!holdsDates(sheet, { startRow: area.startRow + 1, endRow: area.endRow, startColumn: index, endColumn: index })) continue;
        for (const node of named(column, 'customFilter')) attribute(node, ['val']);
        for (const node of named(column, 'top10')) attribute(node, ['filterVal']);
        for (const node of named(column, 'dynamicFilter')) if (DATE_DYNAMICS.test(node.attrs.type ?? '')) attribute(node, ['val', 'maxVal']);
      }
      return applyPatches(source, patches);
    }
    const ranges = readRanges(root.attrs.sqref ?? part(root, 'sqref')?.text ?? '', sheet.rowCount, sheet.columnCount);
    if (!ranges.length) return source;
    const range = { startRow: Math.min(...ranges.map((item) => item.startRow)), endRow: Math.max(...ranges.map((item) => item.endRow)), startColumn: Math.min(...ranges.map((item) => item.startColumn)), endColumn: Math.max(...ranges.map((item) => item.endColumn)) };
    const host = { sheet, range };
    const onDates = ranges.filter((item) => holdsDates(sheet, item)).length * 2 > ranges.length;
    const value = (node: SpanNode, dates: boolean) => rewrite(node, dates && PLAIN_NUMBER.test(node.text.trim()) ? later(node.text.trim()) : laterComparisons(node.text, data, host, holdsDates));
    if (localName(root.name) === 'dataValidation') {
      const type = root.attrs.type ?? '';
      const compared = type === 'date' || ((type === 'whole' || type === 'decimal') && onDates);
      for (const holder of [...partsOf(root, 'formula1'), ...partsOf(root, 'formula2')]) value(part(holder, 'f') ?? holder, compared);
      return applyPatches(source, patches);
    }
    for (const rule of partsOf(root, 'cfRule')) {
      for (const node of [...partsOf(rule, 'formula'), ...partsOf(rule, 'f')]) value(node, onDates && rule.attrs.type === 'cellIs');
      for (const node of named(rule, 'cfvo')) {
        if (node.attrs.type !== 'num' && node.attrs.type !== 'formula') continue;
        const inner = part(node, 'f');
        if (inner) value(inner, onDates);
        else if (onDates) attribute(node, ['val']);
      }
    }
    return applyPatches(source, patches);
  });
}

export async function rebasePackageDates(zip: JSZip, data: WorkbookData, sheetPaths: readonly (string | undefined)[]) {
  const holdsDates = dateReader(data);
  const update = async (path: string, sheet: SheetData) => {
    const xml = await zip.file(path)?.async('string');
    const next = xml && laterRules(xml, data, sheet, holdsDates);
    if (next && next !== xml) zip.file(path, next);
  };
  for (const [index, id] of data.sheetOrder.entries()) {
    const path = sheetPaths[index];
    const sheet = data.sheets[id];
    if (!path || !sheet) continue;
    await update(path, sheet);
    for (const item of readRelationships(await zip.file(relsPathOf(path))?.async('string'))) if (item.type.endsWith('/table') && !item.external) await update(resolveTarget(path, item.target), sheet);
  }
}

export function rebaseCellFormulas(data: WorkbookData) {
  const holdsDates = dateReader(data);
  for (const id of data.sheetOrder) {
    const sheet = data.sheets[id];
    for (const [row, columns] of Object.entries(sheet?.cellData ?? {})) {
      for (const [column, cell] of Object.entries(columns ?? {})) {
        if (!cell?.f) continue;
        const range = { startRow: Number(row), endRow: Number(row), startColumn: Number(column), endColumn: Number(column) };
        cell.f = laterComparisons(cell.f, data, { sheet, range }, holdsDates);
      }
    }
  }
}
