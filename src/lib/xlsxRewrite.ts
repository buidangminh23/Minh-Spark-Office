import { decodeXmlEntities } from './miniXml';
import { relativeFormulaShift, shiftFormula, shiftRange, shiftSqref, type ShiftContext } from './sheetShift';
import { MAX_SHEET_COLUMN, MAX_SHEET_ROW, parseArea } from './xlsxFormula';

export const escapeXml = (text: string) =>
  text.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/\r/g, '&#13;');

const escapeAttribute = (text: string) => escapeXml(text).replace(/\n/g, '&#10;').replace(/\t/g, '&#9;');

export function readAttribute(tag: string, name: string): string | undefined {
  const head = /^<[^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>/.exec(tag)?.[0] ?? tag;
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(head);
  return match ? decodeXmlEntities(match[1] ?? match[2]) : undefined;
}

export function writeAttribute(element: string, name: string, value: string | undefined): string {
  const pattern = new RegExp(`(^<[^>]*?)\\s${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`);
  if (pattern.test(element)) return element.replace(pattern, (_, head: string) => (value === undefined ? head : `${head} ${name}="${escapeAttribute(value)}"`));
  return value === undefined ? element : element.replace(/^<[^\s/>]+/, (head) => `${head} ${name}="${escapeAttribute(value)}"`);
}

const elements = (name: string) => new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`, 'g');

const formulaText = (xml: string, names: string, shift: (formula: string) => string) =>
  xml.replace(new RegExp(`(<(${names})\\b[^>]*>)([^<]*)(</\\2>)`, 'g'), (_, open: string, _name: string, body: string, close: string) => open + escapeXml(shift(decodeXmlEntities(body))) + close);

function shiftRuleBlock(xml: string, context: ShiftContext) {
  const sqref = readAttribute(xml, 'sqref') ?? '';
  const moved = shiftSqref(sqref, context.own);
  if (!moved) return '';
  const shift = relativeFormulaShift(sqref, context);
  const formulas = formulaText(xml, 'formula|formula1|formula2', shift)
    .replace(/<cfvo\b[^>]*>/g, (tag) => (readAttribute(tag, 'type') === 'formula' || /[A-Za-z$]/.test(readAttribute(tag, 'val') ?? '') ? writeAttribute(tag, 'val', shift(readAttribute(tag, 'val') ?? '')) : tag));
  return writeAttribute(formulas, 'sqref', moved);
}

function shiftExtendedBlock(xml: string, context: ShiftContext) {
  const sqref = decodeXmlEntities(/<xm:sqref>([^<]*)<\/xm:sqref>/.exec(xml)?.[1] ?? '');
  const moved = shiftSqref(sqref, context.own);
  if (!moved) return '';
  return formulaText(xml, 'xm:f', relativeFormulaShift(sqref, context)).replace(/<xm:sqref>[^<]*<\/xm:sqref>/, `<xm:sqref>${moved}</xm:sqref>`);
}

const EXTENDED_BLOCKS: [string, string][] = [
  ['x14:conditionalFormatting', 'x14:conditionalFormattings'],
  ['x14:dataValidation', 'x14:dataValidations'],
  ['x14:sparkline', 'x14:sparklines'],
];

function shiftExtensions(xml: string, context: ShiftContext) {
  let result = xml;
  for (const [name, list] of EXTENDED_BLOCKS) {
    result = result.replace(elements(name), (block) => shiftExtendedBlock(block, context));
    const count = (result.match(new RegExp(`<${name}\\b`, 'g')) ?? []).length;
    if (/count=/.test(new RegExp(`<${list}\\b[^>]*>`).exec(result)?.[0] ?? '')) result = result.replace(new RegExp(`<${list}\\b[^>]*>`), (tag) => writeAttribute(tag, 'count', String(count)));
  }
  result = result.replace(elements('x14:sparklineGroup'), (group) => (/<x14:sparkline\b/.test(group) ? group : ''));
  return result.replace(elements('ext'), (ext) => (/<x14:(?:conditionalFormattings|dataValidations|sparklineGroups)\b[^>]*(?:\/>|>\s*<\/)/.test(ext) ? '' : ext)).replace(/<extLst>\s*<\/extLst>/, '');
}

export function shiftAutoFilter(xml: string, context: ShiftContext, offset = 0): string {
  const ref = readAttribute(xml, 'ref') ?? '';
  const area = parseArea(ref);
  const moved = shiftRange(ref, context.own);
  const target = moved && parseArea(moved);
  if (!area || !target) return '';
  const columns = xml.replace(elements('filterColumn'), (column) => {
    const at = context.own.columns.exact(area.start.column + Number(readAttribute(column, 'colId') ?? 0));
    return at === null ? '' : writeAttribute(column, 'colId', String(at - target.start.column + offset));
  });
  return writeAttribute(columns.replace(elements('sortState'), (sort) => shiftSort(sort, context)), 'ref', moved);
}

function shiftSort(xml: string, context: ShiftContext) {
  const moved = shiftRange(readAttribute(xml, 'ref') ?? '', context.own);
  if (!moved) return '';
  const conditions = xml.replace(/<sortCondition\b[^>]*>/g, (tag) => {
    const ref = shiftRange(readAttribute(tag, 'ref') ?? '', context.own);
    return ref ? writeAttribute(tag, 'ref', ref) : '';
  });
  return /<sortCondition\b/.test(conditions) ? writeAttribute(conditions, 'ref', moved) : '';
}

const filterList = (xml: string, item: RegExp, map: (element: string) => string) => {
  const result = xml.replace(item, map);
  return item.test(result) ? result : '';
};

const listItems = (name: string) => new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`, 'g');

export function shiftSheetChild(name: string, xml: string, context: ShiftContext): string {
  const { rows, columns } = context.own;
  switch (name) {
    case 'conditionalFormatting': return shiftRuleBlock(xml, context);
    case 'dataValidations': {
      const rules = filterList(xml, listItems('dataValidation'), (rule) => shiftRuleBlock(rule, context));
      return rules && writeAttribute(rules, 'count', String(rules.match(/<dataValidation\b/g)?.length ?? 0));
    }
    case 'hyperlinks': return filterList(xml, listItems('hyperlink'), (link) => {
      const ref = shiftRange(readAttribute(link, 'ref') ?? '', context.own);
      if (!ref) return '';
      const location = readAttribute(link, 'location');
      return writeAttribute(location ? writeAttribute(link, 'location', shiftFormula(location, context)) : link, 'ref', ref);
    });
    case 'autoFilter': return shiftAutoFilter(xml, context);
    case 'protectedRanges': return filterList(xml, listItems('protectedRange'), (range) => {
      const sqref = shiftSqref(readAttribute(range, 'sqref') ?? '', context.own);
      return sqref && writeAttribute(range, 'sqref', sqref);
    });
    case 'rowBreaks':
    case 'colBreaks': {
      const breaks = xml.replace(/<brk\b[^>]*?\/>/g, (tag) => {
        const at = (name === 'rowBreaks' ? rows : columns).start(Number(readAttribute(tag, 'id') ?? 0));
        return at ? writeAttribute(tag, 'id', String(at)) : '';
      });
      const count = breaks.match(/<brk\b/g)?.length ?? 0;
      return count ? writeAttribute(writeAttribute(breaks, 'count', String(count)), 'manualBreakCount', String(breaks.match(/<brk\b[^>]*\bman="(?:1|true)"/g)?.length ?? 0)) : '';
    }
    case 'ignoredErrors': return filterList(xml, listItems('ignoredError'), (range) => {
      const sqref = shiftSqref(readAttribute(range, 'sqref') ?? '', context.own);
      return sqref && writeAttribute(range, 'sqref', sqref);
    });
    case 'extLst': return shiftExtensions(xml, context);
    case 'controls':
    case 'oleObjects': return shiftAnchors(xml, context);
    default: return xml;
  }
}

function shiftAnchors(xml: string, context: ShiftContext) {
  const { rows, columns } = context.own;
  const move = (axis: typeof rows, limit: number) => (_: string, open: string, value: string, close: string) => {
    const index = Number(value);
    return open + Math.min(limit, axis.exact(index) ?? axis.start(index) ?? index) + close;
  };
  return xml.replace(/(<xdr:row>)(\d+)(<\/xdr:row>)/g, move(rows, MAX_SHEET_ROW)).replace(/(<xdr:col>)(\d+)(<\/xdr:col>)/g, move(columns, MAX_SHEET_COLUMN));
}

function shiftVml(xml: string, context: ShiftContext) {
  const { rows, columns } = context.own;
  return xml.replace(/<v:shape\b[\s\S]*?<\/v:shape>/g, (shape) => {
    const row = /<x:Row>\s*(\d+)\s*<\/x:Row>/.exec(shape);
    const column = /<x:Column>\s*(\d+)\s*<\/x:Column>/.exec(shape);
    if (row && column) {
      const toRow = rows.exact(Number(row[1]));
      const toColumn = columns.exact(Number(column[1]));
      if (toRow === null || toColumn === null) return '';
      const down = toRow - Number(row[1]);
      const across = toColumn - Number(column[1]);
      return shape.replace(row[0], `<x:Row>${toRow}</x:Row>`).replace(column[0], `<x:Column>${toColumn}</x:Column>`)
        .replace(/<x:Anchor>([^<]*)<\/x:Anchor>/, (_, body: string) => `<x:Anchor>${body.split(',').map((part, index) => (index % 2 ? part.trim() : Math.max(0, Number(part) + (index % 4 ? down : across)))).join(', ')}</x:Anchor>`);
    }
    return formulaText(shape, 'x:FmlaLink|x:FmlaRange|x:FmlaMacro|x:FmlaGroup', (formula) => shiftFormula(formula, context))
      .replace(/<x:Anchor>([^<]*)<\/x:Anchor>/, (_, body: string) => `<x:Anchor>${body.split(',').map((part, index) => {
        if (index % 2) return part.trim();
        const axis = index % 4 ? rows : columns;
        const at = Number(part);
        return axis.exact(at) ?? axis.start(at) ?? at;
      }).join(', ')}</x:Anchor>`);
  });
}

const shiftReferences = (xml: string, tag: string, context: ShiftContext) => xml.replace(listItems(tag), (item) => {
  const ref = shiftRange(readAttribute(item, 'ref') ?? '', context.own);
  return ref ? writeAttribute(item, 'ref', ref) : '';
});

export function shiftPart(path: string, xml: string, context: ShiftContext): string {
  if (/\/drawings\/[^/]+\.vml$/i.test(path)) return shiftVml(xml, context);
  if (/\/drawings\/[^/]+\.xml$/i.test(path)) return shiftAnchors(xml, context).replace(/<xdr:sp\b[^>]*\btextlink="[^"]+"[^>]*>/g, (tag) => writeAttribute(tag, 'textlink', shiftFormula(readAttribute(tag, 'textlink')!, context)));
  if (/\/charts\/[^/]+\.xml$/i.test(path)) return formulaText(xml, 'c:f|cx:f|c15:f', (formula) => shiftFormula(formula, context));
  if (/\/comments[^/]*\.xml$/i.test(path)) return shiftReferences(xml, 'comment', context);
  if (/\/threadedComments\/[^/]+\.xml$/i.test(path)) return shiftReferences(xml, 'threadedComment', context);
  if (/\/pivotTables\/[^/]+\.xml$/i.test(path)) return xml.replace(/<location\b[^>]*>/, (tag) => writeAttribute(tag, 'ref', shiftRange(readAttribute(tag, 'ref') ?? '', context.own) ?? undefined));
  if (/\/pivotCache\/pivotCacheDefinition[^/]*\.xml$/i.test(path)) return xml.replace(/<worksheetSource\b[^>]*>/, (tag) => {
    const target = context.find(readAttribute(tag, 'sheet') ?? '');
    const ref = readAttribute(tag, 'ref');
    if (!target || !ref) return tag;
    return writeAttribute(writeAttribute(tag, 'ref', shiftRange(ref, target) ?? ref), 'sheet', target.name);
  });
  if (/\/ctrlProps\/[^/]+\.xml$/i.test(path)) return xml.replace(/<formControlPr\b[^>]*>/, (tag) => ['fmlaLink', 'fmlaRange', 'fmlaTxbx', 'fmlaGroup'].reduce((result, name) => {
    const formula = readAttribute(result, name);
    return formula ? writeAttribute(result, name, shiftFormula(formula, context)) : result;
  }, tag));
  return xml;
}

type HeaderText = { text: string; plain: boolean };
export type TableResult = { xml: string; renamed: [string, string][]; name: string; headers: { row: number; column: number; text: string }[] } | null;

const storedText = (text: string) => text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
export const tableText = (text: string) => text.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_').replace(/\r\n?|\n/g, '_x000a_');

export const tableColumnName = (tag: string) => storedText(readAttribute(tag, 'name') ?? '');

export function rebuildTable(xml: string, context: ShiftContext, headerText: (row: number, column: number) => HeaderText): TableResult {
  const root = /<table\b[^>]*>/.exec(xml)?.[0];
  const list = /<tableColumns\b[^>]*>([\s\S]*?)<\/tableColumns>/.exec(xml);
  if (!root || !list) return null;
  const ref = readAttribute(root, 'ref') ?? '';
  const source = parseArea(ref);
  const movedRef = shiftRange(ref, context.own);
  const target = movedRef && parseArea(movedRef);
  const hasHeader = readAttribute(root, 'headerRowCount') !== '0';
  if (!source || !target || (hasHeader && context.own.rows.exact(source.start.row) === null)) return null;
  const minimumRows = (hasHeader ? 1 : 0) + 1 + Number(readAttribute(root, 'totalsRowCount') ?? 0);
  if (target.end.row - target.start.row + 1 < minimumRows) return null;
  const items = list[1].match(listItems('tableColumn')) ?? [];
  let nextId = Math.max(0, ...items.map((item) => Number(readAttribute(item, 'id') ?? 0))) + 1;
  const renamed: [string, string][] = [];
  const used = new Set<string>();
  const columns: string[] = [];
  const headers: { row: number; column: number; text: string }[] = [];
  for (let column = target.start.column; column <= target.end.column; column += 1) {
    const origin = context.own.columns.origin(column);
    const item = origin === null ? undefined : items[origin - source.start.column];
    const before = item ? tableColumnName(item) : '';
    const header = hasHeader ? headerText(target.start.row, column) : { text: before, plain: true };
    const base = header.text || `Cột${column - target.start.column + 1}`;
    let name = base;
    for (let counter = 2; used.has(name.toLowerCase()); counter += 1) name = `${base}${counter}`;
    used.add(name.toLowerCase());
    if (hasHeader && (!header.plain || name !== header.text)) headers.push({ row: target.start.row, column, text: name });
    if (item && before.replace(/\r\n?/g, '\n') === name) { columns.push(item); continue; }
    if (item && before) renamed.push([before, name]);
    columns.push(item ? writeAttribute(item, 'name', tableText(name)) : `<tableColumn id="${nextId++}" name="${escapeAttribute(tableText(name))}"/>`);
  }
  const body = formulaText(columns.join(''), 'calculatedColumnFormula|totalsRowFormula', (formula) => shiftFormula(formula, context));
  let result = xml.replace(list[0], () => `<tableColumns count="${columns.length}">${body}</tableColumns>`).replace(root, () => writeAttribute(root, 'ref', movedRef));
  result = result.replace(elements('autoFilter'), (filter) => shiftAutoFilter(filter, context)).replace(/(<\/autoFilter>|<autoFilter\b[^>]*\/>)(<sortState\b[\s\S]*?<\/sortState>)/, (_, filter: string, sort: string) => filter + shiftSort(sort, context));
  return { xml: result, renamed, headers, name: readAttribute(root, 'displayName') ?? readAttribute(root, 'name') ?? '' };
}
