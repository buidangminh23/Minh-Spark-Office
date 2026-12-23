import type JSZip from 'jszip';
import { binarySheets, joinRecords, LINES, PATTERNS, readBinaryColor, readRecords, record, STYLES_PART, UNDERLINES, view, wideText, Writer, type BinaryRecord } from './xlsbStyles';
import { decodeFormula, encodeFormula, type PtgPlace } from './xlsPtg';
import type { RuleLosses } from './ruleLosses';
import { readWorkbookFonts } from './xlsxExtras';
import { quoteSheetName } from './sheetShift';
import { readRelationships, relsPathOf, resolveTarget } from './xlsxPreserve';
import { wordedFormula } from './xlsxRuleFormulas';
import {
  boundsOf, CELL_OPERATORS, DATE_GROUPINGS, DATE_PARTS, DYNAMIC_FILTERS, FILTER_OPERATORS, hasCriteria, hasRules, ICON_SETS, isScale, needsExtension, PERIODS, rangeName, rangesOf, ruleTemplate, shownFilter, templateRule, TEXT_TYPES, THRESHOLD_TYPES,
  type BarDetail, type BookRules, type ColumnFilter, type Range, type RuleBlock, type RuleLook, type RuleSide, type SheetFilter, type SheetRule, type SheetRules, type Threshold,
} from './xlsxRuleModel';

const RECORD = {
  futureBegin: 0x23, futureEnd: 0x24, name: 0x27, sheetProperties: 0x93, beginSheet: 0x81, endSheet: 0x82, endData: 0x92, mergeEnd: 0xb2,
  beginFilter: 0xa1, endFilter: 0xa2, beginColumn: 0xa3, endColumn: 0xa4, beginValues: 0xa5, endValues: 0xa6, value: 0xa7, color: 0xa8, icon: 0xa9, top: 0xaa, dynamic: 0xab, beginCustom: 0xac, endCustom: 0xad, custom: 0xae, dateGroup: 0xaf,
  externSheet: 0x16a, beginList: 0x157, beginBlock: 0x1cd, endBlock: 0x1ce, beginRule: 0x1cf, endRule: 0x1d0, beginIcons: 0x1d1, endIcons: 0x1d2, beginBar: 0x1d3, endBar: 0x1d4, beginScale: 0x1d5, endScale: 0x1d6, threshold: 0x1d7, scaleColor: 0x234,
  beginLooks: 0x1f9, endLooks: 0x1fa, look: 0x1fb, beginBlock14: 0x416, endBlock14: 0x417, beginRule14: 0x418, endRule14: 0x419, threshold14: 0x41a, beginBar14: 0x41b, endBar14: 0x484, beginIcons14: 0x41c, endIcons14: 0x483, color14: 0x41f,
  pick: 0x458, beginBlocks14: 0x46f, endBlocks14: 0x470, link: 0x47a, sortBegin: 0x212, sortEnd: 0x213, phonetic: 0x219,
};
const BEFORE_FILTER = new Set([RECORD.endData, 0x297, 0x217, 0x2a6, 0x218, 0x2a8, 0x1f4, 0x1f5, 0x1f6, 0x1f7, 0x1f8]);
const NONE = 0xffffffff;
const FUTURE_VERSION = 0x0e02;
const CLASSIC = { scale: 3, bar: 4, top: 5, icons: 6 };
const LONGEST_TEXT = 255;
const FILTER_KIND = { number: 4, text: 6, boolean: 8, blank: 12, filled: 14 };
const SHEET_FLAGS = 0x204c9;
const FILTER_MODE = 0x10000;
const FORMATS_CALCULATED = 0x20000;

class Bytes extends Writer {
  float(value: number) { return this.u8(...new Uint8Array(Float64Array.of(value).buffer)); }
  raw(bytes: Iterable<number>) { for (const byte of bytes) this.u8(byte); return this; }
  ranges(ranges: readonly Range[]) {
    this.u32(ranges.length);
    for (const range of ranges) this.range(range);
    return this;
  }
  range({ top, bottom, left, right }: Range) { return this.u32(top).u32(bottom).u32(left).u32(right); }
}

const marker = (type: number, writer = new Bytes()) => record(type, writer);
const codeOf = (list: readonly string[], value: string | undefined, fallback: number) => {
  const index = list.indexOf(value ?? '');
  return index > 0 || (index === 0 && list[0]) ? index : fallback;
};

function lookRecord({ font, fill, border, format }: RuleLook): BinaryRecord {
  const parts: Bytes[] = [];
  const add = (type: number, body: Bytes) => {
    const bytes = body.end();
    parts.push(new Bytes().u16(type).u16(bytes.length + 4).raw(bytes));
  };
  if (fill?.pattern) add(0, new Bytes().u8(Math.max(0, PATTERNS.indexOf(fill.pattern))));
  if (fill?.front) add(1, new Bytes().color(fill.front));
  if (fill?.back) add(2, new Bytes().color(fill.back));
  if (font?.color) add(5, new Bytes().color(font.color));
  for (const [type, side] of [[6, 'top'], [7, 'bottom'], [8, 'left'], [9, 'right']] as const) {
    const line = border?.[side];
    if (line) add(type, (new Bytes().color(line.color)).u16(Math.max(1, LINES.indexOf(line.style))));
  }
  if (font?.bold !== undefined) add(0x19, new Bytes().u16(font.bold ? 700 : 400));
  if (font?.underline) add(0x1a, new Bytes().u16(Number(Object.entries(UNDERLINES).find(([, name]) => name === font.underline)?.[0] ?? 0)));
  if (font?.italic !== undefined) add(0x1c, new Bytes().u8(font.italic ? 1 : 0));
  if (font?.strike !== undefined) add(0x1d, new Bytes().u8(font.strike ? 1 : 0));
  if (format) {
    const code = format.code.slice(0, LONGEST_TEXT);
    const body = new Bytes().u16(code.length);
    for (let index = 0; index < code.length; index += 1) body.u16(code.charCodeAt(index));
    add(0x26, body);
    add(0x29, new Bytes().u16(format.id));
  }
  const body = new Bytes().u16(0x8000).u16(0).u16(parts.length);
  for (const part of parts) body.raw(part.end());
  return record(RECORD.look, body);
}

function readLook(body: Uint8Array, theme: readonly string[]): RuleLook {
  const data = view(body);
  const look: RuleLook = {};
  let at = 6;
  for (let left = data.getUint16(4, true); left > 0 && at + 4 <= body.length; left -= 1) {
    const type = data.getUint16(at, true);
    const size = data.getUint16(at + 2, true);
    const part = body.subarray(at + 4, at + size);
    if (size < 4 || at + size > body.length) break;
    at += size;
    const color = [1, 2, 5, 6, 7, 8, 9].includes(type) ? readBinaryColor(part, 0, theme) : undefined;
    const number = part.length > 1 ? view(part).getUint16(0, true) : part[0];
    if (type === 0 && PATTERNS[part[0]]) look.fill = { ...look.fill, pattern: PATTERNS[part[0]] };
    else if (type === 1 && color) look.fill = { ...look.fill, front: color };
    else if (type === 2 && color) look.fill = { ...look.fill, back: color };
    else if (type === 5 && color) look.font = { ...look.font, color };
    else if (type >= 6 && type <= 9) {
      const style = LINES[view(part).getUint16(8, true)];
      const side: RuleSide = (['top', 'bottom', 'left', 'right'] as const)[type - 6];
      if (style && style !== 'none') look.border = { ...look.border, [side]: { style, ...(color && { color }) } };
    } else if (type === 0x19) look.font = { ...look.font, bold: number >= 600 };
    else if (type === 0x1a && UNDERLINES[number]) look.font = { ...look.font, underline: UNDERLINES[number] };
    else if (type === 0x1c) look.font = { ...look.font, italic: !!part[0] };
    else if (type === 0x1d) look.font = { ...look.font, strike: !!part[0] };
    else if (type === 0x26) look.format = { id: look.format?.id ?? 164, code: new TextDecoder('utf-16le').decode(part.subarray(2, 2 + number * 2)) };
    else if (type === 0x29 && look.format) look.format.id = number;
  }
  return look;
}

type SheetNames = Pick<PtgPlace, 'names' | 'local'>;
type Written = SheetNames & { looks: Map<string, number>; list: BinaryRecord[]; losses: RuleLosses; sheet: string };

function lookIndex(look: RuleLook | undefined, target: Written) {
  if (!look) return NONE;
  const key = JSON.stringify(look);
  let index = target.looks.get(key);
  if (index === undefined) {
    index = target.list.push(lookRecord(look)) - 1;
    target.looks.set(key, index);
  }
  return index;
}

type Encoded = { type: number; template: number; parameter: number; flags: number; text?: string; formulas: Uint8Array[] };

function encodeRule(rule: SheetRule, place: PtgPlace): Encoded | null {
  const worded = wordedFormula(rule, { top: place.row, left: place.column });
  const encode = (list: readonly (string | undefined)[]) => {
    const formulas = list.map((formula) => (formula ? encodeFormula(formula, place) : null));
    return formulas.every((formula) => formula !== null) ? formulas : null;
  };
  const template = ruleTemplate(rule);
  const expression = (formulas: Uint8Array[] | null, shape: Partial<Encoded> = {}) => formulas && { type: 2, template, parameter: 0, flags: 0, formulas, ...shape };
  if (isScale(rule)) return { type: rule.scale ? CLASSIC.scale : rule.bar ? CLASSIC.bar : CLASSIC.icons, template, parameter: 0, flags: 0, formulas: [] };
  if (rule.type === 'cellIs') {
    const operator = codeOf(CELL_OPERATORS, rule.operator, 0);
    const formulas = operator ? encode(rule.formulas.slice(0, operator < 3 ? 2 : 1)) : null;
    return formulas && formulas.length === (operator < 3 ? 2 : 1) ? { type: 1, template, parameter: operator, flags: 0, formulas } : null;
  }
  if (rule.type === 'top10') return { type: CLASSIC.top, template, parameter: rule.rank ?? 10, flags: (rule.bottom ? 8 : 0) | (rule.percent ? 16 : 0), formulas: [] };
  if (rule.type === 'duplicateValues' || rule.type === 'uniqueValues') return expression([]);
  if (rule.type === 'aboveAverage') return expression([], { parameter: rule.deviations ?? 0, flags: rule.below ? 0 : 4 });
  const formulas = encode([rule.formulas[0] ?? worded]) ?? encode([worded]);
  if (TEXT_TYPES.includes(rule.type)) return expression(formulas, rule.text && rule.text.length <= LONGEST_TEXT ? { parameter: TEXT_TYPES.indexOf(rule.type), text: rule.text } : { template: 1 });
  if (rule.type === 'timePeriod') return expression(formulas, { parameter: Math.max(0, PERIODS.indexOf(rule.period ?? '')) });
  return expression(formulas);
}

function thresholdParts({ type, value }: Threshold, place: PtgPlace) {
  const code = codeOf(THRESHOLD_TYPES, type, 1);
  if (value === undefined || [2, 3, 8, 9].includes(code)) return { code, number: 0, formula: null };
  const number = value.trim() ? Number(value) : NaN;
  if (type !== 'formula' && Number.isFinite(number)) return { code, number, formula: null };
  const formula = encodeFormula(value, { ...place, fixed: true });
  return formula && { code, number: 0, formula };
}

function thresholdRecord(threshold: Threshold, place: PtgPlace, icons: boolean, extended = false) {
  const { code, number, formula } = thresholdParts(threshold, place)!;
  const body = new Bytes();
  if (extended) futureFormulas(body, formula ? [formula] : []);
  body.u32(!extended && code > 7 ? code - 6 : code).float(number).u32(icons ? 1 : 0).u32(threshold.strict ? 0 : 1).u32(formula?.length ?? 0);
  if (formula && !extended) body.u32(formula.length).raw(formula).u32(0);
  return record(extended ? RECORD.threshold14 : RECORD.threshold, body);
}

function futureFormulas(body: Bytes, formulas: readonly Uint8Array[]) {
  if (!formulas.length) return body.u32(0);
  body.u32(4).u32(formulas.length);
  for (const formula of formulas) body.u32(2).u32(formula.length).u32(0).raw(formula);
  return body;
}

const barHead = (bar: { min: number; max: number }, hideValue: boolean | undefined) => new Bytes().u8(bar.min, bar.max, hideValue ? 0 : 1);
const iconFlags = (icons: NonNullable<SheetRule['icons']>) => (icons.hideValue ? 2 : 0) | (icons.reverse ? 4 : 0);

function scaleRecords(rule: SheetRule, place: PtgPlace): BinaryRecord[] {
  const thresholds = (list: readonly Threshold[], icons = false) => list.map((item) => thresholdRecord(item, place, icons));
  const color = (value: string) => record(RECORD.scaleColor, new Writer().color(value));
  if (rule.scale) return [marker(RECORD.beginScale), ...thresholds(rule.scale.thresholds), ...rule.scale.colors.map(color), marker(RECORD.endScale)];
  if (rule.bar) return [marker(RECORD.beginBar, barHead(rule.bar.detail && rule.bar.min === 0 && rule.bar.max === 100 ? { min: 10, max: 90 } : rule.bar, rule.bar.hideValue)), ...thresholds(rule.bar.thresholds), color(rule.bar.color), marker(RECORD.endBar)];
  if (rule.icons) return [marker(RECORD.beginIcons, new Bytes().u32(ICON_SETS.indexOf(rule.icons.set)).u16(iconFlags(rule.icons))), ...thresholds(rule.icons.thresholds, true), marker(RECORD.endIcons)];
  return [];
}

const futureColor = (value: string) => record(RECORD.color14, (new Bytes().u32(0)).color(value));

function barRecords(detail: BarDetail, hideValue: boolean | undefined, place: PtgPlace) {
  const flags = (detail.border ? 1 : 0) | (detail.gradient ? 2 : 0) | (detail.negative ? 4 : 0) | (detail.negativeBorder ? 8 : 0);
  const head = (new Bytes().u32(0)).raw(barHead(detail, hideValue).end()).u8(detail.direction === 'leftToRight' ? 1 : detail.direction === 'rightToLeft' ? 2 : 0, ['automatic', 'middle', 'none'].indexOf(detail.axis)).u16(flags);
  const colors = [detail.border, detail.negative, detail.border && detail.negativeBorder, detail.axis === 'none' ? undefined : detail.axisColor ?? '#000000'].flatMap((color) => (color ? [futureColor(color)] : []));
  return [record(RECORD.beginBar14, head), ...detail.thresholds.map((item) => thresholdRecord(item, place, false, true)), ...colors, marker(RECORD.endBar14)];
}

function iconRecords(icons: NonNullable<SheetRule['icons']>, place: PtgPlace) {
  const head = new Bytes().u32(0).u32(Math.max(0, ICON_SETS.indexOf(icons.set))).u16(iconFlags(icons) | (icons.picks ? 1 : 0));
  const picks = (icons.picks ?? []).map(({ set, index }) => {
    const known = ICON_SETS.indexOf(set);
    return record(RECORD.pick, new Bytes().u32(0).u32(known < 0 ? NONE : known).u32(known < 0 ? NONE : index));
  });
  return [record(RECORD.beginIcons14, head), ...icons.thresholds.map((item) => thresholdRecord(item, place, true, true)), ...picks, marker(RECORD.endIcons14)];
}

function futureRule(type: number, template: number, priority: number, look: number, id: Uint8Array | null) {
  const body = futureFormulas(new Bytes(), []).u32(type).u32(template).u32(look).u32(priority).u32(0).u32(0).u32(0).u16(0).u32(0).u32(0).u32(0).u32(0);
  return record(RECORD.beginRule14, body.raw(id ?? new Uint8Array(16)).u32(id ? 1 : 0).u32(NONE));
}

function ruleRecords(rule: SheetRule, encoded: Encoded, place: PtgPlace, target: Written, future: BinaryRecord[]): BinaryRecord[] {
  if (needsExtension(rule)) {
    future.push(futureRule(encoded.type, encoded.template, rule.priority, NONE, null), ...iconRecords(rule.icons!, place), marker(RECORD.endRule14));
    return [];
  }
  const body = new Bytes().u32(encoded.type).u32(encoded.template).u32(isScale(rule) ? NONE : lookIndex(rule.look, target)).u32(rule.priority).u32(encoded.parameter).u32(0).u32(0).u16(encoded.flags | (rule.stop && !isScale(rule) ? 2 : 0));
  for (let index = 0; index < 3; index += 1) body.u32(encoded.formulas[index]?.length ?? 0);
  if (encoded.text) body.text(encoded.text);
  else body.u32(NONE);
  for (const formula of encoded.formulas) (body.u32(formula.length)).raw(formula).u32(0);
  const detail = rule.bar?.detail;
  const id = detail && crypto.getRandomValues(new Uint8Array(16));
  if (detail && id) future.push(futureRule(CLASSIC.bar, 3, NONE, 0, id), ...barRecords(detail, rule.bar?.hideValue, place), marker(RECORD.endRule14));
  return [record(RECORD.beginRule, body), ...scaleRecords(rule, place), ...(id ? [record(RECORD.link, (new Bytes().u32(0)).raw(id))] : []), marker(RECORD.endRule)];
}

function blockRecords(blocks: readonly RuleBlock[], target: Written) {
  const plain: BinaryRecord[] = [];
  const future: BinaryRecord[] = [];
  const order = blocks.flatMap(({ rules }) => rules).sort((a, b) => a.priority - b.priority);
  const priorities = new Map<SheetRule, number>();
  let last = 0;
  for (const rule of order) priorities.set(rule, last = Math.max(rule.priority, last + 1));
  for (const { sqref, rules: source } of blocks) {
    const rules = source.map((rule) => ({ ...rule, priority: priorities.get(rule)! }));
    const ranges = rangesOf(sqref);
    if (!ranges.length) continue;
    const { top, left } = boundsOf(ranges);
    const place: PtgPlace = { layout: 'biff12', row: top, column: left, names: target.names, ...(target.local && { local: target.local }) };
    const own: BinaryRecord[] = [];
    const extended: BinaryRecord[][] = [];
    let count = 0;
    for (const rule of rules) {
      const encoded = encodeRule(rule, place);
      const thresholds = [...(rule.scale ?? rule.bar ?? rule.icons)?.thresholds ?? [], ...rule.bar?.detail?.thresholds ?? []];
      if (!encoded || !thresholds.every((item) => thresholdParts(item, place))) {
        target.losses.rules.add(`${target.sheet}!${sqref.split(/\s+/)[0]}`);
        continue;
      }
      const more: BinaryRecord[] = [];
      const records = ruleRecords(rule, encoded, place, target, more);
      if (records.length) count += 1;
      own.push(...records);
      if (more.length) extended.push(more);
    }
    if (count) plain.push(record(RECORD.beginBlock, (new Bytes().u32(count).u32(0)).ranges(ranges)), ...own, marker(RECORD.endBlock));
    for (const records of extended) {
      const head = (new Bytes().u32(2).u32(1).u32(2)).ranges(ranges).u32(1).u32(0);
      future.push(record(RECORD.beginBlock14, head), ...records, marker(RECORD.endBlock14));
    }
  }
  const wrapped = future.length ? [record(RECORD.futureBegin, new Writer().u32(FUTURE_VERSION)), marker(RECORD.beginBlocks14), ...future, marker(RECORD.endBlocks14), marker(RECORD.futureEnd)] : [];
  return { plain, future: wrapped };
}

function customRecord({ operator, value }: { operator: string; value: string }) {
  const sign = codeOf(FILTER_OPERATORS, operator, 2);
  const number = value.trim() ? Number(value) : NaN;
  if (!value.trim() && (sign === 2 || sign === 5)) return record(RECORD.custom, new Bytes().u8(sign === 2 ? FILTER_KIND.blank : FILTER_KIND.filled, sign).raw(new Uint8Array(8)));
  if (Number.isFinite(number)) return record(RECORD.custom, (new Bytes().u8(FILTER_KIND.number, sign)).float(number));
  if (value.length > LONGEST_TEXT) return null;
  return record(RECORD.custom, (new Bytes().u8(FILTER_KIND.text, sign)).raw(new Uint8Array(8)).text(value));
}

function columnRecords(column: ColumnFilter, target: Written): BinaryRecord[] {
  const body: BinaryRecord[] = [];
  if (column.values) {
    body.push(record(RECORD.beginValues, new Writer().u32(column.values.blank || column.values.texts.includes('') ? 1 : 0).u32(0)));
    for (const text of column.values.texts.filter(Boolean)) {
      if (text.length <= LONGEST_TEXT) body.push(record(RECORD.value, new Writer().text(text)));
      else target.losses.filters.add(target.sheet);
    }
    for (const date of column.values.dates) {
      body.push(record(RECORD.dateGroup, new Writer().u16(date.year).u16(date.month ?? 0).u32(date.day ?? 0).u16(date.hour ?? 0).u16(date.minute ?? 0).u16(date.second ?? 0).u16(0).u32(0).u32(Math.max(0, DATE_GROUPINGS.indexOf(date.grouping)))));
    }
    body.push(marker(RECORD.endValues));
  } else if (column.custom) {
    const items = column.custom.items.map(customRecord);
    if (items.some((item) => !item)) target.losses.filters.add(target.sheet);
    else body.push(record(RECORD.beginCustom, new Writer().u32(column.custom.and ? 0 : 1)), ...items.flatMap((item) => item ?? []), marker(RECORD.endCustom));
  }
  else if (column.top) body.push(record(RECORD.top, new Bytes().u8((column.top.bottom ? 0 : 1) | (column.top.percent ? 2 : 0) | (column.top.limit === undefined ? 0 : 4)).raw(new Bytes().float(column.top.value).float(column.top.limit ?? 0).end())));
  else if (column.dynamic && DYNAMIC_FILTERS[column.dynamic.type]) body.push(record(RECORD.dynamic, (new Bytes().u32(DYNAMIC_FILTERS[column.dynamic.type]).u8(column.dynamic.value === undefined ? 0 : 1)).float(column.dynamic.value ?? 0).raw(new Bytes().float(column.dynamic.limit ?? 0).end())));
  else if (column.color) body.push(record(RECORD.color, new Writer().u32(lookIndex(column.color.look, target)).u32(column.color.font ? 0 : 1)));
  else if (column.icon) {
    const set = ICON_SETS.indexOf(column.icon.set);
    body.push(record(RECORD.icon, new Writer().u32(set < 0 ? NONE : set).u32(set < 0 ? NONE : column.icon.index ?? NONE)));
  }
  return [record(RECORD.beginColumn, new Writer().u32(column.column).u16(column.hidden ? 1 : 0)), ...body, marker(RECORD.endColumn)];
}

const filterRecords = (filter: SheetFilter, target: Written) => [
  record(RECORD.beginFilter, new Bytes().range(rangesOf(filter.ref)[0])),
  ...[...filter.columns].sort((a, b) => a.column - b.column).flatMap((column) => columnRecords(column, target)),
  marker(RECORD.endFilter),
];

function withoutGroup(records: BinaryRecord[], begin: number, end: number) {
  const kept: BinaryRecord[] = [];
  let inside = false;
  for (const item of records) {
    if (item.type === begin) inside = true;
    if (!inside) kept.push(item);
    if (item.type === end) inside = false;
  }
  return kept;
}

function ruledSheet(bytes: Uint8Array, rules: SheetRules, target: Written) {
  const filter = shownFilter(rules);
  let records = readRecords(bytes);
  if (filter) records = withoutGroup(records, RECORD.beginFilter, RECORD.endFilter);
  const insert = (at: number, added: readonly BinaryRecord[]) => { records = [...records.slice(0, at), ...added, ...records.slice(at)]; };
  const { plain, future } = blockRecords(rules.blocks, target);
  const data = records.findIndex(({ type }) => type === RECORD.endData);
  if (data < 0) throw new Error('XLSB worksheet has no cell table');
  if (filter) {
    let at = data;
    while (BEFORE_FILTER.has(records[at]?.type)) at += 1;
    insert(at, filterRecords(filter, target));
  }
  let at = data;
  records.forEach(({ type }, index) => { if (index > data && [...BEFORE_FILTER, RECORD.endFilter, RECORD.sortEnd, RECORD.mergeEnd, RECORD.phonetic].includes(type)) at = index; });
  insert(at + 1, plain);
  const last = records.findIndex(({ type }) => type === RECORD.endSheet);
  insert(last < 0 ? records.length : last, future);
  const flags = (filter && hasCriteria(filter) ? FILTER_MODE : 0) | FORMATS_CALCULATED;
  const properties = records.findIndex(({ type }) => type === RECORD.sheetProperties);
  if (properties < 0) records.splice(1, 0, record(RECORD.sheetProperties, (new Bytes().u8(...[0, 8, 16].map((shift) => (SHEET_FLAGS | flags) >> shift), 0, 64, 0, 0, 0, 0, 0, 0)).u32(NONE).u32(NONE).u32(0)));
  else {
    const body = records[properties].body.slice();
    body[2] |= flags >> 16;
    records[properties] = { ...records[properties], body };
  }
  return joinRecords(records);
}

async function definedNames(zip: JSZip) {
  const bytes = await zip.file('xl/workbook.bin')?.async('uint8array');
  const names = bytes ? readRecords(bytes).filter(({ type }) => type === RECORD.name).map(({ body }) => ({ scope: view(body).getUint32(5, true), name: wideText(body, 9).text })) : [];
  return (sheet: number): SheetNames => ({ names: names.map(({ scope, name }) => (scope === NONE || scope === sheet ? name : '')), local: new Set(names.flatMap(({ scope }, index) => (scope === sheet ? [index] : []))) });
}

export async function writeXlsbRules(zip: JSZip, rules: BookRules, losses: RuleLosses) {
  const styles = await zip.file(STYLES_PART)?.async('uint8array');
  if (!styles) throw new Error('XLSB package has no style part');
  const names = await definedNames(zip);
  const source = readRecords(styles);
  const list = source.filter(({ type }) => type === RECORD.look);
  const looks = new Map<string, number>();
  for (const [index, { path, name }] of (await binarySheets(zip)).entries()) {
    const own = rules.get(name);
    const bytes = own && hasRules(own) ? await zip.file(path)?.async('uint8array') : undefined;
    if (!bytes) continue;
    const kept = list.length;
    try {
      zip.file(path, ruledSheet(bytes, own!, { looks, list, ...names(index), losses, sheet: name }));
      if (own!.filter ? own!.tables.length : own!.tables.length > 1) losses.tables.add(name);
    } catch (error) {
      console.warn(`Rules of ${name} could not be written:`, error);
      list.length = Math.max(kept, 0);
      for (const [key, at] of looks) if (at >= kept) looks.delete(key);
      losses.rules.add(name);
    }
  }
  if (!list.length) return;
  const begin = source.findIndex(({ type }) => type === RECORD.beginLooks);
  const end = source.findIndex(({ type }) => type === RECORD.endLooks);
  const block = [record(RECORD.beginLooks, new Writer().u32(list.length)), ...list, marker(RECORD.endLooks)];
  const place = begin < 0 ? source.findLastIndex(({ type }) => type === 0x26c || type === 0x26a) + 1 : begin;
  zip.file(STYLES_PART, joinRecords([...source.slice(0, place), ...block, ...source.slice(begin < 0 ? place : end + 1)]));
}

class Reader {
  readonly body: Uint8Array;
  private readonly data: DataView;
  at = 0;
  constructor(body: Uint8Array) {
    this.body = body;
    this.data = view(body);
  }
  u8() { return this.data.getUint8(this.at++); }
  u16() { this.at += 2; return this.data.getUint16(this.at - 2, true); }
  u32() { this.at += 4; return this.data.getUint32(this.at - 4, true); }
  float() { this.at += 8; return this.data.getFloat64(this.at - 8, true); }
  bytes(size: number) { this.at += size; return this.body.slice(this.at - size, this.at); }
  text() { const { text, end } = wideText(this.body, this.at); this.at = end; return text; }
  range(): Range { return { top: this.u32(), bottom: this.u32(), left: this.u32(), right: this.u32() }; }
  ranges() { return Array.from({ length: Math.min(this.u32(), Math.floor((this.body.length - this.at) / 16)) }, () => this.range()); }
  formula() {
    const bytes = this.bytes(this.u32());
    this.bytes(this.u32());
    return bytes;
  }
  future() {
    const flags = this.u32();
    const ranges: Range[] = [];
    const formulas: Uint8Array[] = [];
    if (flags & 1) for (let left = this.u32(); left > 0; left -= 1) { this.u32(); this.range(); }
    if (flags & 2) for (let left = this.u32(); left > 0; left -= 1) { this.u32(); for (const range of this.ranges()) ranges.push(range); }
    if (flags & 4) {
      for (let left = this.u32(); left > 0; left -= 1) {
        this.u32();
        const size = this.u32();
        const extra = this.u32();
        formulas.push(this.bytes(size));
        this.at += extra;
      }
    }
    if (flags & 8) this.text();
    return { ranges, formulas };
  }
}

type Draft = { rule: SheetRule; link?: string; type: number; thresholds: Threshold[]; colors: string[]; picks: { set: string; index: number }[]; detail?: BarDetail; bar?: { min: number; max: number; hideValue?: boolean }; icons?: { set: string; reverse?: boolean; hideValue?: boolean; custom?: boolean } };
type Source = { looks: readonly RuleLook[]; theme: readonly string[]; names: readonly string[]; sheets: (index: number) => string | undefined };

const identity = (bytes: Uint8Array) => bytes.join('.');

function finished(draft: Draft): SheetRule | null {
  const { rule, thresholds, colors, bar, icons, picks, detail } = draft;
  const hide = (value: { hideValue?: boolean }) => (value.hideValue ? { hideValue: true } : {});
  if (rule.type === 'colorScale') return thresholds.length > 1 && colors.length === thresholds.length ? { ...rule, scale: { thresholds, colors } } : null;
  if (rule.type === 'dataBar') return bar && thresholds.length === 2 && colors.length ? { ...rule, bar: { thresholds, color: colors[0], min: bar.min, max: bar.max, ...hide(bar), ...(detail && { detail }) } } : null;
  if (rule.type === 'iconSet') return icons && thresholds.length > 2 ? { ...rule, icons: { set: icons.set, thresholds, ...(icons.reverse && { reverse: true }), ...hide(icons), ...(icons.custom && picks.length === thresholds.length && { picks }) } } : null;
  return rule;
}

function readRule(reader: Reader, place: PtgPlace, source: Source, future: Uint8Array[] | null): Draft | null {
  const type = reader.u32();
  const template = reader.u32();
  const look = reader.u32();
  const priority = reader.u32() | 0;
  const parameter = reader.u32() | 0;
  reader.at += 8;
  const flags = reader.u16();
  const sizes = [reader.u32(), reader.u32(), reader.u32()];
  let link: string | undefined;
  if (future) {
    reader.u32();
    const id = identity(reader.bytes(16));
    if (reader.u32()) link = id;
  }
  const text = reader.text();
  const bytes = future ?? sizes.filter(Boolean).map(() => reader.formula());
  const formulas = bytes.map((item) => decodeFormula(item, place));
  const shown = type === 1 ? { type: 'cellIs', operator: CELL_OPERATORS[parameter] } : templateRule(template, parameter);
  if (!isScale(shown as SheetRule) && (formulas.includes(null) || (type === 1 && !formulas.length))) return null;
  const own = source.looks[look];
  const rule: SheetRule = {
    ...shown, priority: Math.max(1, priority), formulas: ['duplicateValues', 'uniqueValues', 'aboveAverage', 'top10'].includes(shown.type) ? [] : formulas.filter((item) => item !== null), ...(flags & 2 && { stop: true }), ...(own && !isScale(shown as SheetRule) && { look: own }),
    ...(TEXT_TYPES.includes(shown.type) && { text }), ...(shown.type === 'top10' && { rank: parameter, ...(flags & 8 && { bottom: true }), ...(flags & 16 && { percent: true }) }),
  };
  return { rule, type, thresholds: [], colors: [], picks: [], ...(link && { link }) };
}

function readThreshold(reader: Reader, place: PtgPlace, future: Uint8Array[] | null): Threshold {
  const type = THRESHOLD_TYPES[reader.u32()] || 'num';
  const number = reader.float();
  reader.u32();
  const strict = !reader.u32();
  const size = reader.u32();
  const bytes = future ? future[0] : size ? reader.formula() : undefined;
  const formula = bytes && decodeFormula(bytes, place);
  if (bytes && !formula) throw new Error('Unreadable threshold');
  const bare = ['min', 'max', 'autoMin', 'autoMax'].includes(type);
  return { type, ...(!bare && { value: formula || String(number) }), ...(strict && { strict: true }) };
}

function readBlocks(records: readonly BinaryRecord[], source: Source, losses?: RuleLosses, sheet = ''): RuleBlock[] {
  const blocks: RuleBlock[] = [];
  const details = new Map<string, BarDetail>();
  const pending: { draft: Draft; block: RuleBlock }[] = [];
  let block = null as RuleBlock | null;
  let place: PtgPlace = { layout: 'biff12', row: 0, column: 0, names: source.names, sheets: source.sheets };
  let draft: Draft | null = null;
  const begin = (ranges: Range[]) => {
    const { top, left } = boundsOf(ranges);
    block = ranges.length ? { sqref: ranges.map(rangeName).join(' '), rules: [] } : null;
    place = { ...place, row: top, column: left };
  };
  for (const { type, body } of records) {
    const reader = new Reader(body);
    try {
      if (type === RECORD.beginBlock) { reader.at = 8; begin(reader.ranges()); }
      else if (type === RECORD.beginBlock14) begin(reader.future().ranges);
      else if (type === RECORD.beginRule) { draft = readRule(reader, place, source, null); if (!draft) losses?.rules.add(`${sheet}!${block?.sqref ?? ''}`); }
      else if (type === RECORD.beginRule14) { const { formulas } = reader.future(); draft = readRule(reader, place, source, formulas); }
      else if (!draft) continue;
      else if (type === RECORD.link) { reader.at = 4; draft.link = identity(reader.bytes(16)); }
      else if (type === RECORD.threshold) draft.thresholds.push(readThreshold(reader, place, null));
      else if (type === RECORD.threshold14) { const { formulas } = reader.future(); draft.thresholds.push(readThreshold(reader, place, formulas)); }
      else if (type === RECORD.scaleColor || type === RECORD.color14) draft.colors.push(readBinaryColor(body, type === RECORD.color14 ? 4 : 0, source.theme) ?? '#000000');
      else if (type === RECORD.beginBar) draft.bar = { min: reader.u8(), max: reader.u8(), ...(!reader.u8() && { hideValue: true }) };
      else if (type === RECORD.beginBar14) {
        reader.at = 4;
        const [min, max, shown, direction, axis, flags] = [reader.u8(), reader.u8(), reader.u8(), reader.u8(), reader.u8(), reader.u16()];
        draft.bar = { min, max, ...(!shown && { hideValue: true }) };
        draft.detail = {
          thresholds: [], min, max, gradient: !!(flags & 2), axis: (['automatic', 'middle', 'none'] as const)[axis] ?? 'automatic', ...(direction && { direction: direction === 1 ? 'leftToRight' : 'rightToLeft' }),
          ...(flags & 1 && { border: 'border' }), ...(flags & 4 && { negative: 'negative' }), ...(flags & 1 && flags & 8 && { negativeBorder: 'negativeBorder' }),
        };
      } else if (type === RECORD.beginIcons || type === RECORD.beginIcons14) {
        if (type === RECORD.beginIcons14) reader.at = 4;
        const set = ICON_SETS[reader.u32()] ?? '3TrafficLights1';
        const flags = reader.u16();
        draft.icons = { set, ...(flags & 2 && { hideValue: true }), ...(flags & 4 && { reverse: true }), ...(type === RECORD.beginIcons14 && flags & 1 && { custom: true }) };
      } else if (type === RECORD.pick) { reader.at = 4; const set = ICON_SETS[reader.u32()]; draft.picks.push(set ? { set, index: reader.u32() } : { set: 'NoIcons', index: 0 }); }
      else if ((type === RECORD.endRule || type === RECORD.endRule14) && block) {
        if (draft.detail) {
          const { detail, link } = draft;
          const colors = [...draft.colors];
          const fill = link ? undefined : colors.shift();
          for (const key of ['border', 'negative', 'negativeBorder'] as const) if (detail[key]) detail[key] = colors.shift();
          if (detail.axis !== 'none' && colors.length) detail.axisColor = colors.shift();
          detail.thresholds = draft.thresholds;
          if (link) details.set(link, detail);
          else pending.push({ block, draft: { ...draft, colors: fill ? [fill] : [], bar: { min: detail.min, max: detail.max, ...(draft.bar?.hideValue && { hideValue: true }) } } });
        } else pending.push({ draft, block });
        draft = null;
      }
    } catch (error) {
      console.warn('A conditional format of the XLSB file could not be read:', error);
      if (draft || type === RECORD.beginRule || type === RECORD.beginRule14) losses?.rules.add(`${sheet}!${block?.sqref ?? ''}`);
      draft = null;
    }
  }
  for (const item of pending) {
    const detail = item.draft.link ? details.get(item.draft.link) : undefined;
    const rule = finished({ ...item.draft, ...(detail?.thresholds.length === 2 && { detail }) });
    if (!rule) continue;
    if (!item.block.rules.length) blocks.push(item.block);
    item.block.rules.push(rule);
  }
  return blocks;
}

function readFilter(records: readonly BinaryRecord[], source: Source, table?: string): SheetFilter | undefined {
  let filter: SheetFilter | undefined;
  let column: ColumnFilter | undefined;
  for (const { type, body } of records) {
    const reader = new Reader(body);
    if (type === RECORD.beginFilter) filter = { ref: rangeName(reader.range()), columns: [], ...(table && { table }) };
    else if (!filter) continue;
    else if (type === RECORD.endFilter) break;
    else if (type === RECORD.beginColumn) {
      const at = reader.u32();
      column = { column: at, ...(reader.u16() & 1 && { hidden: true }) };
    } else if (!column) continue;
    else if (type === RECORD.endColumn) {
      if (Object.keys(column).length > 1) filter.columns.push(column);
      column = undefined;
    } else if (type === RECORD.beginValues) column.values = { ...(reader.u32() && { blank: true }), texts: [], dates: [] };
    else if (type === RECORD.value) column.values?.texts.push(reader.text());
    else if (type === RECORD.dateGroup) {
      const year = reader.u16();
      const parts = [reader.u16(), reader.u32(), reader.u16(), reader.u16(), reader.u16()];
      reader.at = 20;
      const depth = reader.u32();
      column.values?.dates.push({ year, ...Object.fromEntries(DATE_PARTS.slice(0, depth).map((name, index) => [name, parts[index]])), grouping: DATE_GROUPINGS[depth] ?? 'year' });
    } else if (type === RECORD.beginCustom) column.custom = { ...(!reader.u32() && { and: true }), items: [] };
    else if (type === RECORD.custom) {
      const kind = reader.u8();
      const operator = FILTER_OPERATORS[reader.u8()] || 'equal';
      const number = kind === FILTER_KIND.boolean ? reader.u8() : reader.float();
      reader.at = 10;
      const value = kind === FILTER_KIND.text ? reader.text() : kind === FILTER_KIND.number ? String(number) : kind === FILTER_KIND.boolean ? (number ? 'TRUE' : 'FALSE') : ' ';
      column.custom?.items.push({ operator: kind === FILTER_KIND.filled ? 'notEqual' : kind === FILTER_KIND.blank ? 'equal' : operator, value });
    } else if (type === RECORD.top) {
      const flags = reader.u8();
      const [value, limit] = [reader.float(), reader.float()];
      column.top = { ...(!(flags & 1) && { bottom: true }), ...(flags & 2 && { percent: true }), value, ...(flags & 4 && { limit }) };
    } else if (type === RECORD.dynamic) {
      const code = reader.u32();
      const applied = reader.u8();
      const [value, limit] = [reader.float(), reader.float()];
      const name = Object.keys(DYNAMIC_FILTERS).find((key) => DYNAMIC_FILTERS[key] === code);
      if (name) column.dynamic = { type: name, ...(applied && { value, ...(limit && { limit }) }) };
    } else if (type === RECORD.color) {
      const look = source.looks[reader.u32()] ?? {};
      column.color = { look, ...(!reader.u32() && { font: true }) };
    } else if (type === RECORD.icon) {
      const set = ICON_SETS[reader.u32()];
      const index = reader.u32();
      column.icon = { set: set ?? 'NoIcons', ...(set && index !== NONE && { index }) };
    }
  }
  return filter;
}

async function sheetPrefixes(zip: JSZip) {
  const bytes = await zip.file('xl/workbook.bin')?.async('uint8array');
  const names = (await binarySheets(zip)).map(({ name }) => name);
  if (!bytes) return () => () => undefined;
  const records = readRecords(bytes);
  const links = records.filter(({ type }) => type >= 0x163 && type <= 0x166 || type === 0x29b).map(({ type }) => type);
  const extern = records.find(({ type }) => type === RECORD.externSheet);
  const items = extern ? Array.from({ length: Math.floor((extern.body.length - 4) / 12) }, (_, index) => new Reader(extern.body.subarray(4 + index * 12, 16 + index * 12))).map((reader) => ({ link: reader.u32(), first: reader.u32() | 0, last: reader.u32() | 0 })) : [];
  return (sheet: number) => (index: number) => {
    const item = items[index];
    if (!item || item.first !== item.last || item.first < 0 || (links.length && links[item.link] !== 0x165)) return undefined;
    return item.first === sheet ? '' : names[item.first] && `${quoteSheetName(names[item.first])}!`;
  };
}

export async function readXlsbRules(zip: JSZip, locale = 'viVN', losses?: RuleLosses): Promise<BookRules> {
  const { theme } = await readWorkbookFonts(zip, locale);
  const styles = await zip.file(STYLES_PART)?.async('uint8array');
  const looks = styles ? readRecords(styles).filter(({ type }) => type === RECORD.look).map(({ body }) => readLook(body, theme)) : [];
  const names = await definedNames(zip);
  const prefixes = await sheetPrefixes(zip);
  const book: BookRules = new Map();
  for (const [index, { path, name }] of (await binarySheets(zip)).entries()) {
    const bytes = await zip.file(path)?.async('uint8array');
    if (!bytes || !/worksheets\//.test(path)) continue;
    try {
      const all = readRecords(bytes);
      const records = all.slice(all.findIndex(({ type }) => type === RECORD.endData) + 1);
      const source: Source = { looks, theme, ...names(index), sheets: prefixes(index) };
      const tables: SheetFilter[] = [];
      for (const item of readRelationships(await zip.file(relsPathOf(path))?.async('string'))) {
        if (!item.type.endsWith('/table') || item.external) continue;
        const table = await zip.file(resolveTarget(path, item.target))?.async('uint8array');
        const parts = table ? readRecords(table) : [];
        const head = parts.find(({ type }) => type === RECORD.beginList);
        const programmatic = head && wideText(head.body, 64);
        const filter = head && programmatic && readFilter(parts, source, wideText(head.body, programmatic.end).text || programmatic.text || 'Table');
        if (filter && hasCriteria(filter)) tables.push(filter);
      }
      const filter = readFilter(records, source);
      const rules: SheetRules = { blocks: readBlocks(records, source, losses, name), ...(filter && { filter }), tables };
      if (hasRules(rules)) book.set(name, rules);
    } catch (error) {
      console.warn(`Rules of ${name} could not be read:`, error);
      losses?.rules.add(name);
    }
  }
  return book;
}
