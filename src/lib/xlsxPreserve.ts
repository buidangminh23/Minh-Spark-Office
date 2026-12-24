import JSZip from 'jszip';
import { worksheetPaths } from './xlsmPackage';
import { decodeXmlEntities } from './miniXml';
import { cellName, relativeFormulaShift, sheetAxes, shiftFormula, shiftRange, shiftSqref, tagAxis, unmoved, type ShiftContext, type ShiftTarget } from './sheetShift';
import type { SheetData, SourcePackage, WorkbookData } from './sheetTypes';
import { columnNumber, parseArea } from './xlsxFormula';
import { uniquePriorities } from './xlsxConditionalImport';
import { readDataValidations } from './xlsxExtras';
import { readDataTables, restoreDataTables, type SourceDataTable } from './xlsxCellParts';
import { withoutShownLinks, type ShownLinks } from './xlsxLinks';
import { escapeXml, readAttribute, rebuildTable, shiftPart, shiftSheetChild, tableColumnName, writeAttribute } from './xlsxRewrite';

const MAX_ARCHIVE_CHARS = 32_000_000;
const SKIPPED_PARTS = /^(xl\/vbaProject\.bin|xl\/sharedStrings\.xml|xl\/styles\.xml|xl\/calcChain\.xml|xl\/metadata\.xml|docProps\/|customXml\/|_rels\/)/;
const STYLES_PART = 'xl/styles.xml';
const WORKBOOK_PART = 'xl/workbook.xml';
const WORKBOOK_RELS = 'xl/_rels/workbook.xml.rels';
const THEME_FOLDER = 'xl/theme/';
const THEME_PART = /^xl\/theme\/[^/]+\.xml$/;
const WORKBOOK_ORDER = [
  'fileVersion', 'fileSharing', 'workbookPr', 'mc:AlternateContent', 'workbookProtection', 'bookViews', 'sheets', 'functionGroups', 'externalReferences',
  'definedNames', 'calcPr', 'oleSize', 'customWorkbookViews', 'pivotCaches', 'smartTagPr', 'smartTagTypes', 'webPublishing', 'fileRecoveryPr', 'webPublishObjects', 'extLst',
];
const KEPT_WORKBOOK_CHILDREN = new Set(['workbookProtection', 'externalReferences', 'pivotCaches', 'extLst']);
const KEPT_WORKBOOK_LINKS = /\/(?:connections|person)$/;
const POSITIONAL_CHILD = /<(?:conditionalFormatting|dataValidations|hyperlinks|autoFilter|protectedRanges|rowBreaks|colBreaks|ignoredErrors|drawing|legacyDrawing|oleObjects|controls|tableParts|extLst)\b/;
const POSITIONAL_PART = /^xl\/(?:charts|pivotCache)\//;
const LINKED_CHILDREN = new Set(['drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture']);
const WORKSHEET_ORDER = [
  'sheetPr', 'dimension', 'sheetViews', 'sheetFormatPr', 'cols', 'sheetData', 'sheetCalcPr', 'sheetProtection', 'protectedRanges',
  'scenarios', 'autoFilter', 'sortState', 'dataConsolidate', 'customSheetViews', 'mergeCells', 'phoneticPr', 'conditionalFormatting',
  'dataValidations', 'hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks',
  'customProperties', 'cellWatches', 'ignoredErrors', 'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture',
  'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst',
];
const KEPT_WHEN_MISSING = new Set([
  'sheetProtection', 'protectedRanges', 'autoFilter', 'conditionalFormatting', 'dataValidations', 'hyperlinks', 'drawing',
  'legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls', 'tableParts', 'ignoredErrors', 'extLst',
]);
const ALWAYS_FROM_SOURCE = new Set(['printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks']);

type Child = { name: string; xml: string };
export type SplitXml = { head: string; children: Child[]; tail: string };
export type Relationship = { id: string; type: string; target: string; external: boolean };

export const attribute = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? '';

function startTagEnd(xml: string, from: number) {
  let quote = '';
  for (let index = from; index < xml.length; index += 1) {
    const char = xml[index];
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '>') return index;
  }
  return -1;
}

function elementEnd(xml: string, from: number, name: string) {
  const first = startTagEnd(xml, from);
  if (first < 0) return -1;
  if (xml[first - 1] === '/') return first + 1;
  const tags = new RegExp(`<(/?)${name.replace(/[.:]/g, '\\$&')}(?=[\\s>/])`, 'g');
  tags.lastIndex = first + 1;
  let depth = 1;
  for (let match = tags.exec(xml); match; match = tags.exec(xml)) {
    const end = startTagEnd(xml, match.index);
    if (end < 0) return -1;
    if (match[1]) depth -= 1;
    else if (xml[end - 1] !== '/') depth += 1;
    if (!depth) return end + 1;
    tags.lastIndex = end + 1;
  }
  return -1;
}

const wrappedName = (xml: string) => /<mc:Choice\b[^>]*>\s*<([A-Za-z0-9:]+)/.exec(xml)?.[1] ?? 'mc:AlternateContent';

export function splitRoot(xml: string, root: string): SplitXml | null {
  const start = xml.search(new RegExp(`<${root}(?=[\\s>])`));
  const close = xml.lastIndexOf(`</${root}>`);
  if (start < 0 || close < 0) return null;
  const headEnd = startTagEnd(xml, start) + 1;
  const children: Child[] = [];
  let position = headEnd;
  while (position < close) {
    const next = xml.indexOf('<', position);
    if (next < 0 || next >= close) break;
    const tag = /^<([A-Za-z0-9:._-]+)/.exec(xml.slice(next, next + 80))?.[1];
    const end = tag ? elementEnd(xml, next, tag) : -1;
    if (!tag || end < 0) return null;
    const body = xml.slice(next, end);
    children.push({ name: tag === 'mc:AlternateContent' ? wrappedName(body) : tag, xml: body });
    position = end;
  }
  return { head: xml.slice(0, headEnd), children, tail: xml.slice(close) };
}

export const joinRoot = (parsed: SplitXml) => parsed.head + parsed.children.map((child) => child.xml).join('') + parsed.tail;

const orderOf = (name: string, order: string[]) => {
  const index = order.indexOf(name);
  return index < 0 ? order.length : index;
};

function insertChild(children: Child[], child: Child, order: string[]) {
  const rank = orderOf(child.name, order);
  const at = children.findIndex((existing) => orderOf(existing.name, order) > rank);
  children.splice(at < 0 ? children.length : at, 0, child);
}

export const insertSheetChild = (parsed: SplitXml, name: string, xml: string) => insertChild(parsed.children, { name, xml }, WORKSHEET_ORDER);

const styleSection = (styleSheet: string, name: string) => new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`).exec(styleSheet)?.[0];

function replaceStyleSection(styleSheet: string, name: string, block: string, following: string) {
  const existing = styleSection(styleSheet, name);
  if (existing) return styleSheet.replace(existing, () => block);
  const anchor = new RegExp(`<(?:${following})\\b`).exec(styleSheet)?.index ?? styleSheet.lastIndexOf('</styleSheet>');
  return styleSheet.slice(0, anchor) + block + styleSheet.slice(anchor);
}

export const insertStyles = (styleSheet: string, block: string) => replaceStyleSection(styleSheet, 'dxfs', block, 'tableStyles|colors|extLst');

export const relsPathOf = (part: string) => part.replace(/([^/]+)$/, '_rels/$1.rels');

export function resolveTarget(part: string, target: string) {
  if (target.startsWith('/')) return target.slice(1);
  const segments = part.split('/').slice(0, -1);
  for (const piece of target.split('/')) {
    if (piece === '..') segments.pop();
    else if (piece !== '.') segments.push(piece);
  }
  return segments.join('/');
}

const relativeTarget = (part: string, target: string) => {
  const from = part.split('/').slice(0, -1);
  const to = target.split('/');
  let common = 0;
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) common += 1;
  return [...from.slice(common).map(() => '..'), ...to.slice(common)].join('/');
};

export async function writeRelativeTargets(zip: JSZip) {
  for (const file of zip.file(/^xl\/(?:[^/]+\/)*_rels\/[^/]+\.rels$/)) {
    const relationships = readRelationships(await file.async('string'));
    if (!relationships.some((item) => !item.external && item.target.startsWith('/'))) continue;
    const part = file.name.replace(/_rels\/([^/]+)\.rels$/, '$1');
    zip.file(file.name, relationshipsXml(relationships.map((item) => (item.external ? item : { ...item, target: relativeTarget(part, resolveTarget(part, item.target)) }))));
  }
}

const VALUE_PARTS = /^(?:\[Content_Types\]\.xml|_rels\/|docProps\/|xl\/(?:workbook|styles|sharedStrings)\.xml|xl\/_rels\/|xl\/theme\/|xl\/worksheets\/)/;
const VALUE_CHILDREN = new Set(['sheetPr', 'dimension', 'sheetViews', 'sheetFormatPr', 'cols', 'sheetData', 'mergeCells', 'hyperlinks']);

export async function valuePackage(zip: JSZip): Promise<ArrayBuffer> {
  const result = new JSZip();
  const sheetPaths = new Set(await worksheetPaths(zip));
  for (const file of Object.values(zip.files)) {
    if (file.dir || !VALUE_PARTS.test(file.name)) continue;
    if (sheetPaths.has(file.name)) {
      const xml = await file.async('string');
      const parsed = splitRoot(xml, 'worksheet');
      result.file(file.name, parsed ? joinRoot({ ...parsed, children: parsed.children.filter((child) => VALUE_CHILDREN.has(child.name)) }) : xml);
    } else if (/^xl\/worksheets\/_rels\//.test(file.name)) {
      result.file(file.name, relationshipsXml(readRelationships(await file.async('string')).filter((item) => item.type.endsWith('/hyperlink'))));
    } else if (file.name === WORKBOOK_PART) {
      result.file(file.name, (await file.async('string')).replace(/<definedNames>[\s\S]*?<\/definedNames>/, ''));
    } else result.file(file.name, await file.async('uint8array'));
  }
  return result.generateAsync({ type: 'arraybuffer', compression: 'STORE' });
}

export const readRelationships = (xml: string | undefined): Relationship[] =>
  [...(xml ?? '').matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => ({
    id: attribute(tag, 'Id'),
    type: attribute(tag, 'Type'),
    target: attribute(tag, 'Target'),
    external: attribute(tag, 'TargetMode') === 'External',
  }));

const relationshipXml = (item: Relationship) =>
  `<Relationship Id="${item.id}" Type="${item.type}" Target="${item.target}"${item.external ? ' TargetMode="External"' : ''}/>`;

export const relationshipsXml = (items: Relationship[]) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(relationshipXml).join('')}</Relationships>`;

const text = (zip: JSZip, path: string) => zip.file(path)?.async('string');

const trimmedStyles = (styleSheet: string) => {
  const root = /<styleSheet\b[^>]*>/.exec(styleSheet)?.[0];
  return root && `${root}${styleSection(styleSheet, 'dxfs') ?? ''}${styleSection(styleSheet, 'tableStyles') ?? ''}</styleSheet>`;
};

export async function captureSourcePackage(zip: JSZip, data: WorkbookData, displayed?: SourcePackage['displayed'], links?: ShownLinks): Promise<SourcePackage | undefined> {
  const paths = await worksheetPaths(zip);
  const sheets: Record<string, string> = {};
  data.sheetOrder.forEach((id, index) => {
    if (paths[index]) sheets[id] = paths[index];
  });
  const kept = new JSZip();
  const sheetPaths = new Set(paths);
  const plainTheme = Object.values(zip.files).filter((file) => file.name.startsWith(THEME_FOLDER) && !file.dir).length === 1;
  let positional = !!links?.size;
  const dataTables: Record<string, SourceDataTable[]> = {};
  for (const [path, file] of Object.entries(zip.files)) {
    if (file.dir || SKIPPED_PARTS.test(path) || (path.startsWith(THEME_FOLDER) && !plainTheme)) continue;
    if (!sheetPaths.has(path)) {
      positional ||= POSITIONAL_PART.test(path);
      kept.file(path, await file.async('uint8array'));
      continue;
    }
    const content = await file.async('string');
    const owner = data.sheetOrder.find((id) => sheets[id] === path);
    const tables = owner ? readDataTables(data.sheets[owner], content) : [];
    if (owner && tables.length) dataTables[owner] = tables;
    positional ||= !!tables.length;
    const xml = uniquePriorities(withoutShownLinks(content, links?.get(path)).replace(/<sheetData\b[^>]*>[\s\S]*<\/sheetData>/, '<sheetData/>'));
    positional ||= POSITIONAL_CHILD.test(xml);
    kept.file(path, xml);
  }
  const styles = trimmedStyles(await text(zip, STYLES_PART) ?? '');
  if (styles) kept.file(STYLES_PART, styles);
  const archive = await kept.generateAsync({ type: 'base64', compression: 'DEFLATE' });
  if (archive.length > MAX_ARCHIVE_CHARS) return undefined;
  if (!positional) return { archive, sheets, order: paths, ...(displayed && { displayed }) };
  const tagged: Record<string, [number, number]> = {};
  for (const id of data.sheetOrder) {
    const sheet = data.sheets[id];
    tagAxis(sheet.rowData, sheet.rowCount);
    tagAxis(sheet.columnData, sheet.columnCount);
    tagged[id] = [sheet.rowCount, sheet.columnCount];
  }
  return { archive, sheets, order: paths, tagged, ...(displayed && { displayed }), ...(Object.keys(dataTables).length && { dataTables }) };
}

export class PartCopier {
  private readonly copied = new Map<string, string>();
  readonly contentTypes = new Map<string, string>();
  readonly extensions = new Map<string, string>();

  private readonly source: JSZip;
  private readonly output: JSZip;
  private readonly sourceTypes: string;
  transform?: (path: string, xml: string) => string;

  constructor(source: JSZip, output: JSZip, sourceTypes: string) {
    this.source = source;
    this.output = output;
    this.sourceTypes = sourceTypes;
  }

  private register(sourcePath: string, outputPath: string) {
    const override = new RegExp(`<Override\\b[^>]*PartName="/${sourcePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`).exec(this.sourceTypes)?.[0];
    if (override) this.contentTypes.set(outputPath, attribute(override, 'ContentType'));
    const extension = /\.([A-Za-z0-9]+)$/.exec(sourcePath)?.[1]?.toLowerCase();
    if (!extension) return;
    const fallback = new RegExp(`<Default\\b[^>]*Extension="${extension}"[^>]*>`, 'i').exec(this.sourceTypes)?.[0];
    if (fallback) this.extensions.set(extension, attribute(fallback, 'ContentType'));
  }

  alias(sourcePath: string, outputPath: string) {
    this.copied.set(sourcePath, outputPath);
  }

  async copy(sourcePath: string): Promise<string | null> {
    const known = this.copied.get(sourcePath);
    if (known) return known;
    const file = this.source.file(sourcePath);
    if (!file) return null;
    const xml = this.transform && /\.(?:xml|vml)$/i.test(sourcePath) ? this.transform(sourcePath, await file.async('string')) : undefined;
    if (xml === '') return null;
    let outputPath = sourcePath;
    for (let attempt = 1; this.output.file(outputPath); attempt += 1) outputPath = sourcePath.replace(/([^/]+)$/, `kept${attempt}_$1`);
    this.copied.set(sourcePath, outputPath);
    this.output.file(outputPath, xml ?? await file.async('uint8array'));
    this.register(sourcePath, outputPath);
    const relationships = readRelationships(await text(this.source, relsPathOf(sourcePath)));
    if (relationships.length) this.output.file(relsPathOf(outputPath), relationshipsXml(await this.retarget(sourcePath, relationships)));
    return outputPath;
  }

  async retarget(sourcePath: string, relationships: Relationship[]) {
    const result: Relationship[] = [];
    for (const item of relationships) {
      if (item.external) {
        result.push(item);
        continue;
      }
      const copiedPath = await this.copy(resolveTarget(sourcePath, item.target));
      if (copiedPath) result.push({ ...item, target: `/${copiedPath}` });
    }
    return result;
  }
}

export function mergeNamespaces(outputHead: string, sourceHead: string) {
  let head = outputHead;
  for (const [declaration, prefix] of sourceHead.matchAll(/\sxmlns:([A-Za-z0-9]+)="[^"]*"/g)) {
    if (!new RegExp(`\\sxmlns:${prefix}=`).test(head)) head = head.replace(/>$/, `${declaration}>`);
  }
  const ignorable = new Set(`${attribute(outputHead, 'mc:Ignorable')} ${attribute(sourceHead, 'mc:Ignorable')}`.split(/\s+/).filter(Boolean));
  const declared = [...ignorable].filter((prefix) => new RegExp(`\\sxmlns:${prefix}=`).test(head));
  if (!declared.length || !/\sxmlns:mc=/.test(head)) return head;
  const value = ` mc:Ignorable="${declared.join(' ')}"`;
  return /\smc:Ignorable="[^"]*"/.test(head) ? head.replace(/\smc:Ignorable="[^"]*"/, value) : head.replace(/>$/, `${value}>`);
}

const KEPT_VIEW_ATTRIBUTES = ['showFormulas', 'showRowColHeaders', 'showZeros', 'rightToLeft', 'showRuler', 'showOutlineSymbols', 'showWhiteSpace', 'view'];

function shiftedSelection(xml: string, axes: ShiftTarget): string {
  const [cell, area] = ['activeCell', 'sqref'].map((name) => readAttribute(xml, name) ?? 'A1');
  const active = shiftRange(cell, axes);
  const sqref = shiftSqref(area, axes);
  if (!active || !sqref) return '';
  const moved = writeAttribute(writeAttribute(xml, 'activeCell', active), 'sqref', sqref);
  return sqref.split(' ').length === area.trim().split(/\s+/).length ? moved : writeAttribute(moved, 'activeCellId', undefined);
}

function withViewPlace(xml: string, source: string, axes: ShiftTarget): string {
  const pane = (view: string) => /<pane\b[^>]*>/.exec(view)?.[0];
  const [before, now] = [pane(source), pane(xml)];
  const frozen = (tag: string) => /^frozen/.test(readAttribute(tag, 'state') ?? '');
  if (now ? !before || ['xSplit', 'ySplit'].some((name) => Number(readAttribute(before, name) ?? 0) !== Number(readAttribute(now, name) ?? 0)) : before && frozen(before)) return xml;
  const place = (tag: string, from: string) => {
    const cell = readAttribute(from, 'topLeftCell');
    const moved = cell && shiftRange(cell, axes);
    return moved ? writeAttribute(tag, 'topLeftCell', moved) : tag;
  };
  const selections = (source.match(/<selection\b[^>]*>/g) ?? []).map((tag) => shiftedSelection(tag.replace(/\s*\/?>$/, '/>'), axes)).join('') || (xml.match(/<selection\b[^>]*>/g) ?? []).join('');
  const held = now ?? before;
  const head = place(/<sheetView\b[^>]*>/.exec(xml)![0], /<sheetView\b[^>]*>/.exec(source)![0]).replace(/\s*\/?>$/, '>');
  const body = (held ? place(held, before!).replace(/\s*\/?>$/, '/>') : '') + selections;
  return xml.replace(/<sheetView\b[^>]*?(?:\/>|>[\s\S]*?<\/sheetView>)/, () => (body ? `${head}${body}</sheetView>` : head.replace(/>$/, '/>')));
}

function withSheetViews(children: Child[], source: SplitXml, axes: ShiftTarget) {
  const views = source.children.find((child) => child.name === 'sheetViews')?.xml ?? '';
  const original = /<sheetView\b[^>]*>/.exec(views)?.[0];
  if (!original) return children;
  return children.map((child) => (child.name !== 'sheetViews' ? child : {
    ...child,
    xml: withViewPlace(child.xml, views.replace(/(<\/sheetView>)[\s\S]*/, '$1'), axes).replace(/<sheetView\b[^>]*>/, (tag) => KEPT_VIEW_ATTRIBUTES.reduce((view, name) => {
      const value = readAttribute(original, name);
      return value === undefined || readAttribute(view, name) !== undefined ? view : writeAttribute(view, name, value);
    }, tag)),
  }));
}

function withSheetProperties(children: Child[], source: SplitXml) {
  const kept = source.children.find((child) => child.name === 'sheetPr')?.xml ?? '';
  const index = children.findIndex((child) => child.name === 'sheetPr');
  const current = index < 0 ? '' : children[index].xml;
  const part = (name: string) => [current, kept].map((xml) => new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`).exec(xml)?.[0]).find(Boolean) ?? '';
  const outline = part('outlinePr');
  const fit = part('pageSetUpPr');
  if (!outline && !fit) return children;
  const color = /<tabColor\b[^>]*?(?:\/>|>[\s\S]*?<\/tabColor>)/.exec(current)?.[0] ?? '';
  const head = (/<sheetPr\b[^>]*>/.exec(current)?.[0] ?? '<sheetPr>').replace(/\s*\/>$/, '>');
  const properties = { name: 'sheetPr', xml: `${head}${color}${outline}${fit}</sheetPr>` };
  return index < 0 ? [properties, ...children] : children.map((child, position) => (position === index ? properties : child));
}

function graftChildren(output: SplitXml, source: SplitXml, axes: ShiftTarget, adapt: (child: Child) => string) {
  const present = new Set(output.children.map((child) => child.name));
  const replaced = new Set(source.children.map((child) => child.name).filter((name) => ALWAYS_FROM_SOURCE.has(name)));
  const children = output.children.filter((child) => !replaced.has(child.name));
  for (const child of source.children) {
    if (!ALWAYS_FROM_SOURCE.has(child.name) && (!KEPT_WHEN_MISSING.has(child.name) || present.has(child.name))) continue;
    const xml = adapt(child);
    if (xml) insertChild(children, { name: child.name, xml }, WORKSHEET_ORDER);
  }
  return { head: mergeNamespaces(output.head, source.head), children: withSheetProperties(withSheetViews(children, source, axes), source), tail: output.tail };
}

const LINK_ATTRIBUTE = /\br:(id|embed|link|pict)="([^"]*)"/g;

const elementPattern = (name: string) => `<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`;

function pruneExtensions(xml: string, renamed: Map<string, string>) {
  const unresolved = (tag: string) => [...tag.matchAll(LINK_ATTRIBUTE)].some((match) => !renamed.has(match[2]));
  if (!unresolved(xml)) return xml;
  const kept = xml.replace(/<ext\b[^>]*>[\s\S]*?<\/ext>/g, (extension) => {
    if (!unresolved(extension)) return extension;
    const rest = extension.replace(/<[\w:]+\b[^>]*\/>/g, (tag) => (unresolved(tag) ? '' : tag));
    return /\br:id="/.test(rest) ? rest : '';
  });
  return /<ext\b/.test(kept) ? kept : '';
}

function renameLinks(name: string, xml: string, renamed: Map<string, string>) {
  const known = (part: string) => [...part.matchAll(LINK_ATTRIBUTE)].every((match) => renamed.has(match[2]));
  if (LINKED_CHILDREN.has(name) && !known(xml)) return '';
  let result = name === 'extLst' ? pruneExtensions(xml, renamed) : xml;
  if (name === 'hyperlinks') result = result.replace(/<hyperlink\b[^>]*?(?:\/>|>[\s\S]*?<\/hyperlink>)/g, (item) => (known(item) ? item : ''));
  if (name === 'tableParts') {
    result = result.replace(/<tablePart\b[^>]*?\/>/g, (item) => (known(item) ? item : ''));
    const count = result.match(/<tablePart\b/g)?.length ?? 0;
    if (!count) return '';
    result = result.replace(/\bcount="\d+"/, `count="${count}"`);
  }
  return result.replace(LINK_ATTRIBUTE, (_, attributeName: string, id: string) => (renamed.has(id) ? `r:${attributeName}="${renamed.get(id)}"` : ''));
}

const withoutStyleIds = (xml: string) => xml.replace(/\s(?:dxfId|headerRowDxfId|dataDxfId|totalsRowDxfId|headerRowBorderDxfId|tableBorderDxfId|totalsRowBorderDxfId)="\d+"/g, '');

type HeaderCell = { row: number; column: number; text: string };
type Restoration = { orphans: Set<string>; shifted: boolean; styled: boolean; renamedColumns: { table: string; columns: [string, string][] }[]; headers: Map<string, HeaderCell[]>; plan: TablePlan };
type RestoredSheet = { sheet: SheetData; sourcePath: string; outputPath: string; context: ShiftContext; dataTables?: SourceDataTable[] };

const lostTables = new WeakMap<JSZip, readonly string[]>();

export const lostTableNames = (output: JSZip): readonly string[] => lostTables.get(output) ?? [];

type TablePlan = { moved: Set<string>; lost: Set<string>; lostIds: Set<string>; lostNames: string[]; renamed: Restoration['renamedColumns'] };

async function planTables(source: JSZip, restored: RestoredSheet[], data: WorkbookData): Promise<TablePlan> {
  const plan: TablePlan = { moved: new Set(), lost: new Set(), lostIds: new Set(), lostNames: [], renamed: [] };
  const kept = new Set<string>();
  const sources = new Map<string, { xml: string; id: string; name: string }>();
  for (const file of source.file(/^xl\/tables\/[^/]+\.xml$/i)) {
    const xml = await file.async('string');
    const root = /<table\b[^>]*>/.exec(xml)?.[0] ?? '';
    sources.set(file.name, { xml, id: attribute(root, 'id'), name: attribute(root, 'displayName') || attribute(root, 'name') });
  }
  if (!sources.size) return plan;
  for (const { sheet, sourcePath, context } of restored) {
    for (const item of readRelationships(await text(source, relsPathOf(sourcePath)))) {
      const path = resolveTarget(sourcePath, item.target);
      const table = item.external ? undefined : sources.get(path);
      if (!table) continue;
      const entry = data.tables?.find((candidate) => candidate.source?.toLowerCase() === table.name.toLowerCase());
      if (data.tables && !entry) continue;
      const names: string[] = [];
      const rebuilt = rebuildTable(table.xml, context, (row, column) => {
        const header = cellText(sheet, row, column);
        names.push(header.text);
        return header;
      });
      const place = entry?.resized ? parseArea(entry.range.replaceAll('$', '')) : null;
      const before = rebuilt && parseArea(attribute(/<table\b[^>]*>/.exec(rebuilt.xml)![0], 'ref'));
      if (entry && place && (entry.sheetId !== sheet.id || !before || before.start.row !== place.start.row || before.start.column !== place.start.column)) {
        const target = data.sheets[entry.sheetId];
        const texts = Array.from({ length: place.end.column - place.start.column + 1 }, (_, at) => (target ? cellText(target, place.start.row, place.start.column + at).text : ''));
        if (!texts.some((name) => name.trim())) continue;
        const columns = [...table.xml.matchAll(/<tableColumn\b[^>]*>/g)].map(([tag]) => tableColumnName(tag));
        const changed = columns.length === texts.length ? columns.flatMap((name, at): [string, string][] => (texts[at].trim() && name && name !== texts[at] ? [[name, texts[at]]] : [])) : [];
        if (changed.length) plan.renamed.push({ table: table.name, columns: changed });
        plan.moved.add(path);
      } else if (!rebuilt || (names.length && !names.some((name) => name.trim()))) continue;
      kept.add(path);
    }
  }
  for (const [path, { id, name }] of sources) {
    if (kept.has(path)) continue;
    plan.lost.add(path);
    plan.lostIds.add(id);
    const reused = data.tables?.some((table) => table.name.toLowerCase() === name.toLowerCase() && table.source?.toLowerCase() !== name.toLowerCase());
    if (name && !reused) plan.lostNames.push(name);
  }
  return plan;
}

const lostTableCache = (xml: string, lost: ReadonlySet<string>) => [...xml.matchAll(/<(?:\w+:)?tableSlicerCache\b[^>]*>/g)].some(([tag]) => lost.has(attribute(tag, 'tableId')));

async function orphanSlicers(source: JSZip, tabs: Map<string, string | undefined>, lostTables: ReadonlySet<string>) {
  const caches = new Set<string>();
  const slicers = new Set<string>();
  for (const file of source.file(/^xl\/(?:slicerCaches|timelineCaches)\/[^/]+\.xml$/)) {
    const xml = await file.async('string');
    const pivots = xml.match(/<pivotTable\b[^>]*>/g) ?? [];
    if ((pivots.length && !pivots.some((tag) => tabs.get(readAttribute(tag, 'tabId') ?? ''))) || lostTableCache(xml, lostTables)) caches.add(/<(?:slicerCacheDefinition|timelineCacheDefinition)\b[^>]*\bname="([^"]*)"/.exec(xml)?.[1] ?? '');
  }
  if (!caches.size) return slicers;
  for (const file of source.file(/^xl\/(?:slicers|timelines)\/[^/]+\.xml$/)) {
    for (const [tag] of (await file.async('string')).matchAll(/<(?:slicer|timeline)\b[^>]*>/g)) if (caches.has(attribute(tag, 'cache'))) slicers.add(attribute(tag, 'name'));
  }
  return slicers;
}

function withoutSlicers(path: string, xml: string, orphans: Set<string>) {
  if (!orphans.size) return xml;
  const orphan = (tag: string) => orphans.has(attribute(tag, 'name'));
  if (/^xl\/(?:slicers|timelines)\//.test(path)) {
    const kept = xml.replace(new RegExp(`${elementPattern('slicer')}|${elementPattern('timeline')}`, 'g'), (item) => (orphan(item) ? '' : item));
    return /<(?:slicer|timeline)\b/.test(kept) ? kept : '';
  }
  if (!/^xl\/drawings\/[^/]+\.xml$/.test(path)) return xml;
  return xml.replace(/<xdr:(twoCellAnchor|oneCellAnchor|absoluteAnchor)\b[\s\S]*?<\/xdr:\1>/g, (anchor) => ([...anchor.matchAll(/<(?:sle|tsle):(?:slicer|timeslicer)\b[^>]*>/g)].some(([tag]) => orphan(tag)) ? '' : anchor));
}

function cellText(sheet: SheetData, row: number, column: number): { text: string; plain: boolean } {
  const cell = sheet.cellData[row]?.[column];
  const rich = cell?.p?.body?.dataStream?.replace(/\r\n$/, '').replace(/\r/g, '\n');
  const value = rich ?? (cell?.v === undefined || cell.v === null ? '' : cell.t === 3 ? (cell.v ? 'TRUE' : 'FALSE') : String(cell.v));
  return { text: value, plain: !cell?.f && !cell?.si && (rich !== undefined || (typeof cell?.v === 'string' && cell.t !== 2 && cell.t !== 3)) };
}

async function restoreSheet(copier: PartCopier, source: JSZip, output: JSZip, target: RestoredSheet, state: Restoration) {
  const { sourcePath, outputPath, context, sheet } = target;
  const sourceXml = await text(source, sourcePath);
  const outputXml = await text(output, outputPath);
  const sourceParsed = sourceXml ? splitRoot(sourceXml, 'worksheet') : null;
  const outputParsed = outputXml ? splitRoot(outputXml, 'worksheet') : null;
  if (!sourceParsed || !outputParsed) return;
  copier.transform = (path, xml) => {
    const styled = withoutSlicers(path, state.styled ? xml : withoutStyleIds(xml), state.orphans);
    if (!/^xl\/tables\/[^/]+\.xml$/i.test(path)) return state.shifted ? shiftPart(path, styled, context) : styled;
    if (state.plan.lost.has(path)) return '';
    if (state.plan.moved.has(path)) return styled;
    const table = rebuildTable(styled, context, (row, column) => cellText(sheet, row, column));
    if (!table) return '';
    if (table.renamed.length) state.renamedColumns.push({ table: table.name, columns: table.renamed });
    if (table.headers.length) state.headers.set(outputPath, [...(state.headers.get(outputPath) ?? []), ...table.headers]);
    return table.xml;
  };
  const existing = readRelationships(await text(output, relsPathOf(outputPath)));
  const incoming = await copier.retarget(sourcePath, readRelationships(await text(source, relsPathOf(sourcePath))).filter((item) => !item.external || !item.type.endsWith('/hyperlink') || sourceXml!.includes(`"${item.id}"`)));
  const renamed = new Map(incoming.map((item, index) => [item.id, `rIdKept${index + 1}`]));
  const adapt = (child: Child) => {
    const xml = state.styled ? child.xml : withoutStyleIds(child.xml);
    const moved = state.shifted ? shiftSheetChild(child.name, xml, context) : xml;
    return moved && renameLinks(child.name, moved, renamed);
  };
  output.file(outputPath, restoreDataTables(joinRoot(graftChildren(outputParsed, sourceParsed, context.own, adapt)), sheet, target.dataTables, context));
  const relationships = [...existing, ...incoming.map((item) => ({ ...item, id: renamed.get(item.id)! }))];
  if (relationships.length) output.file(relsPathOf(outputPath), relationshipsXml(relationships));
}

export function writeHeaderCell(xml: string, { row, column, text: value }: HeaderCell) {
  const address = cellName(row, column);
  const cell = (style: string) => `<c r="${address}"${style} t="str"><v>${escapeXml(value)}</v></c>`;
  const present = new RegExp(`<c\\b[^>]*\\br="${address}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`).exec(xml)?.[0];
  if (present) return xml.replace(present, () => cell(readAttribute(present, 's') === undefined ? '' : ` s="${readAttribute(present, 's')}"`));
  const line = new RegExp(`<row\\b[^>]*\\br="${row + 1}"[^>]*?(?:/>|>[\\s\\S]*?</row>)`).exec(xml)?.[0];
  if (line) {
    const open = line.endsWith('/>') ? `${line.slice(0, -2)}></row>` : line;
    const next = [...open.matchAll(/<c\b[^>]*\br="([A-Z]+)\d+"/g)].find((match) => columnNumber(match[1]) > column);
    const at = next?.index ?? open.lastIndexOf('</row>');
    return xml.replace(line, () => open.slice(0, at) + cell('') + open.slice(at));
  }
  const full = xml.replace(/<sheetData\s*\/>/, '<sheetData></sheetData>');
  const after = [...full.matchAll(/<row\b[^>]*\br="(\d+)"/g)].find((match) => Number(match[1]) > row + 1);
  const at = after?.index ?? full.lastIndexOf('</sheetData>');
  return `${full.slice(0, at)}<row r="${row + 1}">${cell('')}</row>${full.slice(at)}`;
}

const structuredName = (name: string) => name.replace(/['#[\]@]/g, "'$&");

function renameColumns(formula: string, renamed: Restoration['renamedColumns']) {
  let result = formula;
  for (const { table, columns } of renamed) {
    const names = new Map(columns.map(([from, to]) => [`[${structuredName(from)}]`.toLowerCase(), `[${structuredName(to)}]`]));
    const reference = new RegExp(`(?<![\\p{L}\\p{N}_.])${table.replace(/[.\\?]/g, '\\$&')}\\[(?:[^\\[\\]']|'.|\\[(?:[^\\[\\]']|'.)*\\])*\\]`, 'giu');
    result = result.replace(reference, (whole) => whole.replace(/\[(?:[^[\]']|'.)*\]/g, (part) => names.get(part.toLowerCase()) ?? part));
  }
  return result;
}

const renameIn = (xml: string, elements: string, renamed: Restoration['renamedColumns']) =>
  xml.replace(new RegExp(`(<(${elements})\\b[^>]*>)([^<]*)(</\\2>)`, 'g'), (_, open: string, _name: string, body: string, close: string) => open + escapeXml(renameColumns(decodeXmlEntities(body), renamed)) + close);

export async function detachTables(output: JSZip, names: readonly string[]) {
  if (!names.length) return;
  const wanted = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const reference = new RegExp(`(?<![\\p{L}\\p{N}_.!'\\[])(?:${wanted})(?:\\[(?:[^\\[\\]']|'.|\\[(?:[^\\[\\]']|'.)*\\])*\\])?(?![\\p{L}\\p{N}_.(!'\\[])`, 'giu');
  const detach = (body: string) => decodeXmlEntities(body).split(/("(?:[^"]|"")*"|'(?:[^']|'')*'!)/).map((part, index) => (index % 2 ? part : part.replace(reference, '#REF!'))).join('');
  const workbook = await text(output, WORKBOOK_PART);
  if (workbook) {
    const kept = workbook.replace(/<definedName\b[^>]*>([^<]*)<\/definedName>/g, (item, body: string) => (detach(body) === decodeXmlEntities(body) ? item : '')).replace(/<definedNames>\s*<\/definedNames>/, '');
    if (kept !== workbook) output.file(WORKBOOK_PART, kept);
  }
  for (const path of Object.keys(output.files).filter((name) => /^xl\/(?:tables|worksheets)\/[^/]+\.xml$/i.test(name))) {
    const xml = await text(output, path) ?? '';
    const next = xml.replace(/(<((?:\w+:)?(?:f|calculatedColumnFormula|totalsRowFormula|formula|formula1|formula2))\b[^>]*(?<!\/)>)([^<]*)(<\/\2>)/g, (item, open: string, _name: string, body: string, close: string) => {
      const formula = detach(body);
      return formula === decodeXmlEntities(body) ? item : open + escapeXml(formula) + close;
    });
    if (next !== xml) output.file(path, next);
  }
}

async function finishTables(output: JSZip, paths: string[], state: Restoration) {
  if (state.renamedColumns.length) {
    for (const path of [...Object.keys(output.files).filter((name) => /^xl\/tables\/[^/]+\.xml$/.test(name)), WORKBOOK_PART]) {
      output.file(path, renameIn(await text(output, path) ?? '', 'calculatedColumnFormula|totalsRowFormula|definedName', state.renamedColumns));
    }
  }
  for (const path of paths) {
    const headers = state.headers.get(path);
    if (!headers && !state.renamedColumns.length) continue;
    let xml = await text(output, path);
    if (!xml) continue;
    if (state.renamedColumns.length) xml = renameIn(xml, 'f', state.renamedColumns);
    for (const header of headers ?? []) xml = writeHeaderCell(xml, header);
    output.file(path, xml);
  }
}

function mergeDefinedNames(outputWorkbook: string, sourceWorkbook: string, sheetIndex: Map<number, number>, shift: (formula: string) => string) {
  const existing = new Set([...outputWorkbook.matchAll(/<definedName\b[^>]*>/g)].map(([tag]) => `${attribute(tag, 'name')}|${attribute(tag, 'localSheetId')}`));
  const added: string[] = [];
  for (const [, tag, body] of sourceWorkbook.matchAll(/(<definedName\b[^>]*>)([^<]*)<\/definedName>/g)) {
    const local = attribute(tag, 'localSheetId');
    const mapped = local === '' ? '' : sheetIndex.get(Number(local));
    if (mapped === undefined) continue;
    if (existing.has(`${attribute(tag, 'name')}|${mapped}`)) continue;
    const formula = shift(body);
    if (attribute(tag, 'name').startsWith('_xlnm.') && formula !== body && formula.includes('#REF!')) continue;
    added.push(`${local === '' ? tag : tag.replace(/\blocalSheetId="\d+"/, `localSheetId="${mapped}"`)}${formula}</definedName>`);
  }
  if (!added.length) return outputWorkbook;
  if (/<definedNames>/.test(outputWorkbook)) return outputWorkbook.replace('</definedNames>', () => `${added.join('')}</definedNames>`);
  const anchor = /<\/externalReferences>/.exec(outputWorkbook)?.[0] ?? '</sheets>';
  return outputWorkbook.replace(anchor, () => `${anchor}<definedNames>${added.join('')}</definedNames>`);
}

function restoreActiveTab(workbook: string, sourceWorkbook: string, visibleTab: (index: number) => number | undefined) {
  const current = /<workbookView\b[^>]*>/.exec(sourceWorkbook)?.[0];
  const active = current && visibleTab(Number(attribute(current, 'activeTab') || 0));
  return typeof active === 'number' ? workbook.replace(/<workbookView\b[^>]*>/, (tag) => writeAttribute(tag, 'activeTab', String(active))) : workbook;
}

async function restoreWorkbookParts(copier: PartCopier, source: JSZip, output: JSZip, sourceWorkbook: string) {
  const sourceParsed = splitRoot(sourceWorkbook, 'workbook');
  const outputParsed = splitRoot(await text(output, WORKBOOK_PART) ?? '', 'workbook');
  const relationships = readRelationships(await text(source, WORKBOOK_RELS));
  if (!sourceParsed || !outputParsed || !relationships.length) return;
  const existing = readRelationships(await text(output, WORKBOOK_RELS));
  const children = sourceParsed.children.filter((child) => KEPT_WORKBOOK_CHILDREN.has(child.name) && !outputParsed.children.some((item) => item.name === child.name));
  const wanted = new Set(children.flatMap((child) => [...child.xml.matchAll(LINK_ATTRIBUTE)].map((match) => match[2])));
  const incoming = await copier.retarget(WORKBOOK_PART, relationships.filter((item) => wanted.has(item.id) || KEPT_WORKBOOK_LINKS.test(item.type)));
  const renamed = new Map(incoming.map((item, index) => [item.id, `rIdKept${index + 1}`]));
  for (const child of children) {
    if (child.name === 'extLst') child.xml = pruneExtensions(child.xml, renamed);
    if (!child.xml || ![...child.xml.matchAll(LINK_ATTRIBUTE)].every((match) => renamed.has(match[2]))) continue;
    insertChild(outputParsed.children, { name: child.name, xml: child.xml.replace(LINK_ATTRIBUTE, (_, name: string, id: string) => `r:${name}="${renamed.get(id)}"`) }, WORKBOOK_ORDER);
  }
  output.file(WORKBOOK_PART, joinRoot({ ...outputParsed, head: mergeNamespaces(outputParsed.head, sourceParsed.head) }));
  if (incoming.length) output.file(WORKBOOK_RELS, relationshipsXml([...existing, ...incoming.map((item) => ({ ...item, id: renamed.get(item.id)! }))]));
}

async function restoreStyles(source: JSZip, output: JSZip) {
  const kept = await text(source, STYLES_PART);
  const current = await text(output, STYLES_PART);
  if (kept && current) {
    const formats = styleSection(kept, 'dxfs');
    const tables = styleSection(kept, 'tableStyles');
    let styles = formats ? insertStyles(current, formats) : current;
    if (tables) styles = replaceStyleSection(styles, 'tableStyles', tables, 'colors|extLst');
    const root = /<styleSheet\b[^>]*>/;
    output.file(STYLES_PART, styles.replace(root, (head) => mergeNamespaces(head, root.exec(kept)![0])));
  }
  const theme = Object.keys(source.files).find((path) => THEME_PART.test(path));
  const written = Object.keys(output.files).find((path) => THEME_PART.test(path));
  if (theme && written) output.file(written, await source.file(theme)!.async('uint8array'));
}

export function mergeContentTypes(xml: string, copier: PartCopier) {
  let result = xml;
  for (const [extension, type] of copier.extensions) {
    if (!new RegExp(`<Default\\b[^>]*Extension="${extension}"`, 'i').test(result)) result = result.replace('</Types>', `<Default Extension="${extension}" ContentType="${type}"/></Types>`);
  }
  for (const [part, type] of copier.contentTypes) {
    if (!result.includes(`PartName="/${part}"`)) result = result.replace('</Types>', `<Override PartName="/${part}" ContentType="${type}"/></Types>`);
  }
  return result;
}

export type MovedFormulas = Map<string, string>;

async function movedValidationFormulas(source: JSZip, paths: string[], targets: RestoredSheet[], tagged: SourcePackage['tagged']): Promise<MovedFormulas> {
  const moved: MovedFormulas = new Map();
  for (const { sheet, sourcePath, context } of targets) {
    const grid = tagged?.[sheet.id];
    const xml = grid && await text(source, sourcePath);
    if (!xml) continue;
    for (const rule of readDataValidations(xml, grid[0], grid[1], `xl-dv-${paths.indexOf(sourcePath) + 1}`)) {
      const [first] = rule.ranges;
      const shift = relativeFormulaShift(`${cellName(first.startRow, first.startColumn)}:${cellName(first.endRow, first.endColumn)}`, context);
      for (const formula of [rule.formula1, rule.formula2]) {
        if (!formula?.startsWith('=')) continue;
        const result = `=${shift(formula.slice(1))}`;
        if (result !== formula) moved.set(`${rule.uid}|${formula}`, result);
      }
    }
  }
  return moved;
}

export async function restoreSourcePackage(output: JSZip, data: WorkbookData, sheetNames?: string[]): Promise<MovedFormulas> {
  const kept = data.sourcePackage;
  if (!kept?.archive) return new Map();
  const source = await JSZip.loadAsync(kept.archive, { base64: true });
  const sourceTypes = (await text(source, '[Content_Types].xml')) ?? '';
  const sourceWorkbook = (await text(source, WORKBOOK_PART)) ?? '';
  const sourceNames = [...sourceWorkbook.matchAll(/<sheet\b[^>]*>/g)].map(([tag]) => readAttribute(tag, 'name') ?? '');
  const outputPaths = await worksheetPaths(output);
  const sheetIds = data.sheetOrder.filter((id) => data.sheets[id]);
  const sourcePaths = kept.order ?? Object.values(kept.sheets);
  const targets = new Map<string, ShiftTarget | null>(sourceNames.map((name) => [name.toLowerCase(), null]));
  const find = (name: string) => targets.get(name.toLowerCase());
  const sheetIndex = new Map<number, number>();
  const restored: RestoredSheet[] = [];
  let shifted = false;
  for (const [index, id] of sheetIds.entries()) {
    const sourcePath = kept.sheets[id];
    if (!sourcePath || !outputPaths[index]) continue;
    const sheet = data.sheets[id];
    const own = { ...sheetAxes(sheet, kept.tagged?.[id]), name: sheetNames?.[index] ?? sheet.name };
    const original = sourcePaths.indexOf(sourcePath);
    if (original >= 0 && original < sourceNames.length) {
      sheetIndex.set(original, index);
      targets.set(sourceNames[original].toLowerCase(), own);
      if (own.name !== sourceNames[original]) shifted = true;
    }
    if (!unmoved(own)) shifted = true;
    restored.push({ sheet, sourcePath, outputPath: outputPaths[index], context: { own, find }, dataTables: kept.dataTables?.[id] });
  }
  if ([...targets.values()].includes(null)) shifted = true;
  const copier = new PartCopier(source, output, sourceTypes);
  const sheetNumbers = (workbook: string) => [...workbook.matchAll(/<sheet\b[^>]*>/g)].map(([tag]) => readAttribute(tag, 'sheetId') ?? '');
  const written = sheetNumbers(await text(output, WORKBOOK_PART) ?? '');
  const tabs = new Map(sheetNumbers(sourceWorkbook).map((number, index) => [number, written[sheetIndex.get(index) ?? -1]]));
  const plan = await planTables(source, restored, data);
  const state: Restoration = { orphans: await orphanSlicers(source, tabs, plan.lostIds), shifted, styled: !!source.file(STYLES_PART), renamedColumns: [...plan.renamed], headers: new Map(), plan };
  await restoreStyles(source, output);
  for (const target of restored) await restoreSheet(copier, source, output, target, state);
  const context = shifted ? restored[0]?.context : undefined;
  copier.transform = (path, xml) => {
    if (/^xl\/slicerCaches\//.test(path) && lostTableCache(xml, plan.lostIds)) return '';
    const moved = context ? shiftPart(path, xml, context) : xml;
    if (!/^xl\/(?:slicerCaches|timelineCaches)\//.test(path) || !/<pivotTable\b/.test(moved)) return moved;
    const linked = moved.replace(/<pivotTable\b[^>]*?\/>/g, (tag) => {
      const tab = tabs.get(readAttribute(tag, 'tabId') ?? '');
      return tab ? writeAttribute(tag, 'tabId', tab) : '';
    });
    return /<pivotTable\b/.test(linked) ? linked : '';
  };
  await restoreWorkbookParts(copier, source, output, sourceWorkbook);
  const workbook = await text(output, WORKBOOK_PART);
  const shift = (body: string) => (context ? escapeXml(shiftFormula(decodeXmlEntities(body), context)) : body);
  const visibleTab = (index: number) => {
    const mapped = sheetIndex.get(index);
    return mapped !== undefined && !data.sheets[sheetIds[mapped]].hidden ? mapped : undefined;
  };
  if (workbook) output.file(WORKBOOK_PART, mergeDefinedNames(restoreActiveTab(workbook, sourceWorkbook, visibleTab), sourceWorkbook, sheetIndex, shift));
  await finishTables(output, outputPaths, state);
  await detachTables(output, plan.lostNames);
  lostTables.set(output, plan.lostNames);
  const types = await text(output, '[Content_Types].xml');
  if (types) output.file('[Content_Types].xml', mergeContentTypes(types, copier));
  return shifted ? movedValidationFormulas(source, sourcePaths, restored, kept.tagged) : new Map();
}
