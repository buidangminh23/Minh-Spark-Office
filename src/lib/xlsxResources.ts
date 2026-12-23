import JSZip from 'jszip';
import { worksheetPaths } from './xlsmPackage';
import type { CellValue, SheetData, WorkbookData } from './sheetTypes';
import { cellName, quoteSheetName, sheetAxes } from './sheetShift';
import { TAIL_COLUMNS_KEY, ZERO_HEIGHT_KEY, definedNamesOf, resourceData, type DefinedName, type GridRange, type TailColumns, type ValidationRule } from './xlsxExtras';
import { MAX_SHEET_COLUMN, MAX_SHEET_ROW, formatArea, formulaToExcel, parseArea, tokenizeFormula } from './xlsxFormula';
import { attribute, insertSheetChild, insertStyles, joinRoot, readRelationships, relationshipsXml, relsPathOf, resolveTarget, splitRoot, type MovedFormulas, type Relationship, type SplitXml } from './xlsxPreserve';
import type { ConditionalFormat } from './xlsxConditionalFormat';
import { readConditionalFormats, readDifferentials, uniquePriorities, type FormatStyles, type SourceFormat } from './xlsxConditionalImport';
import { withoutThemeColors } from './xlsxColors';
import { mergeConditionalFormats } from './xlsxConditionalMerge';
import { filterArea, filterElement, filterXml, tableName, type AppFilter, type ShownFilter } from './xlsxFilters';
import { NOTE_HEIGHT, NOTE_SHAPE, NOTE_WIDTH, readSheetNotes, type AppNote } from './xlsxNotes';
import { FILTER_RESOURCE, FORMAT_RESOURCE, NOTE_RESOURCE, formatPrefix, notePrefix, readFormatStyles } from './xlsxShownRules';
import { escapeXml, readAttribute, writeAttribute } from './xlsxRewrite';

const DOCUMENT_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SHEET_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const DRAWING_MAIN = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const DRAWING_SHEET = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const EMU_PER_PIXEL = 9525;
const LITERAL_LIMIT = 255;
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

type Rename = (formula: string) => string;
type Corner = { row: number; rowOffset?: number; column: number; columnOffset?: number };
type AppDrawing = { source?: string; sheetTransform?: { from: Corner; to: Corner }; description?: string; name?: string };
type SheetPart = { path: string; sheet: SheetData; xml: SplitXml; relationships: Relationship[] };
type Types = { defaults: Map<string, string>; overrides: Map<string, string>; removed: Set<string> };

const stripUnit = (formula: string) => formula
  .replace(/'\[[^\]]*\]((?:[^']|'')*)'!/g, (_, name: string) => `${quoteSheetName(name.replaceAll("''", "'"))}!`)
  .replace(/\[[^\]]*\](?=[\p{L}_][\p{L}\p{N}_.]*!)/gu, '');

const formulaBody = (formula: string, rename: Rename) => formulaToExcel(rename(stripUnit(formula).replace(/^=/, '')));
const quoteText = (text: string) => `"${text.replaceAll('"', '""')}"`;

function formatFixed(range: string) {
  const area = parseArea(range);
  if (!area) return range;
  for (const cell of [area.start, area.end]) { cell.rowFixed = true; cell.columnFixed = true; }
  return formatArea(area);
}

function rangeList(ranges: readonly GridRange[], sheet: SheetData) {
  return ranges.filter((range) => Number.isInteger(range?.startRow) || Number.isInteger(range?.startColumn)).map((range) => {
    const startRow = Number.isInteger(range.startRow) ? range.startRow : 0;
    const startColumn = Number.isInteger(range.startColumn) ? range.startColumn : 0;
    const endRow = Number.isInteger(range.endRow) && range.endRow < sheet.rowCount - 1 ? range.endRow : MAX_SHEET_ROW;
    const endColumn = Number.isInteger(range.endColumn) && range.endColumn < sheet.columnCount - 1 ? range.endColumn : MAX_SHEET_COLUMN;
    const first = cellName(startRow, startColumn);
    const last = cellName(endRow, endColumn);
    return first === last ? first : `${first}:${last}`;
  });
}

function dateSerial(text: string, time: boolean) {
  const clock = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text.trim());
  if (time && clock) return (Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3] ?? 0)) / 86_400;
  const date = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(text.trim());
  if (!date) return null;
  const at = Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]), Number(date[4] ?? 0), Number(date[5] ?? 0), Number(date[6] ?? 0));
  return (at - Date.UTC(1899, 11, 30)) / 86_400_000;
}

function listItems(raw: string): string[] {
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      return raw.split(',');
    }
  }
  return raw.split(',');
}

function listFormula(raw: string, anchor: string, rename: Rename): { type: 'list' | 'custom'; formula: string } {
  if (raw.startsWith('=')) return { type: 'list', formula: formulaBody(raw, rename) };
  const items = listItems(raw);
  const joined = items.join(',');
  if (joined.length <= LITERAL_LIMIT && items.every((item) => !item.includes(','))) return { type: 'list', formula: quoteText(joined) };
  return { type: 'custom', formula: `OR(${items.map((item) => `${anchor}=${quoteText(item.slice(0, LITERAL_LIMIT))}`).join(',')})` };
}

function criterion(value: string, type: string, rename: Rename): string | null {
  const text = value.trim();
  if (text.startsWith('=')) return formulaBody(text, rename);
  if (type === 'custom') return text ? formulaBody(text, rename) : null;
  if (text && Number.isFinite(Number(text))) return text;
  const serial = type === 'date' || type === 'time' ? dateSerial(text, type === 'time') : null;
  return serial === null ? null : String(serial);
}

function validationXml(rule: ValidationRule, sheet: SheetData, rename: Rename): string {
  const sqref = rangeList(rule.ranges, sheet);
  if (!sqref.length) return '';
  const first = String(rule.formula1 ?? '');
  const second = String(rule.formula2 ?? '');
  let type = rule.type === 'listMultiple' || rule.type === 'checkbox' ? 'list' : rule.type;
  let formulas: (string | null)[] = [];
  if (type === 'list') {
    const source = rule.type === 'checkbox' ? JSON.stringify([first || 'TRUE', second || 'FALSE']) : first;
    if (!source) return '';
    const list = listFormula(source, sqref[0].split(':')[0], rename);
    type = list.type;
    formulas = [list.formula];
  } else if (type === 'any' || type === 'none') type = 'none';
  else {
    const ranged = type !== 'custom' && (!rule.operator || rule.operator === 'between' || rule.operator === 'notBetween');
    formulas = [first, ...(ranged ? [second] : [])].map((value) => criterion(value, type, rename));
    if (formulas.includes(null)) return '';
  }
  const compared = !['list', 'custom', 'none'].includes(type);
  const flags: Record<string, string | false | undefined> = {
    type: type !== 'none' && type,
    errorStyle: rule.errorStyle === 2 ? 'warning' : rule.errorStyle === 0 && 'information',
    operator: compared && rule.operator !== 'between' && rule.operator,
    allowBlank: rule.allowBlank !== false && '1',
    showDropDown: type === 'list' && rule.showDropDown === false && '1',
    showInputMessage: (rule.showInputMessage || !!rule.prompt || !!rule.promptTitle) && '1',
    showErrorMessage: (rule.showErrorMessage || rule.errorStyle === 1) && '1',
    errorTitle: rule.errorTitle?.slice(0, 32),
    error: rule.error?.slice(0, LITERAL_LIMIT),
    promptTitle: rule.promptTitle?.slice(0, 32),
    prompt: rule.prompt?.slice(0, LITERAL_LIMIT),
    sqref: sqref.join(' '),
  };
  let element = '<dataValidation>';
  for (const [name, value] of Object.entries(flags).reverse()) if (value) element = writeAttribute(element, name, value);
  return `${element}${formulas.map((formula, index) => `<formula${index + 1}>${escapeXml(formula!)}</formula${index + 1}>`).join('')}</dataValidation>`;
}

const outsideGrid = (sqref: string, grid: readonly [number, number] | undefined) => !!grid && sqref.split(/\s+/).filter(Boolean).every((part) => {
  const area = parseArea(part);
  return !!area && (area.start.row >= grid[0] || area.start.column >= grid[1]);
});

function sourceGrid(data: WorkbookData, id: string): [number, number] | undefined {
  const tagged = data.sourcePackage?.tagged?.[id];
  if (!tagged) return undefined;
  const axes = sheetAxes(data.sheets[id], tagged);
  return [axes.rows.start(tagged[0]) ?? tagged[0], axes.columns.start(tagged[1]) ?? tagged[1]];
}

const MANAGED_VALIDATIONS = new Set(['list', 'whole', 'decimal', 'date', 'time', 'textLength', 'custom']);

const followMoves = (rule: ValidationRule, moved: MovedFormulas): ValidationRule => ({
  ...rule,
  formula1: moved.get(`${rule.uid}|${rule.formula1}`) ?? rule.formula1,
  formula2: moved.get(`${rule.uid}|${rule.formula2}`) ?? rule.formula2,
});

function writeValidations(part: SheetPart, rules: ValidationRule[], grid: readonly [number, number] | undefined, rename: Rename) {
  const existing = part.xml.children.find((child) => child.name === 'dataValidations');
  const kept = (existing?.xml.match(/<dataValidation\b[^>]*?(?:\/>|>[\s\S]*?<\/dataValidation>)/g) ?? [])
    .filter((rule) => !MANAGED_VALIDATIONS.has(readAttribute(rule, 'type') ?? '') || outsideGrid(readAttribute(rule, 'sqref') ?? '', grid));
  const extension = part.xml.children.find((child) => child.name === 'extLst');
  if (extension) {
    extension.xml = extension.xml.replace(/<ext\b[^>]*>(?:(?!<\/ext>)[\s\S])*?<x14:dataValidations\b[\s\S]*?<\/ext>/g, '');
    if (!/<ext\b/.test(extension.xml)) part.xml.children = part.xml.children.filter((child) => child !== extension);
  }
  const written = [...kept, ...rules.map((rule) => validationXml(rule, part.sheet, rename)).filter(Boolean)];
  part.xml.children = part.xml.children.filter((child) => child !== existing);
  if (written.length) insertSheetChild(part.xml, 'dataValidations', `<dataValidations count="${written.length}">${written.join('')}</dataValidations>`);
}

function hideRows(part: SheetPart, rows: readonly number[]) {
  const data = part.xml.children.find((child) => child.name === 'sheetData');
  if (!data) return;
  const hidden = new Set(rows.map((row) => row + 1));
  data.xml = data.xml.replace(/<row\b[^>]*>/g, (tag) => (hidden.has(Number(readAttribute(tag, 'r'))) ? writeAttribute(tag, 'hidden', '1') : tag));
}

async function writeFilter(zip: JSZip, part: SheetPart, filter: AppFilter | undefined, shown: ShownFilter | undefined, tagged: readonly [number, number] | undefined, addStyle: (xml: string) => number) {
  const axes = sheetAxes(part.sheet, tagged);
  const own = part.xml.children.find((child) => child.name === 'autoFilter');
  let tablePath = '';
  let table = '';
  if (shown?.table) {
    for (const item of part.relationships) {
      if (!item.type.endsWith('/table') || item.external) continue;
      const path = resolveTarget(part.path, item.target);
      const xml = await zip.file(path)?.async('string') ?? '';
      if (tableName(xml) === shown.table) { tablePath = path; table = xml; }
    }
  }
  const inTable = filterElement(table);
  if (filter?.cachedFilteredOut?.length) hideRows(part, filter.cachedFilteredOut);
  if (inTable) {
    const area = readAttribute(inTable, 'ref') ?? '';
    const sameTable = filter && area === filterArea(filter);
    const replacement = sameTable ? filterXml(filter, inTable, shown?.model, axes, addStyle, area) : '';
    if (replacement !== inTable) zip.file(tablePath, table.replace(inTable, () => replacement));
    if (sameTable || !filter) return undefined;
  }
  part.xml.children = part.xml.children.filter((child) => child !== own);
  if (!filter) return own ? '' : undefined;
  insertSheetChild(part.xml, 'autoFilter', filterXml(filter, own?.xml, shown?.model, axes, addStyle));
  return formatFixed(filterArea(filter));
}

function markFilterMode(xml: SplitXml) {
  if (!xml.children.some((child) => child.name === 'autoFilter' && /<filterColumn\b/.test(child.xml))) return;
  const properties = xml.children.find((child) => child.name === 'sheetPr');
  if (properties) properties.xml = writeAttribute(properties.xml, 'filterMode', '1');
  else insertSheetChild(xml, 'sheetPr', '<sheetPr filterMode="1"/>');
}

function markSheetDefaults(xml: SplitXml, sheet: SheetData) {
  if (sheet.custom?.[ZERO_HEIGHT_KEY]) {
    const format = xml.children.find((item) => item.name === 'sheetFormatPr');
    if (format) format.xml = writeAttribute(format.xml, 'zeroHeight', '1');
  }
  const tail = sheet.custom?.[TAIL_COLUMNS_KEY] as TailColumns | undefined;
  if (!tail) return;
  const existing = xml.children.find((item) => item.name === 'cols')?.xml.match(/<col\b[^>]*>/g) ?? [];
  const from = existing.reduce((max, tag) => Math.max(max, Number(readAttribute(tag, 'max')) || 0), sheet.columnCount) + 1;
  if (from > MAX_SHEET_COLUMN + 1) return;
  const width = tail.width ? ` width="${tail.width}" customWidth="1"` : ' width="0" customWidth="1"';
  xml.children = xml.children.filter((item) => item.name !== 'cols');
  insertSheetChild(xml, 'cols', `<cols>${existing.join('')}<col min="${from}" max="${MAX_SHEET_COLUMN + 1}"${width}${tail.hidden ? ' hidden="1"' : ''}/></cols>`);
}

function markOutline(xml: SplitXml) {
  const child = (name: string) => xml.children.find((item) => item.name === name);
  const format = child('sheetFormatPr');
  const collapse = (part: ReturnType<typeof child>, pattern: RegExp, start: string, end: string) => {
    let deepest = 0;
    let previous = { level: 0, hidden: false, index: -1 };
    if (!part?.xml.includes('outlineLevel=')) return deepest;
    part.xml = part.xml.replace(pattern, (tag) => {
      const level = Number(readAttribute(tag, 'outlineLevel') ?? 0);
      const adjacent = Number(readAttribute(tag, start)) === previous.index + 1;
      const collapsed = adjacent && previous.hidden && previous.level > level;
      deepest = Math.max(deepest, level);
      previous = { level, hidden: readAttribute(tag, 'hidden') === '1', index: Number(readAttribute(tag, end)) };
      return writeAttribute(tag, 'collapsed', collapsed ? '1' : undefined);
    });
    return deepest;
  };
  const rows = collapse(child('sheetData'), /<row\b[^>]*>/g, 'r', 'r');
  const columns = collapse(child('cols'), /<col\b[^>]*>/g, 'min', 'max');
  if (format && rows) format.xml = writeAttribute(format.xml, 'outlineLevelRow', String(rows));
  if (format && columns) format.xml = writeAttribute(format.xml, 'outlineLevelCol', String(columns));
}

function link(part: SheetPart, type: string, target: string, external = false) {
  let index = part.relationships.length + 1;
  while (part.relationships.some((item) => item.id === `rIdApp${index}`)) index += 1;
  const id = `rIdApp${index}`;
  part.relationships.push({ id, type: `${DOCUMENT_REL}/${type}`, target, external });
  return id;
}

function freePath(zip: JSZip, prefix: string, extension: string) {
  let index = 1;
  while (zip.file(`${prefix}${index}.${extension}`)) index += 1;
  return `${prefix}${index}.${extension}`;
}

function noteAnchor(note: AppNote, sheet: SheetData) {
  const walk = (from: number, offset: number, length: number, size: (index: number) => number) => {
    let index = from;
    let rest = offset + length;
    for (let step = size(index); rest > step && index - from < 500; step = size(index)) { rest -= step; index += 1; }
    return [index, Math.max(0, Math.round(rest))];
  };
  const top = Math.max(0, note.row - 1);
  const right = walk(note.col + 1, 15, note.width ?? NOTE_WIDTH, (index) => (sheet.columnData?.[index]?.hd ? 0 : sheet.columnData?.[index]?.w ?? sheet.defaultColumnWidth ?? 72));
  const bottom = walk(top, 2, note.height ?? NOTE_HEIGHT, (index) => (sheet.rowData?.[index]?.hd ? 0 : sheet.rowData?.[index]?.h ?? sheet.defaultRowHeight ?? 20));
  return [note.col + 1, 15, top, 2, ...right, ...bottom].join(', ');
}

const points = (pixels: number) => `${Math.round(pixels * 75) / 100}pt`;

function noteShape(note: AppNote, id: number, sheet: SheetData) {
  const { row, col } = note;
  return `<v:shape id="_x0000_s${id}" type="#_x0000_t202" style="position:absolute;margin-left:60pt;margin-top:2pt;width:${points(note.width ?? NOTE_WIDTH)};height:${points(note.height ?? NOTE_HEIGHT)};z-index:${id % 1024};visibility:${note.show ? 'visible' : 'hidden'}" fillcolor="#ffffe1" o:insetmode="auto"><v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/><v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox><x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>${noteAnchor(note, sheet)}</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>${row}</x:Row><x:Column>${col}</x:Column>${note.show ? '<x:Visible/>' : ''}</x:ClientData></v:shape>`;
}

function adjustedShape(shape: string, note: AppNote, sheet: SheetData, resized: boolean) {
  const styled = shape.replace(/(\bstyle=)(?:"([^"]*)"|'([^']*)')/, (_, lead: string, double?: string, single?: string) => {
    const kept = (double ?? single ?? '').split(';').map((item) => item.trim()).filter((item) => item && !/^visibility:/.test(item) && !(resized && /^(?:width|height):/.test(item)));
    const quote = double === undefined ? "'" : '"';
    return `${lead}${quote}${[...kept, ...(resized ? [`width:${points(note.width ?? NOTE_WIDTH)}`, `height:${points(note.height ?? NOTE_HEIGHT)}`] : []), `visibility:${note.show ? 'visible' : 'hidden'}`].join(';')}${quote}`;
  });
  const placed = resized ? styled.replace(/<x:Anchor>[^<]*<\/x:Anchor>/, () => `<x:Anchor>${noteAnchor(note, sheet)}</x:Anchor>`) : styled;
  const hidden = placed.replace(/<x:Visible\s*\/>|<x:Visible>[^<]*<\/x:Visible>/g, '');
  return note.show ? hidden.replace('</x:ClientData>', '<x:Visible/></x:ClientData>') : hidden;
}

const VML_HEAD = '<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>';

const shapeCell = (shape: string) => {
  const row = /<x:Row>\s*(\d+)/.exec(shape)?.[1];
  const column = /<x:Column>\s*(\d+)/.exec(shape)?.[1];
  return row === undefined || column === undefined ? '' : cellName(Number(row), Number(column));
};

async function writeNotes(zip: JSZip, part: SheetPart, notes: AppNote[], types: Types, sheetNumber: number, displayed: boolean) {
  const known = displayed ? await readSheetNotes(zip, part.path, part.sheet, notePrefix(sheetNumber), part.relationships) : new Map<string, AppNote>();
  const wanted = new Map(notes.map((note) => [cellName(note.row, note.col), note]));
  const sized = (note: AppNote | undefined) => `${Math.round(note?.width ?? NOTE_WIDTH)}x${Math.round(note?.height ?? NOTE_HEIGHT)}`;
  const changed = [...wanted].filter(([ref, note]) => known.get(ref)?.note !== note.note).map(([, note]) => note);
  const removed = new Set([...known.keys()].filter((ref) => !wanted.has(ref)));
  const reshaped = new Set([...wanted].filter(([ref, note]) => !known.has(ref) || !known.get(ref)!.show !== !note.show || sized(known.get(ref)) !== sized(note)).map(([ref]) => ref));
  if (!changed.length && !removed.size && !reshaped.size) return;
  const rewritten = new Set([...changed.map((note) => cellName(note.row, note.col)), ...removed]);
  const commentsLink = part.relationships.find((item) => item.type.endsWith('/comments') && !item.external);
  const commentsPath = commentsLink ? resolveTarget(part.path, commentsLink.target) : freePath(zip, 'xl/comments', 'xml');
  const existing = await zip.file(commentsPath)?.async('string');
  const legacy = part.xml.children.find((child) => child.name === 'legacyDrawing');
  const legacyLink = legacy && part.relationships.find((item) => item.id === attribute(legacy.xml, 'r:id'));
  const vmlPath = legacyLink ? resolveTarget(part.path, legacyLink.target) : freePath(zip, 'xl/drawings/vmlDrawing', 'vml');
  let vml = await zip.file(vmlPath)?.async('string') ?? `${VML_HEAD}</xml>`;
  let comments = (existing ?? `${XML_HEAD}<comments xmlns="${SHEET_MAIN}"><authors></authors><commentList></commentList></comments>`)
    .replace(/<comment\b[^>]*?(?:\/>|>[\s\S]*?<\/comment>)/g, (item) => (rewritten.has(readAttribute(item, 'ref') ?? '') ? '' : item))
    .replace(/<authors\s*\/>/, '<authors></authors>')
    .replace(/<commentList\s*\/>/, '<commentList></commentList>');
  const authors = /<authors>([\s\S]*?)<\/authors>/.exec(comments);
  if (!authors) comments = comments.replace('<commentList', '<authors></authors><commentList');
  const authorId = (authors?.[1].match(/<author\b/g) ?? []).length;
  const listed = changed.map((note) => `<comment ref="${cellName(note.row, note.col)}" authorId="${authorId}"><text><t xml:space="preserve">${escapeXml(note.note)}</t></text></comment>`).join('');
  if (listed) comments = comments.replace('</authors>', '<author>Office 23</author></authors>').replace('</commentList>', () => `${listed}</commentList>`);
  const drawn = new Set<string>();
  vml = vml.replace(NOTE_SHAPE, (shape) => {
    const ref = shapeCell(shape);
    if (removed.has(ref)) return '';
    drawn.add(ref);
    const note = wanted.get(ref);
    return displayed && note && reshaped.has(ref) ? adjustedShape(shape, note, part.sheet, sized(known.get(ref)) !== sized(note)) : shape;
  });
  let shapeId = Math.max((sheetNumber + 40) * 1024, ...[...vml.matchAll(/id="_x0000_s(\d+)"/g)].map((match) => Number(match[1])));
  const shapes = notes.filter((note) => !drawn.has(cellName(note.row, note.col))).map((note) => noteShape(note, shapeId += 1, part.sheet)).join('');
  vml = vml.replace(/<\/xml>\s*$/, () => `${shapes}</xml>`);
  zip.file(commentsPath, comments);
  zip.file(vmlPath, vml);
  const threads = part.relationships.find((item) => item.type.endsWith('/threadedComment') && !item.external);
  const threadPath = threads && resolveTarget(part.path, threads.target);
  const thread = threadPath && await zip.file(threadPath)?.async('string');
  if (thread) {
    const kept = thread.replace(/<threadedComment\b[^>]*?(?:\/>|>[\s\S]*?<\/threadedComment>)/g, (item) => (rewritten.has(readAttribute(item, 'ref') ?? '') ? '' : item));
    if (/<threadedComment\b/.test(kept)) zip.file(threadPath, kept);
    else {
      zip.remove(threadPath);
      types.removed.add(threadPath);
      part.relationships.splice(part.relationships.indexOf(threads), 1);
    }
  }
  types.overrides.set(commentsPath, 'application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml');
  types.defaults.set('vml', 'application/vnd.openxmlformats-officedocument.vmlDrawing');
  if (!commentsLink) link(part, 'comments', `/${commentsPath}`);
  if (!legacyLink) {
    part.xml.children = part.xml.children.filter((child) => child !== legacy);
    insertSheetChild(part.xml, 'legacyDrawing', `<legacyDrawing r:id="${link(part, 'vmlDrawing', `/${vmlPath}`)}"/>`);
  }
}

type LinkedCell = CellValue & { p?: { body?: { customRanges?: { rangeType?: number; properties?: { url?: string } }[] } } };

function cellLinks(sheet: SheetData): { ref: string; url: string }[] {
  const found: { ref: string; url: string }[] = [];
  for (const [row, columns] of Object.entries(sheet.cellData ?? {})) {
    for (const [column, cell] of Object.entries(columns ?? {})) {
      const ranges = (cell as LinkedCell | null)?.p?.body?.customRanges;
      const url = ranges?.find((range) => range.rangeType === 0 && range.properties?.url)?.properties?.url;
      if (url) found.push({ ref: cellName(Number(row), Number(column)), url });
    }
  }
  return found;
}

function writeLinks(part: SheetPart, links: { ref: string; url: string }[], locate: (url: string) => string | null) {
  const existing = part.xml.children.find((child) => child.name === 'hyperlinks');
  const refs = new Set(links.map((item) => item.ref));
  const kept = (existing?.xml.match(/<hyperlink\b[^>]*?(?:\/>|>[\s\S]*?<\/hyperlink>)/g) ?? []).filter((item) => !refs.has(readAttribute(item, 'ref') ?? ''));
  const added = links.map(({ ref, url }) => {
    if (url.startsWith('#')) {
      const location = locate(url);
      return location ? `<hyperlink ref="${ref}" location="${escapeXml(location)}"/>` : '';
    }
    return /^(?:https?|mailto|ftp|tel|file):/i.test(url) ? `<hyperlink ref="${ref}" r:id="${link(part, 'hyperlink', escapeXml(url), true)}"/>` : '';
  });
  const items = [...kept, ...added].join('');
  part.xml.children = part.xml.children.filter((child) => child !== existing);
  if (items) insertSheetChild(part.xml, 'hyperlinks', `<hyperlinks>${items}</hyperlinks>`);
}

const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp' };

async function writeImages(zip: JSZip, part: SheetPart, drawings: AppDrawing[], types: Types) {
  const pictures: { extension: string; data: string; drawing: AppDrawing }[] = [];
  for (const drawing of drawings) {
    const match = /^data:image\/(png|jpeg|jpg|gif|bmp);base64,([\s\S]+)$/i.exec(drawing.source ?? '');
    if (match && drawing.sheetTransform?.from && drawing.sheetTransform.to) pictures.push({ extension: match[1].toLowerCase(), data: match[2], drawing });
  }
  if (!pictures.length) return;
  const child = part.xml.children.find((item) => item.name === 'drawing');
  const linked = child && part.relationships.find((item) => item.id === attribute(child.xml, 'r:id'));
  const drawingPath = linked ? resolveTarget(part.path, linked.target) : freePath(zip, 'xl/drawings/drawing', 'xml');
  const existing = await zip.file(drawingPath)?.async('string');
  const base = (existing ?? `${XML_HEAD}<xdr:wsDr xmlns:xdr="${DRAWING_SHEET}" xmlns:a="${DRAWING_MAIN}"></xdr:wsDr>`).replace(/(<xdr:wsDr\b[^>]*)\/>\s*$/, '$1></xdr:wsDr>');
  if (!base.includes('</xdr:wsDr>')) return;
  const relationships = readRelationships(await zip.file(relsPathOf(drawingPath))?.async('string'));
  let shapeId = Math.max(1, ...[...base.matchAll(/<xdr:cNvPr\b[^>]*\bid="(\d+)"/g)].map((match) => Number(match[1])));
  const corner = (name: string, at: Corner) => `<xdr:${name}><xdr:col>${Math.max(0, at.column)}</xdr:col><xdr:colOff>${Math.max(0, Math.round((at.columnOffset ?? 0) * EMU_PER_PIXEL))}</xdr:colOff><xdr:row>${Math.max(0, at.row)}</xdr:row><xdr:rowOff>${Math.max(0, Math.round((at.rowOffset ?? 0) * EMU_PER_PIXEL))}</xdr:rowOff></xdr:${name}>`;
  let body = '';
  for (const { extension, data, drawing } of pictures) {
    const media = freePath(zip, 'xl/media/image', extension);
    zip.file(media, data, { base64: true });
    types.defaults.set(extension, IMAGE_TYPES[extension]);
    const id = `rIdApp${relationships.length + 1}`;
    relationships.push({ id, type: `${DOCUMENT_REL}/image`, target: `/${media}`, external: false });
    shapeId += 1;
    body += `<xdr:twoCellAnchor editAs="oneCell">${corner('from', drawing.sheetTransform!.from)}${corner('to', drawing.sheetTransform!.to)}<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${shapeId}" name="${escapeXml(drawing.name || `Picture ${shapeId}`)}"${drawing.description ? ` descr="${escapeXml(drawing.description)}"` : ''}/><xdr:cNvPicPr><a:picLocks xmlns:a="${DRAWING_MAIN}" noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:a="${DRAWING_MAIN}" xmlns:r="${DOCUMENT_REL}" r:embed="${id}"/><a:stretch xmlns:a="${DRAWING_MAIN}"><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:prstGeom xmlns:a="${DRAWING_MAIN}" prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`;
  }
  zip.file(drawingPath, base.replace('</xdr:wsDr>', () => `${body}</xdr:wsDr>`));
  zip.file(relsPathOf(drawingPath), relationshipsXml(relationships));
  types.overrides.set(drawingPath, 'application/vnd.openxmlformats-officedocument.drawing+xml');
  if (!linked) insertSheetChild(part.xml, 'drawing', `<drawing r:id="${link(part, 'drawing', `/${drawingPath}`)}"/>`);
}

function nameFormula(entry: DefinedName, data: WorkbookData, rename: Rename) {
  const text = stripUnit(entry.formulaOrRefString.trim()).replace(/^=/, '');
  if (!text) return '';
  const bang = text.lastIndexOf('!');
  const prefix = text.slice(0, bang);
  if (bang > 0 && data.sheetOrder.some((id) => data.sheets[id]?.name === prefix)) return rename(`${quoteSheetName(prefix)}!${formatFixed(text.slice(bang + 1))}`);
  const tokens = tokenizeFormula(text);
  if (tokens.length === 1 && tokens[0].kind === 'ref' && !tokens[0].prefix) {
    const host = data.sheets[entry.localSheetId ?? '']?.name ?? data.sheets[data.sheetOrder[0]]?.name ?? '';
    return rename(`${quoteSheetName(host)}!${formatFixed(tokens[0].text)}`);
  }
  return formulaToExcel(rename(text), true);
}

function writeNames(workbook: string, data: WorkbookData, rename: Rename, filters: Map<number, string>, sheetNames: string[]) {
  const managed = !!resourceData(data, 'SHEET_DEFINED_NAME_PLUGIN');
  if (!managed && !filters.size) return workbook;
  const block = /<definedNames>([\s\S]*?)<\/definedNames>/.exec(workbook);
  const sheetIds = data.sheetOrder.filter((id) => data.sheets[id]);
  const written = new Set<string>();
  const items: string[] = [];
  for (const [whole, attributes, body] of (block?.[1] ?? '').matchAll(/<definedName\b([^>]*)>([^<]*)<\/definedName>/g)) {
    const tag = `<definedName${attributes}>`;
    const name = readAttribute(tag, 'name') ?? '';
    const local = readAttribute(tag, 'localSheetId');
    if (name === '_xlnm._FilterDatabase' && filters.has(Number(local ?? -1))) continue;
    if (managed && name && !name.startsWith('_xlnm.') && body.trim() && !body.includes('#REF!')) continue;
    items.push(whole);
    written.add(`${name.toLowerCase()}|${local ?? ''}`);
  }
  for (const entry of managed ? definedNamesOf(data) : []) {
    const local = entry.localSheetId ? sheetIds.indexOf(entry.localSheetId) : -1;
    if (entry.localSheetId && entry.localSheetId !== 'AllDefaultWorkbook' && local < 0) continue;
    const key = `${entry.name.toLowerCase()}|${local < 0 ? '' : local}`;
    const formula = nameFormula(entry, data, rename);
    if (!formula || written.has(key) || !/^[\p{L}_\\][\p{L}\p{N}_.\\?]*$/u.test(entry.name)) continue;
    written.add(key);
    items.push(`<definedName name="${escapeXml(entry.name)}"${local < 0 ? '' : ` localSheetId="${local}"`}${entry.hidden ? ' hidden="1"' : ''}>${escapeXml(formula)}</definedName>`);
  }
  for (const [index, range] of filters) if (range) items.push(`<definedName name="_xlnm._FilterDatabase" localSheetId="${index}" hidden="1">${escapeXml(`${quoteSheetName(sheetNames[index])}!${range}`)}</definedName>`);
  const without = block ? workbook.replace(block[0], '') : workbook;
  if (!items.length) return without;
  const anchor = /<\/externalReferences>/.exec(without)?.[0] ?? '</sheets>';
  return without.replace(anchor, () => `${anchor}<definedNames>${items.join('')}</definedNames>`);
}

async function addContentTypes(zip: JSZip, types: Types) {
  let xml = await zip.file('[Content_Types].xml')!.async('string');
  for (const [extension, type] of types.defaults) if (!new RegExp(`<Default\\b[^>]*Extension="${extension}"`, 'i').test(xml)) xml = xml.replace(/<Types\b[^>]*>/, (head) => `${head}<Default Extension="${extension}" ContentType="${type}"/>`);
  for (const [path, type] of types.overrides) if (!xml.includes(`PartName="/${path}"`)) xml = xml.replace('</Types>', () => `<Override PartName="/${path}" ContentType="${type}"/></Types>`);
  for (const path of types.removed) xml = xml.replace(new RegExp(`<Override\\b[^>]*PartName="/${path.replaceAll('.', '\\.')}"[^>]*/>`), '');
  zip.file('[Content_Types].xml', xml);
}

const METADATA = `${XML_HEAD}<metadata xmlns="${SHEET_MAIN}" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray"><metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes><futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata><cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>`;

async function markDynamicArrays(zip: JSZip, parts: SheetPart[], types: Types) {
  let marked = false;
  for (const part of parts) {
    const data = part?.xml.children.find((child) => child.name === 'sheetData');
    if (!data?.xml.includes('t="array"')) continue;
    data.xml = data.xml.replace(/<c\b[^>]*>(?=<f\b[^>]*\bt="array")/g, (tag) => { marked = true; return writeAttribute(tag, 'cm', '1'); });
  }
  if (!marked) return;
  zip.file('xl/metadata.xml', METADATA);
  types.overrides.set('xl/metadata.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml');
  const path = 'xl/_rels/workbook.xml.rels';
  const relationships = readRelationships(await zip.file(path)?.async('string')).filter((item) => !item.type.endsWith('/sheetMetadata'));
  relationships.push({ id: 'rIdSheetMetadata', type: `${DOCUMENT_REL}/sheetMetadata`, target: 'metadata.xml', external: false });
  zip.file(path, relationshipsXml(relationships));
}

export async function writeWorkbookResources(zip: JSZip, data: WorkbookData, sheetNames: string[], rename: Rename, moved: MovedFormulas = new Map()): Promise<void> {
  const sheetIds = data.sheetOrder.filter((id) => data.sheets[id]);
  const paths = await worksheetPaths(zip);
  const parts: SheetPart[] = [];
  for (const [index, id] of sheetIds.entries()) {
    const xml = await zip.file(paths[index] ?? '')?.async('string');
    const split = xml ? splitRoot(xml, 'worksheet') : null;
    if (split) parts[index] = { path: paths[index], sheet: data.sheets[id], xml: split, relationships: readRelationships(await zip.file(relsPathOf(paths[index]))?.async('string')) };
  }
  const types: Types = { defaults: new Map(), overrides: new Map(), removed: new Set() };
  const validations = resourceData<Record<string, ValidationRule[]>>(data, 'SHEET_DATA_VALIDATION_PLUGIN');
  const displayed = data.sourcePackage?.displayed;
  const shownResource = <T extends object>(name: string) => resourceData<T>(data, name) ?? (displayed && (data.resources as { name: string }[] | undefined)?.some((item) => item.name === name) ? {} as T : undefined);
  const formats = shownResource<Record<string, ConditionalFormat[]>>(FORMAT_RESOURCE);
  const filters = shownResource<Record<string, AppFilter>>(FILTER_RESOURCE);
  const notes = shownResource<Record<string, Record<string, Record<string, AppNote>>>>(NOTE_RESOURCE);
  let source: Promise<JSZip> | undefined;
  const drawings = resourceData<Record<string, { data?: Record<string, AppDrawing>; order?: string[] }>>(data, 'SHEET_DRAWING_PLUGIN') ?? {};
  let styleSheet = await zip.file('xl/styles.xml')?.async('string') ?? '';
  const shownTheme = displayed?.theme;
  if (shownTheme) {
    const { theme } = await readFormatStyles(zip, data.locale);
    if (theme.join() !== shownTheme.join()) {
      styleSheet = styleSheet.replace(/<dxfs\b[\s\S]*<\/dxfs>/, (section) => withoutThemeColors(section, shownTheme));
      zip.file('xl/styles.xml', styleSheet);
      for (const part of parts) part?.xml.children.forEach((child) => { if (/cfRule\b/.test(child.xml)) child.xml = withoutThemeColors(child.xml, shownTheme); });
    }
  }
  const look: FormatStyles = { differentials: readDifferentials(styleSheet), theme: shownTheme ?? [] };
  const styleList = /<dxfs\b[^>]*?(?:\/>|>([\s\S]*?)<\/dxfs>)/.exec(styleSheet);
  const firstStyle = (styleList?.[1]?.match(/<dxf\b/g) ?? []).length;
  const added: string[] = [];
  const addStyle = (xml: string) => {
    const known = added.indexOf(xml);
    return firstStyle + (known >= 0 ? known : added.push(xml) - 1);
  };
  const locate = (url: string) => {
    const query = new URLSearchParams(url.slice(1));
    const index = sheetIds.indexOf(query.get('gid') ?? '');
    if (index < 0) return query.has('gid') || query.has('rangeid') ? null : url.slice(1) || null;
    return `${quoteSheetName(sheetNames[index])}!${query.get('range') || 'A1'}`;
  };
  const filterNames = new Map<number, string>();
  const writeFormats = async (part: SheetPart, id: string) => {
    const path = data.sourcePackage?.sheets[id];
    const prefix = formatPrefix(data.sourcePackage && path ? data.sourcePackage.order.indexOf(path) : -1);
    const shape = (sheetXml: string, grid: readonly [number, number]) => readConditionalFormats(uniquePriorities(sheetXml), look, grid[0], grid[1], prefix);
    const text = part.xml.children.filter((child) => child.name === 'conditionalFormatting' || child.name === 'extLst').map((child) => child.xml).join('');
    const current = shape(text, [part.sheet.rowCount, part.sheet.columnCount]);
    let initial: SourceFormat[] = [];
    if (displayed && path && current.length) {
      const archive = await (source ??= JSZip.loadAsync(data.sourcePackage!.archive, { base64: true }));
      const sheetXml = await archive.file(path)?.async('string') ?? '';
      initial = shape(sheetXml, data.sourcePackage!.tagged?.[id] ?? [part.sheet.rowCount, part.sheet.columnCount]);
    }
    mergeConditionalFormats({ xml: part.xml, sheet: part.sheet, rules: formats?.[id] ?? (displayed ? [] : undefined), source: current, original: () => initial, displayed: !!displayed && !!path, addStyle, rangeList, read: (formula) => formulaBody(formula, rename) });
  };
  for (const [index, id] of sheetIds.entries()) {
    const part = parts[index];
    if (!part) continue;
    if (validations) writeValidations(part, (validations[id] ?? []).map((rule) => followMoves(rule, moved)), sourceGrid(data, id), rename);
    if (formats?.[id]?.length || (formats && displayed)) await writeFormats(part, id);
    const filter = filters?.[id]?.ref ? filters[id] : undefined;
    const shownFilter = displayed?.filters[id];
    if (filter || (filters && shownFilter)) {
      const range = await writeFilter(zip, part, filter, shownFilter, data.sourcePackage?.tagged?.[id], addStyle);
      if (range !== undefined) filterNames.set(index, range);
    }
    const sheetNotes = Object.entries(notes?.[id] ?? {})
      .flatMap(([row, columns]) => Object.entries(columns ?? {}).map(([col, note]) => ({ ...note, row: Number(row), col: Number(col) })))
      .filter((note) => note.note);
    if (sheetNotes.length || (notes && displayed)) await writeNotes(zip, part, sheetNotes, types, index, !!displayed);
    const links = cellLinks(part.sheet);
    if (links.length) writeLinks(part, links, locate);
    const images = drawings[id];
    if (images?.data) await writeImages(zip, part, [...new Set([...(images.order ?? []), ...Object.keys(images.data)])].map((key) => images.data![key]).filter(Boolean), types);
  }
  for (const part of parts) if (part) { markFilterMode(part.xml); markSheetDefaults(part.xml, part.sheet); markOutline(part.xml); }
  await markDynamicArrays(zip, parts, types);
  for (const part of parts) {
    if (!part) continue;
    if (!/\sxmlns:r=/.test(part.xml.head)) part.xml.head = part.xml.head.replace(/>$/, ` xmlns:r="${DOCUMENT_REL}">`);
    zip.file(part.path, joinRoot(part.xml));
    if (part.relationships.length) zip.file(relsPathOf(part.path), relationshipsXml(part.relationships));
  }
  if (added.length) zip.file('xl/styles.xml', insertStyles(styleSheet, `<dxfs count="${firstStyle + added.length}">${styleList?.[1] ?? ''}${added.join('')}</dxfs>`));
  const workbook = await zip.file('xl/workbook.xml')?.async('string');
  if (workbook) zip.file('xl/workbook.xml', writeNames(workbook, data, rename, filterNames, sheetNames));
  if (types.defaults.size || types.overrides.size || types.removed.size) await addContentTypes(zip, types);
}
