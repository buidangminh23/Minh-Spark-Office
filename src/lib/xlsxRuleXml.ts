import { dateReader, laterRules } from './dateSystem1904';
import type JSZip from 'jszip';
import type { WorkbookData } from './sheetTypes';
import { insertSheetChild, joinRoot, splitRoot } from './xlsxPreserve';
import { hasRules, isScale, needsExtension, RULE_SIDES, TEXT_TYPES, type BarDetail, type BookRules, type RuleBlock, type RuleLook, type SheetFilter, type SheetRule, type SheetRules, type Threshold } from './xlsxRuleModel';
import { readConditionalFormats, readDifferentials, shownFormats, type FormatStyles } from './xlsxConditionalImport';
import { readShownFilter } from './xlsxFilters';
import { escapeXml, readAttribute } from './xlsxRewrite';
import { quoteSheetName } from './sheetShift';
import { FILTER_RESOURCE, FORMAT_RESOURCE, formatPrefix, replaceResources } from './xlsxShownRules';

const MAIN_2009 = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main';
const EXCEL_2006 = 'http://schemas.microsoft.com/office/excel/2006/main';
const FORMAT_EXTENSION = '{78C0D931-6437-407d-A8EE-F0AAD7539E65}';
const LINK_EXTENSION = '{B025F937-C7B1-47D3-B67F-A62EFF666E3E}';

type AddLook = (look: RuleLook) => number;

const hex = (color: string) => `rgb="FF${color.replace('#', '').toUpperCase()}"`;
const absoluteRange = (ref: string) => ref.replace(/\$?([A-Z]+)\$?(\d+)/g, '$$$1$$$2');
const attributes = (values: Record<string, string | number | boolean | undefined>) => Object.entries(values).filter(([, value]) => value !== undefined && value !== false).map(([name, value]) => ` ${name}="${value === true ? 1 : escapeXml(String(value))}"`).join('');

export function lookXml({ font, fill, border, format }: RuleLook) {
  const flag = (name: string, value: boolean | undefined) => (value === undefined ? '' : `<${name}${value ? '' : ' val="0"'}/>`);
  const parts = [
    font && `<font>${flag('b', font.bold)}${flag('i', font.italic)}${flag('strike', font.strike)}${font.underline ? `<u${font.underline === 'single' ? '' : ` val="${font.underline}"`}/>` : ''}${font.color ? `<color ${hex(font.color)}/>` : ''}</font>`,
    format && `<numFmt numFmtId="${format.id}" formatCode="${escapeXml(format.code)}"/>`,
    fill && `<fill><patternFill${attributes({ patternType: fill.pattern })}>${fill.front ? `<fgColor ${hex(fill.front)}/>` : ''}${fill.back ? `<bgColor ${hex(fill.back)}/>` : ''}</patternFill></fill>`,
    border && `<border>${RULE_SIDES.map((side) => (border[side] ? `<${side} style="${border[side].style}">${border[side].color ? `<color ${hex(border[side].color)}/>` : ''}</${side}>` : '')).join('')}</border>`,
  ];
  return `<dxf>${parts.filter(Boolean).join('')}</dxf>`;
}

const plainThreshold = ({ type, value, strict }: Threshold) => `<cfvo${attributes({ type: type === 'autoMin' ? 'min' : type === 'autoMax' ? 'max' : type, val: value, gte: strict ? 0 : undefined })}/>`;
const extendedThreshold = ({ type, value, strict }: Threshold) => `<x14:cfvo${attributes({ type, gte: strict ? 0 : undefined })}${value === undefined ? '/>' : `><xm:f>${escapeXml(value)}</xm:f></x14:cfvo>`}`;
const identifier = () => `{${crypto.randomUUID().toUpperCase()}}`;

function barXml(detail: BarDetail, hideValue: boolean | undefined, id: string) {
  const color = (name: string, value: string | undefined) => (value ? `<x14:${name} ${hex(value)}/>` : '');
  const open = attributes({
    minLength: detail.min, maxLength: detail.max, showValue: hideValue ? 0 : undefined, border: !!detail.border, gradient: detail.gradient ? undefined : 0, direction: detail.direction,
    negativeBarColorSameAsPositive: !detail.negative, negativeBarBorderColorSameAsPositive: detail.negativeBorder ? 0 : undefined, axisPosition: detail.axis === 'automatic' ? undefined : detail.axis,
  });
  const colors = `${color('borderColor', detail.border)}${color('negativeFillColor', detail.negative)}${color('negativeBorderColor', detail.negativeBorder)}${color('axisColor', detail.axis === 'none' ? undefined : detail.axisColor ?? '#000000')}`;
  return `<x14:cfRule type="dataBar" id="${id}"><x14:dataBar${open}>${detail.thresholds.map(extendedThreshold).join('')}${colors}</x14:dataBar></x14:cfRule>`;
}

function extendedIcons({ priority, icons }: SheetRule) {
  const { set, thresholds, picks, reverse, hideValue } = icons!;
  const open = attributes({ iconSet: set, showValue: hideValue ? 0 : undefined, reverse, custom: !!picks });
  return `<x14:cfRule type="iconSet" priority="${priority}" id="${identifier()}"><x14:iconSet${open}>${thresholds.map(extendedThreshold).join('')}${(picks ?? []).map((pick) => `<x14:cfIcon${attributes({ iconSet: pick.set, iconId: pick.index })}/>`).join('')}</x14:iconSet></x14:cfRule>`;
}

function ruleXml(rule: SheetRule, addLook: AddLook, extended: string[]) {
  let body = rule.formulas.map((formula) => `<formula>${escapeXml(formula)}</formula>`).join('');
  if (rule.scale) body = `<colorScale>${rule.scale.thresholds.map(plainThreshold).join('')}${rule.scale.colors.map((color) => `<color ${hex(color)}/>`).join('')}</colorScale>`;
  if (rule.icons) body = `<iconSet${attributes({ iconSet: rule.icons.set, showValue: rule.icons.hideValue ? 0 : undefined, reverse: rule.icons.reverse })}>${rule.icons.thresholds.map(plainThreshold).join('')}</iconSet>`;
  if (rule.bar) {
    const { bar } = rule;
    body = `<dataBar${attributes({ minLength: bar.min === 10 ? undefined : bar.min, maxLength: bar.max === 90 ? undefined : bar.max, showValue: bar.hideValue ? 0 : undefined })}>${bar.thresholds.map(plainThreshold).join('')}<color ${hex(bar.color)}/></dataBar>`;
    if (bar.detail) {
      const id = identifier();
      extended.push(barXml(bar.detail, bar.hideValue, id));
      body += `<extLst><ext xmlns:x14="${MAIN_2009}" uri="${LINK_EXTENSION}"><x14:id>${id}</x14:id></ext></extLst>`;
    }
  }
  const open = attributes({
    type: rule.type, dxfId: rule.look && !isScale(rule) ? addLook(rule.look) : undefined, priority: rule.priority, stopIfTrue: rule.stop, aboveAverage: rule.below ? 0 : undefined, percent: rule.percent, bottom: rule.bottom,
    operator: rule.type === 'cellIs' ? rule.operator : TEXT_TYPES.includes(rule.type) ? (rule.type === 'notContainsText' ? 'notContains' : rule.type) : undefined,
    text: rule.text, timePeriod: rule.period, rank: rule.rank, stdDev: rule.deviations, equalAverage: rule.equal,
  });
  return `<cfRule${open}>${body}</cfRule>`;
}

export function ruleBlocksXml(blocks: readonly RuleBlock[], addLook: AddLook) {
  const extended: string[] = [];
  const plain: string[] = [];
  for (const { sqref, rules } of blocks) {
    const own: string[] = [];
    const body = rules.map((rule) => {
      if (!needsExtension(rule)) return ruleXml(rule, addLook, own);
      own.push(extendedIcons(rule));
      return '';
    }).join('');
    if (body) plain.push(`<conditionalFormatting sqref="${sqref}">${body}</conditionalFormatting>`);
    for (const rule of own) extended.push(`<x14:conditionalFormatting xmlns:xm="${EXCEL_2006}">${rule}<xm:sqref>${sqref}</xm:sqref></x14:conditionalFormatting>`);
  }
  const extension = extended.length ? `<ext xmlns:x14="${MAIN_2009}" uri="${FORMAT_EXTENSION}"><x14:conditionalFormattings>${extended.join('')}</x14:conditionalFormattings></ext>` : '';
  return { plain, extension };
}

export function filterModelXml(filter: SheetFilter, addLook: AddLook) {
  const columns = [...filter.columns].sort((a, b) => a.column - b.column).map(({ column, hidden, values, custom, top, dynamic, color, icon }) => {
    let body = '';
    if (values) body = `<filters${attributes({ blank: values.blank })}>${values.texts.map((text) => `<filter val="${escapeXml(text)}"/>`).join('')}${values.dates.map(({ grouping, ...parts }) => `<dateGroupItem${attributes({ ...parts, dateTimeGrouping: grouping })}/>`).join('')}</filters>`;
    else if (custom) body = `<customFilters${attributes({ and: custom.and })}>${custom.items.map((item) => `<customFilter${attributes({ operator: item.operator === 'equal' ? undefined : item.operator, val: item.value })}/>`).join('')}</customFilters>`;
    else if (top) body = `<top10${attributes({ top: top.bottom ? 0 : undefined, percent: top.percent, val: top.value, filterVal: top.limit })}/>`;
    else if (dynamic) body = `<dynamicFilter${attributes({ type: dynamic.type, val: dynamic.value, maxVal: dynamic.limit })}/>`;
    else if (color) body = `<colorFilter${attributes({ dxfId: addLook(color.look), cellColor: color.font ? 0 : undefined })}/>`;
    else if (icon) body = `<iconFilter${attributes({ iconSet: icon.set, iconId: icon.index })}/>`;
    return `<filterColumn${attributes({ colId: column, hiddenButton: hidden })}>${body}</filterColumn>`;
  }).join('');
  return `<autoFilter ref="${filter.ref}">${columns}</autoFilter>`;
}

function lookTable(existing: string[] = []) {
  const added = new Map<string, number>();
  return {
    all: existing,
    add: (look: RuleLook) => {
      const xml = lookXml(look);
      let index = added.get(xml);
      if (index === undefined) {
        index = existing.push(xml) - 1;
        added.set(xml, index);
      }
      return index;
    },
  };
}

export async function attachBookRules(data: WorkbookData, rules: BookRules, from1904 = false) {
  const holdsDates = dateReader(data);
  const formats: Record<string, unknown> = {};
  const filters: Record<string, unknown> = {};
  for (const [index, id] of data.sheetOrder.entries()) {
    const sheet = data.sheets[id];
    const own = rules.get(sheet?.name ?? '');
    if (!own || !hasRules(own)) continue;
    const looks = lookTable();
    const { plain, extension } = ruleBlocksXml(own.blocks, looks.add);
    const filter = own.filter ?? own.tables[0];
    const rebased = (xml: string) => (from1904 ? laterRules(xml, data, sheet, holdsDates) : xml);
    const filterText = filter && rebased(filterModelXml(filter, looks.add));
    const styles: FormatStyles = { differentials: looks.all, theme: [] };
    const shown = shownFormats(readConditionalFormats(rebased(`${plain.join('')}${extension}`), styles, sheet.rowCount, sheet.columnCount, formatPrefix(index)), sheet);
    const model = filterText && await readShownFilter(filterText, [], data, sheet, styles);
    if (shown.length) formats[id] = shown;
    if (model) filters[id] = model.model;
  }
  replaceResources(data, [[FORMAT_RESOURCE, formats], [FILTER_RESOURCE, filters]]);
}

function withFilterNames(workbook: string, filters: Map<string, string>) {
  const sheets = [...workbook.matchAll(/<sheet\b[^>]*>/g)].map(([tag]) => readAttribute(tag, 'name') ?? '');
  const block = /<definedNames>([\s\S]*?)<\/definedNames>/.exec(workbook);
  const wanted = new Map([...filters].map(([name, ref]) => [sheets.indexOf(name), ref] as const).filter(([index]) => index >= 0));
  const kept = [...(block?.[1] ?? '').matchAll(/<definedName\b[^>]*>[^<]*<\/definedName>/g)].map(([whole]) => whole).filter((whole) => !(readAttribute(whole, 'name') === '_xlnm._FilterDatabase' && wanted.has(Number(readAttribute(whole, 'localSheetId') ?? -1))));
  const added = [...wanted].map(([index, ref]) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${index}" hidden="1">${escapeXml(`${quoteSheetName(sheets[index])}!${absoluteRange(ref)}`)}</definedName>`);
  if (!added.length) return workbook;
  const without = block ? workbook.replace(block[0], '') : workbook;
  const anchor = /<\/externalReferences>/.exec(without)?.[0] ?? '</sheets>';
  return without.replace(anchor, () => `${anchor}<definedNames>${kept.join('')}${added.join('')}</definedNames>`);
}

function withRules(xml: string, own: SheetRules, addLook: AddLook, keepFilter: boolean) {
  const split = splitRoot(xml, 'worksheet');
  if (!split) return xml;
  const { plain, extension } = ruleBlocksXml(own.blocks, addLook);
  if (own.blocks.length) {
    split.children = split.children.filter((item) => item.name !== 'conditionalFormatting');
    for (const block of plain) insertSheetChild(split, 'conditionalFormatting', block);
    const list = split.children.find((item) => item.name === 'extLst');
    const kept = (list?.xml.match(/<ext\b[^>]*?(?:\/>|>[\s\S]*?<\/ext>)/g) ?? []).filter((item) => !/<x14:conditionalFormattings\b/.test(item));
    split.children = split.children.filter((item) => item !== list);
    if (extension || kept.length) insertSheetChild(split, 'extLst', `<extLst>${extension}${kept.join('')}</extLst>`);
  }
  const filter = own.filter ?? (keepFilter ? undefined : own.tables[0]);
  if (filter) {
    split.children = split.children.filter((item) => item.name !== 'autoFilter');
    insertSheetChild(split, 'autoFilter', filterModelXml(filter, addLook));
  }
  return joinRoot(split);
}

export async function writeXlsxRules(zip: JSZip, sheets: readonly { path: string; name: string }[], rules: BookRules) {
  const styles = await zip.file('xl/styles.xml')?.async('string');
  if (!styles) return;
  const looks = lookTable(readDifferentials(styles));
  const before = looks.all.length;
  const filters = new Map<string, string>();
  for (const { path, name } of sheets) {
    const own = rules.get(name);
    const xml = own && hasRules(own) ? await zip.file(path)?.async('string') : undefined;
    if (!xml) continue;
    const tabled = /<tableParts\b/.test(xml);
    zip.file(path, withRules(xml, own!, looks.add, tabled));
    const filter = own!.filter ?? (tabled ? undefined : own!.tables[0]);
    if (filter) filters.set(name, filter.ref);
  }
  const workbook = filters.size ? await zip.file('xl/workbook.xml')?.async('string') : undefined;
  if (workbook) zip.file('xl/workbook.xml', withFilterNames(workbook, filters));
  if (looks.all.length === before) return;
  const list = `<dxfs count="${looks.all.length}">${looks.all.join('')}</dxfs>`;
  const present = /<dxfs\b[^>]*?(?:\/>|>[\s\S]*?<\/dxfs>)/;
  zip.file('xl/styles.xml', present.test(styles) ? styles.replace(present, () => list) : styles.replace(/<tableStyles\b|<colors\b|<extLst\b|<\/styleSheet>/, (next) => list + next));
}
