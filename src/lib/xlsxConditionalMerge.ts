import type { SheetData } from './sheetTypes';
import { differentialStyle, formatRuleXml, type ConditionalFormat } from './xlsxConditionalFormat';
import { usesReferences, type SourceFormat } from './xlsxConditionalImport';
import type { GridRange } from './xlsxExtras';
import { insertSheetChild, type SplitXml } from './xlsxPreserve';
import { writeAttribute } from './xlsxRewrite';

const MAIN_2009 = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main';
const EXCEL_2006 = 'http://schemas.microsoft.com/office/excel/2006/main';
const FORMAT_EXTENSION = '{78C0D931-6437-407d-A8EE-F0AAD7539E65}';
const LINK_EXTENSION = '{B025F937-C7B1-47D3-B67F-A62EFF666E3E}';

type Written = { source?: SourceFormat; untouched: boolean; main: string; extended: string };
export type FormatMerge = {
  xml: SplitXml;
  sheet: SheetData;
  rules: ConditionalFormat[] | undefined;
  source: SourceFormat[];
  original: () => SourceFormat[];
  displayed: boolean;
  addStyle: (xml: string) => number;
  rangeList: (ranges: readonly GridRange[], sheet: SheetData) => string[];
  read: (formula: string) => string;
};

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : value;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== null).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, item]) => [key, canonical(item)]));
}

const signature = (value: unknown) => JSON.stringify(canonical(value) ?? null);
const rangeSignature = (ranges: readonly GridRange[] = []) => ranges.map((range) => [range.startRow, range.endRow, range.startColumn, range.endColumn].join(',')).sort().join(';');
const readings = (source: SourceFormat | undefined) => [source?.model, source?.fallback?.model].filter((model): model is ConditionalFormat => !!model);
const sameRule = (a: ConditionalFormat, b: ConditionalFormat) => !a.stopIfTrue === !b.stopIfTrue && signature(a.rule) === signature(b.rule);

const identifier = () => `{${crypto.randomUUID().toUpperCase()}}`;

function keptRule(source: SourceFormat, sqref?: string): Written {
  const extendedXml = (xml: string) => (sqref ? xml.replace(/<xm:sqref>[^<]*<\/xm:sqref>/, () => `<xm:sqref>${sqref}</xm:sqref>`) : xml);
  if (source.extended) return { source, untouched: !sqref, main: '', extended: extendedXml(`${source.open}${source.xml}<xm:sqref>${source.sqref}</xm:sqref></x14:conditionalFormatting>`) };
  return { source, untouched: !sqref, main: `${sqref ? writeAttribute(source.open, 'sqref', sqref) : source.open}${source.xml}</conditionalFormatting>`, extended: source.companion ? extendedXml(source.companion) : '' };
}

function generatedRule(item: ConditionalFormat, ranges: string[], source: SourceFormat | undefined, merge: FormatMerge): Written | null {
  const rule = formatRuleXml(item.rule, ranges, merge.read);
  if (!rule) return null;
  const sqref = ranges.join(' ');
  const block = (body: string) => `<x14:conditionalFormatting xmlns:xm="${EXCEL_2006}">${body}<xm:sqref>${sqref}</xm:sqref></x14:conditionalFormatting>`;
  if (rule.extended) return { source, untouched: false, main: '', extended: block(`<x14:cfRule ${rule.attributes} priority="1" id="${identifier()}">${rule.body}</x14:cfRule>`) };
  let style = '';
  if (rule.styled) {
    const known = source && !source.extended ? /\bdxfId="(\d+)"/.exec(source.xml)?.[1] : undefined;
    const same = known !== undefined && signature(source?.model?.rule.style) === signature(item.rule.style);
    style = ` dxfId="${same ? known : merge.addStyle(differentialStyle(item.rule.style, source?.differential))}"`;
  }
  const id = rule.companion ? identifier() : '';
  const link = id && `<extLst><ext xmlns:x14="${MAIN_2009}" uri="${LINK_EXTENSION}"><x14:id>${id}</x14:id></ext></extLst>`;
  return {
    source,
    untouched: false,
    main: `<conditionalFormatting sqref="${sqref}"><cfRule ${rule.attributes}${style} priority="1"${item.stopIfTrue && rule.styled ? ' stopIfTrue="1"' : ''}>${rule.body}${link}</cfRule></conditionalFormatting>`,
    extended: id && block(`<x14:cfRule type="dataBar" id="${id}">${rule.companion}</x14:cfRule>`),
  };
}

function writeRules(xml: SplitXml, written: Written[]) {
  const prioritized = (text: string, index: number) => text.replace(/<(?:x14:)?cfRule\b[^>]*>/, (tag) => (/\bpriority=/.test(tag) ? writeAttribute(tag, 'priority', String(index + 1)) : tag));
  xml.children = xml.children.filter((child) => child.name !== 'conditionalFormatting');
  written.forEach((item, index) => { if (item.main) insertSheetChild(xml, 'conditionalFormatting', prioritized(item.main, index)); });
  const extended = written.map((item, index) => prioritized(item.extended, index)).join('');
  const list = xml.children.find((child) => child.name === 'extLst');
  const kept = (list?.xml.match(/<ext\b[^>]*?(?:\/>|>[\s\S]*?<\/ext>)/g) ?? []).filter((item) => !/<x14:conditionalFormattings\b/.test(item));
  const own = extended && `<ext xmlns:x14="${MAIN_2009}" uri="${FORMAT_EXTENSION}"><x14:conditionalFormattings>${extended}</x14:conditionalFormattings></ext>`;
  xml.children = xml.children.filter((child) => child !== list);
  if (own || kept.length) insertSheetChild(xml, 'extLst', `<extLst>${own}${kept.join('')}</extLst>`);
}

export function mergeConditionalFormats(merge: FormatMerge) {
  const { sheet, source, displayed, rules } = merge;
  const known = new Map(displayed ? source.map((item) => [item.id, item]) : []);
  let originals: Map<string, SourceFormat> | undefined;
  const originalOf = (id: string) => (originals ??= new Map(merge.original().map((item) => [item.id, item]))).get(id);
  const written: Written[] = [];
  for (const shown of rules ?? []) {
    const origin = known.get(shown.cfId ?? '');
    let item = shown;
    const ranges = item.rule ? merge.rangeList(item.ranges ?? [], sheet) : [];
    if (!ranges.length) continue;
    if (origin?.model) {
      const matching = readings(origin).some((model) => sameRule(model, item));
      if (matching && rangeSignature(item.ranges) === rangeSignature(origin.model.ranges)) { written.push(keptRule(origin)); continue; }
      const initial = originalOf(origin.id);
      if (initial?.model && readings(initial).some((model) => sameRule(model, item))) {
        if ([initial.model, origin.model].some((model) => rangeSignature(item.ranges) === rangeSignature(model.ranges))) { written.push(keptRule(origin)); continue; }
        if (!matching) item = { ...item, rule: origin.model.rule };
      }
      if (matching && !usesReferences(origin.xml) && !usesReferences(origin.companion ?? '')) { written.push(keptRule(origin, ranges.join(' '))); continue; }
    }
    const created = generatedRule(item, ranges, origin, merge) ?? (origin ? keptRule(origin) : null);
    if (created) written.push(created);
  }
  const remaining = displayed ? (rules ? source.filter((item) => !item.model) : source) : source;
  if (!displayed && !written.length) return;
  for (const item of remaining) {
    const at = displayed ? written.findIndex((entry) => entry.source && entry.source.priority > item.priority) : -1;
    written.splice(at < 0 ? written.length : at, 0, keptRule(item));
  }
  if (written.length === source.length && written.every((item, index) => item.untouched && item.source === source[index])) return;
  writeRules(merge.xml, written);
}
