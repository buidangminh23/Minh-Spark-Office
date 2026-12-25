import type JSZip from 'jszip';
import type { SheetData, SheetNamedTable, WorkbookData } from './sheetTypes';
import { cellName } from './sheetShift';
import { worksheetPaths } from './xlsmPackage';
import { readWorkbookFonts } from './xlsxExtras';
import { shownText, type NumberText } from './xlsxFilters';
import { parseArea } from './xlsxFormula';
import { detachTables, insertSheetChild, joinRoot, lostTableNames, readRelationships, relationshipsXml, relsPathOf, resolveTarget, splitRoot, writeHeaderCell, type Relationship, type SplitXml } from './xlsxPreserve';
import { escapeCellText } from './xlsxShared';
import { escapeXml, readAttribute, tableText, writeAttribute } from './xlsxRewrite';

type Box = { startRow: number; endRow: number; startColumn: number; endColumn: number };
type SheetPart = { index: number; id: string; path: string; sheet: SheetData; xml: SplitXml; relationships: Relationship[]; taken: Box[] };
type ExistingTable = { path: string; sheetId: string; root: string; xml: string; name: string; id: number; box: Box | null };
type OutputCell = { type: string; formula?: string; array: boolean; filled: boolean };
type Total = { attributes: string; body: string };

const SHEET_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const DOCUMENT_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TABLE_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAX_NAME = 255;
const MIN_CHROMA = 0.05;
const TEXT_TYPES = new Set(['s', 'str', 'inlineStr']);

const boxOf = (range: string): Box | null => {
  const area = parseArea(range.replaceAll('$', ''));
  if (!area || area.kind !== 'cell') return null;
  return {
    startRow: Math.min(area.start.row, area.end.row), endRow: Math.max(area.start.row, area.end.row),
    startColumn: Math.min(area.start.column, area.end.column), endColumn: Math.max(area.start.column, area.end.column),
  };
};
const areaOf = (box: Box) => `${cellName(box.startRow, box.startColumn)}:${cellName(box.endRow, box.endColumn)}`;
const touches = (a: Box, b: Box) => a.startRow <= b.endRow && a.endRow >= b.startRow && a.startColumn <= b.endColumn && a.endColumn >= b.startColumn;
const childOf = (part: SheetPart, name: string) => part.xml.children.find((child) => child.name === name);

function labColor(hex: string) {
  const value = hex.replace('#', '').slice(-6);
  const [r, g, b] = [0, 2, 4].map((at) => {
    const channel = parseInt(value.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const long = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const medium = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const short = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    light: 0.2104542553 * long + 0.793617785 * medium - 0.0040720468 * short,
    a: 1.9779984951 * long - 2.428592205 * medium + 0.4505937099 * short,
    b: 0.0259040371 * long + 0.7827717662 * medium - 0.808675766 * short,
  };
}

export function nearestTableStyle(color: string | undefined, theme: readonly string[]): string {
  if (!color || !/^#?[0-9a-f]{6}$/i.test(color)) return 'TableStyleMedium2';
  const wanted = labColor(color);
  const strength = Math.hypot(wanted.a, wanted.b);
  const accents = theme.slice(4, 10).map((accent) => labColor(accent));
  if (strength < MIN_CHROMA) {
    if (wanted.light < 0.5) return 'TableStyleMedium1';
    const gray = accents.findIndex((accent) => Math.hypot(accent.a, accent.b) < MIN_CHROMA);
    return gray < 0 ? 'TableStyleMedium1' : `TableStyleMedium${gray + 2}`;
  }
  let best = 0;
  let least = Infinity;
  accents.forEach((accent, index) => {
    const size = Math.hypot(accent.a, accent.b);
    if (size < MIN_CHROMA) return;
    const apart = 1 - (accent.a * wanted.a + accent.b * wanted.b) / (size * strength);
    if (apart < least - 1e-6) { least = apart; best = index; }
  });
  return `TableStyleMedium${best + 2}`;
}

function rowReader(part: SheetPart) {
  const data = childOf(part, 'sheetData')?.xml ?? '';
  const rows = new Map<number, string>();
  return (row: number) => {
    const known = rows.get(row);
    if (known !== undefined) return known;
    const found = new RegExp(`<row\\b[^>]*\\sr="${row + 1}"[^>]*?(?:/>|>[\\s\\S]*?</row>)`).exec(data)?.[0] ?? '';
    rows.set(row, found);
    return found;
  };
}

function outputCell(rowXml: string, row: number, column: number): OutputCell {
  const cell = new RegExp(`<c\\b[^>]*\\sr="${cellName(row, column)}"[^>]*?(?:/>|>([\\s\\S]*?)</c>)`).exec(rowXml);
  if (!cell) return { type: '', array: false, filled: false };
  const formula = /<f\b([^>]*?)(?:\/>|>([^<]*)<\/f>)/.exec(cell[1] ?? '');
  return {
    type: readAttribute(cell[0], 't') ?? 'n',
    ...(formula && { formula: formula[2] ?? '' }),
    array: /\bt="array"/.test(formula?.[1] ?? ''),
    filled: /<(?:v|is|f)\b/.test(cell[1] ?? ''),
  };
}

function cellLabel(data: WorkbookData, sheet: SheetData, row: number, column: number, numberText: NumberText) {
  const cell = sheet.cellData[row]?.[column];
  const text = cell?.p?.body?.dataStream?.replace(/\r\n$/, '') ?? shownText(data, cell, numberText);
  return text.replace(/\r\n?/g, '\n').normalize('NFC');
}

function mergesOf(part: SheetPart): Box[] {
  return [...(childOf(part, 'mergeCells')?.xml ?? '').matchAll(/<mergeCell\b[^>]*>/g)].map(([tag]) => boxOf(readAttribute(tag, 'ref') ?? '')).filter((box): box is Box => !!box);
}

function withoutMerges(box: Box, merges: readonly Box[]): Box | null {
  let area = box;
  for (;;) {
    const title = merges.find((merge) => merge.startRow === area.startRow && merge.endRow === area.startRow && merge.startColumn <= area.startColumn && merge.endColumn >= area.endColumn);
    if (!title || area.startColumn === area.endColumn || area.startRow === area.endRow) break;
    area = { ...area, startRow: area.startRow + 1 };
  }
  for (;;) {
    const footer = merges.find((merge) => touches(merge, area) && merge.endRow >= area.endRow);
    if (!footer) break;
    if (footer.startRow <= area.startRow + 1) return null;
    area = { ...area, endRow: footer.startRow - 1 };
  }
  return merges.some((merge) => touches(merge, area)) ? null : area;
}

function uniqueName(wanted: string, used: Set<string>) {
  const cellLike = /^(?:\$?[A-Za-z]{1,3}\$?\d+|[Rr]\d*(?:[Cc]\d*)?|[Cc]\d*)$/;
  let base = wanted.replace(/[^\p{L}\p{N}_.\\]/gu, '_').slice(0, MAX_NAME - 8);
  if (!/^[\p{L}_\\]/u.test(base) || cellLike.test(base)) base = `_${base}`;
  let name = base;
  for (let counter = 1; used.has(name.toLowerCase()); counter += 1) name = `${base}_${counter}`;
  used.add(name.toLowerCase());
  return name;
}

function totalsOf(data: WorkbookData, part: SheetPart, box: Box, rowXml: string, numberText: NumberText): Total[] | null {
  const totals: Total[] = [];
  for (let column = box.startColumn; column <= box.endColumn; column += 1) {
    const cell = outputCell(rowXml, box.endRow, column);
    if (!cell.filled) { totals.push({ attributes: '', body: '' }); continue; }
    if (cell.formula === undefined) {
      const label = cellLabel(data, part.sheet, box.endRow, column, numberText);
      if (!TEXT_TYPES.has(cell.type) || !label || label.length > MAX_NAME) return null;
      totals.push({ attributes: ` totalsRowLabel="${escapeXml(tableText(label))}"`, body: '' });
      continue;
    }
    if (!cell.formula) return null;
    totals.push({ attributes: ' totalsRowFunction="custom"', body: `<totalsRowFormula${cell.array ? ' array="1"' : ''}>${cell.formula}</totalsRowFormula>` });
  }
  return totals;
}

function takeFilter(part: SheetPart, box: Box, lastRow: number, alone: boolean) {
  const own = childOf(part, 'autoFilter');
  const tag = /^<autoFilter\b[^>]*>/.exec(own?.xml ?? '')?.[0] ?? '';
  const area = own && boxOf(readAttribute(tag, 'ref') ?? '');
  const ref = areaOf({ ...box, endRow: lastRow });
  if (!area || !touches(area, box)) return { xml: alone && !own ? '' : `<autoFilter ref="${ref}"/>`, moved: false };
  const columns = (own.xml.match(/<filterColumn\b[^>]*?(?:\/>|>[\s\S]*?<\/filterColumn>)/g) ?? []).map((item) => ({ item, at: area.startColumn + Number(readAttribute(item, 'colId') ?? 0) }));
  if (columns.some(({ at }) => at < box.startColumn || at > box.endColumn)) return null;
  const body = columns.map(({ item, at }) => writeAttribute(item, 'colId', String(at - box.startColumn))).join('');
  return { xml: body ? `<autoFilter ref="${ref}">${body}</autoFilter>` : `<autoFilter ref="${ref}"/>`, moved: true };
}

function headerNames(data: WorkbookData, part: SheetPart, box: Box, rowXml: string, numberText: NumberText, imported: boolean) {
  const used = new Set<string>();
  const names: string[] = [];
  let row = rowXml;
  const blank = Array.from({ length: box.endColumn - box.startColumn + 1 }, (_, at) => !cellLabel(data, part.sheet, box.startRow, box.startColumn + at, numberText).trim());
  if (blank.every(Boolean) || (!imported && blank.includes(true))) return null;
  for (let column = box.startColumn; column <= box.endColumn; column += 1) {
    const cell = outputCell(rowXml, box.startRow, column);
    const text = cellLabel(data, part.sheet, box.startRow, column, numberText);
    const plain = TEXT_TYPES.has(cell.type) && cell.formula === undefined && !!text.trim();
    const base = plain ? text : text.trim() || `Cột${column - box.startColumn + 1}`;
    let name = base;
    for (let counter = 2; used.has(name.toLowerCase()); counter += 1) name = `${base.trim()}${counter}`;
    if (tableText(name).length > MAX_NAME) return null;
    used.add(name.toLowerCase());
    names.push(name);
    if (!plain || name !== text) row = writeHeaderCell(row || '<sheetData></sheetData>', { row: box.startRow, column, text: escapeCellText(name) });
  }
  return { names, row };
}

function placeRow(part: SheetPart, index: number, before: string, after: string) {
  const data = childOf(part, 'sheetData');
  if (!data || before === after) return;
  if (before) { data.xml = data.xml.replace(before, () => after); return; }
  const row = /<row\b[\s\S]*<\/row>/.exec(after)?.[0] ?? '';
  const open = data.xml.replace(/<sheetData\s*\/>/, '<sheetData></sheetData>');
  const next = [...open.matchAll(/<row\b[^>]*\sr="(\d+)"/g)].find((match) => Number(match[1]) > index + 1);
  const at = next?.index ?? open.lastIndexOf('</sheetData>');
  data.xml = open.slice(0, at) + row + open.slice(at);
}

function clearFilledHeaders(data: WorkbookData, part: SheetPart, box: Box, area: Box, numberText: NumberText) {
  const sheetData = childOf(part, 'sheetData');
  const row = rowReader(part)(box.startRow);
  if (!sheetData || !row) return;
  let cleared = row;
  for (let column = box.startColumn; column <= box.endColumn; column += 1) {
    if (touches(area, { startRow: box.startRow, endRow: box.startRow, startColumn: column, endColumn: column }) || cellLabel(data, part.sheet, box.startRow, column, numberText).trim()) continue;
    const cell = new RegExp(`<c\\b[^>]*\\sr="${cellName(box.startRow, column)}"[^>]*?\\st="str"[^>]*>[\\s\\S]*?</c>`).exec(cleared)?.[0];
    if (!cell || /<f\b/.test(cell)) continue;
    const style = readAttribute(cell, 's');
    cleared = cleared.replace(cell, () => `<c r="${cellName(box.startRow, column)}"${style === undefined ? '' : ` s="${style}"`}/>`);
  }
  placeRow(part, box.startRow, row, cleared);
}

async function readTables(zip: JSZip, part: SheetPart): Promise<ExistingTable[]> {
  const tables: ExistingTable[] = [];
  for (const item of part.relationships) {
    if (item.external) continue;
    const path = resolveTarget(part.path, item.target);
    const xml = /\/(?:table|pivotTable)$/.test(item.type) ? await zip.file(path)?.async('string') : undefined;
    if (!xml) continue;
    if (item.type.endsWith('/pivotTable')) {
      const pivot = boxOf(readAttribute(/<location\b[^>]*>/.exec(xml)?.[0] ?? '', 'ref') ?? '');
      if (pivot) part.taken.push(pivot);
      continue;
    }
    const root = /<table\b[^>]*>/.exec(xml)?.[0] ?? '';
    tables.push({ path, sheetId: part.id, root, xml, name: readAttribute(root, 'displayName') ?? readAttribute(root, 'name') ?? '', id: Number(readAttribute(root, 'id') ?? 0), box: boxOf(readAttribute(root, 'ref') ?? '') });
  }
  return tables;
}

function unlinkTable(part: SheetPart, path: string) {
  const link = part.relationships.find((item) => !item.external && item.type.endsWith('/table') && resolveTarget(part.path, item.target) === path);
  const listed = childOf(part, 'tableParts');
  if (!link || !listed) return;
  part.relationships = part.relationships.filter((item) => item !== link);
  const links = (listed.xml.match(/<tablePart\b[^>]*?\/>/g) ?? []).filter((tag) => readAttribute(tag, 'r:id') !== link.id);
  if (links.length) listed.xml = `<tableParts count="${links.length}">${links.join('')}</tableParts>`;
  else part.xml.children = part.xml.children.filter((child) => child !== listed);
}

const withStyle = (xml: string, style: string) => {
  const info = /<tableStyleInfo\b[^>]*>/.exec(xml)?.[0];
  if (info) return xml.replace(info, () => writeAttribute(info, 'name', style));
  const fresh = `<tableStyleInfo name="${style}" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/>`;
  return xml.replace(/(<\/tableColumns>)/, (end) => end + fresh);
};

export async function writeTableParts(zip: JSZip, data: WorkbookData) {
  await detachTables(zip, lostTableNames(zip).flatMap((name) => [name, ...(data.tables ?? []).filter((table) => table.source?.toLowerCase() === name.toLowerCase()).map((table) => table.name)]));
  const ids = data.sheetOrder.filter((id) => data.sheets[id]);
  const wanted = (data.tables ?? []).filter((table) => ids.includes(table.sheetId));
  const isNew = (table: SheetNamedTable) => !table.source || !!table.resized || !data.sourcePackage;
  if (!wanted.some((table) => isNew(table) || table.color)) return;
  const paths = await worksheetPaths(zip);
  const parts = new Map<string, SheetPart>();
  const existing: ExistingTable[] = [];
  for (const [index, id] of ids.entries()) {
    const text = await zip.file(paths[index] ?? '')?.async('string');
    const xml = text ? splitRoot(text, 'worksheet') : null;
    if (!xml) continue;
    const part: SheetPart = { index, id, path: paths[index], sheet: data.sheets[id], xml, relationships: readRelationships(await zip.file(relsPathOf(paths[index]))?.async('string')), taken: [] };
    parts.set(id, part);
    existing.push(...await readTables(zip, part));
  }
  const { theme } = await readWorkbookFonts(zip, data.locale);
  const { numfmt } = await import('@univerjs/core');
  const numberText: NumberText = (pattern, value) => numfmt.format(pattern, value, { locale: 'vi', throws: false });
  let workbook = await zip.file('xl/workbook.xml')!.async('string');
  let types = await zip.file('[Content_Types].xml')!.async('string');
  const used = new Set([...existing.map((table) => table.name.toLowerCase()), ...[...workbook.matchAll(/<definedName\b[^>]*>/g)].map(([tag]) => (readAttribute(tag, 'name') ?? '').toLowerCase())]);
  const files = new Map<string, string>();
  const changed = new Set<SheetPart>();
  const detached: string[] = [];
  let nextId = Math.max(0, ...existing.map((table) => table.id)) + 1;
  let nextPart = 1;
  const dropFilter = (part: SheetPart) => {
    part.xml.children = part.xml.children.filter((child) => child.name !== 'autoFilter');
    const properties = childOf(part, 'sheetPr');
    if (properties) properties.xml = writeAttribute(properties.xml, 'filterMode', undefined);
    workbook = workbook.replace(/<definedName\b[^>]*>[^<]*<\/definedName>/g, (item) => (readAttribute(item, 'name') === '_xlnm._FilterDatabase' && readAttribute(item, 'localSheetId') === String(part.index) ? '' : item)).replace(/<definedNames>\s*<\/definedNames>/, '');
  };
  const named = (table: SheetNamedTable) => existing.filter((item) => item.name.toLowerCase() === table.name.toLowerCase());
  const matching = (table: SheetNamedTable) => (table.source ? named(table).find((item) => item.sheetId === table.sheetId) ?? (table.resized ? named(table)[0] : undefined) : undefined);
  const replaced = new Set(wanted.filter((table) => isNew(table)).map(matching));
  for (const item of existing) if (item.box && !replaced.has(item)) parts.get(item.sheetId)!.taken.push(item.box);

  for (const table of wanted) {
    const part = parts.get(table.sheetId);
    const current = matching(table);
    if (!part) continue;
    if (!isNew(table)) {
      if (current && table.color) files.set(current.path, withStyle(current.xml, nearestTableStyle(table.color, theme)));
      continue;
    }
    const keep = () => {
      if (!current?.box) return;
      const moved = boxOf(table.range);
      if (moved && (current.sheetId !== part.id || moved.startRow !== current.box.startRow || moved.startColumn !== current.box.startColumn)) {
        const origin = parts.get(current.sheetId)!;
        unlinkTable(origin, current.path);
        changed.add(origin);
        zip.remove(current.path);
        types = types.replace(new RegExp(`<Override\\b[^>]*PartName="/${current.path.replace(/[.]/g, '\\.')}"[^>]*>`), '');
        detached.push(current.name);
        return;
      }
      part.taken.push(current.box);
      const filtered = boxOf(readAttribute(/^<autoFilter\b[^>]*>/.exec(childOf(part, 'autoFilter')?.xml ?? '')?.[0] ?? '', 'ref') ?? '');
      if (filtered && touches(filtered, current.box)) { dropFilter(part); changed.add(part); }
    };
    const range = boxOf(table.range);
    const readRow = rowReader(part);
    let box = range && withoutMerges(range, mergesOf(part));
    if (!box || (current && data.sourcePackage && !table.resized)) { keep(); continue; }
    const trimmed = box.endRow !== range!.endRow;
    let totals = table.totals && !trimmed && box.endRow - box.startRow > 1 ? totalsOf(data, part, box, readRow(box.endRow), numberText) : null;
    if (table.totals && !trimmed && !totals && box.endRow - box.startRow > 1) box = { ...box, endRow: box.endRow - 1 };
    if (box.startRow === box.endRow) {
      const below = { ...box, endRow: box.endRow + 1 };
      const empty = Array.from({ length: box.endColumn - box.startColumn + 1 }, (_, at) => outputCell(readRow(below.endRow), below.endRow, box!.startColumn + at)).every((cell) => !cell.filled);
      if (!empty || !withoutMerges(below, mergesOf(part))) { keep(); continue; }
      box = below;
      totals = null;
    }
    const area = box;
    if (part.taken.some((other) => touches(other, area))) { keep(); continue; }
    const header = readRow(area.startRow);
    const headers = headerNames(data, part, area, header, numberText, !!table.source);
    const alone = wanted.filter((item) => item.sheetId === table.sheetId).length === 1;
    const filter = headers && takeFilter(part, area, area.endRow - (totals ? 1 : 0), alone);
    if (!headers || !filter) { keep(); continue; }
    placeRow(part, area.startRow, header, headers.row);
    const origin = current && parts.get(current.sheetId);
    if (current?.box && origin === part) clearFilledHeaders(data, part, current.box, area, numberText);
    const relocated = current && origin && origin !== part;
    if (relocated) {
      unlinkTable(origin, current.path);
      changed.add(origin);
    }
    if (filter.moved) {
      dropFilter(part);
    }
    const name = current ? current.name : uniqueName(table.name, used);
    const id = current ? current.id : nextId++;
    const known = new Map((current?.xml.match(/<tableColumn\b[^>]*>/g) ?? []).map((tag) => [(readAttribute(tag, 'name') ?? '').toLowerCase(), Number(readAttribute(tag, 'id') ?? 0)]));
    let nextColumn = Math.max(0, ...known.values()) + 1;
    const columns = headers.names.map((text, at) => {
      const label = tableText(text);
      const total = totals?.[at];
      const head = `<tableColumn id="${known.get(label.toLowerCase()) ?? nextColumn++}" name="${escapeXml(label).replace(/\t/g, '&#9;')}"${total?.attributes ?? ''}`;
      return total?.body ? `${head}>${total.body}</tableColumn>` : `${head}/>`;
    });
    const xml = `${XML_HEAD}<table xmlns="${SHEET_MAIN}" id="${id}" name="${escapeXml(name)}" displayName="${escapeXml(name)}" ref="${areaOf(area)}"${totals ? ' totalsRowCount="1"' : ' totalsRowShown="0"'}>${filter.xml}`
      + `<tableColumns count="${columns.length}">${columns.join('')}</tableColumns><tableStyleInfo name="${nearestTableStyle(table.color, theme)}" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/></table>`;
    part.taken.push(area);
    changed.add(part);
    if (current && !relocated) { files.set(current.path, xml); continue; }
    while (zip.file(`xl/tables/table${nextPart}.xml`) || files.has(`xl/tables/table${nextPart}.xml`)) nextPart += 1;
    const path = current?.path ?? `xl/tables/table${nextPart}.xml`;
    files.set(path, xml);
    let link = part.relationships.length + 1;
    while (part.relationships.some((item) => item.id === `rIdTable${link}`)) link += 1;
    part.relationships.push({ id: `rIdTable${link}`, type: `${DOCUMENT_REL}/table`, target: `/${path}`, external: false });
    const listed = childOf(part, 'tableParts');
    const links = [...(listed?.xml.match(/<tablePart\b[^>]*?\/>/g) ?? []), `<tablePart r:id="rIdTable${link}"/>`];
    part.xml.children = part.xml.children.filter((child) => child !== listed);
    insertSheetChild(part.xml, 'tableParts', `<tableParts count="${links.length}">${links.join('')}</tableParts>`);
    if (!current) types = types.replace('</Types>', () => `<Override PartName="/${path}" ContentType="${TABLE_TYPE}"/></Types>`);
  }
  for (const [path, xml] of files) zip.file(path, xml);
  if (!changed.size) return;
  for (const part of changed) {
    if (!/\sxmlns:r=/.test(part.xml.head)) part.xml.head = part.xml.head.replace(/>$/, ` xmlns:r="${DOCUMENT_REL}">`);
    zip.file(part.path, joinRoot(part.xml));
    zip.file(relsPathOf(part.path), relationshipsXml(part.relationships));
  }
  zip.file('xl/workbook.xml', workbook);
  zip.file('[Content_Types].xml', types);
  await detachTables(zip, detached);
}
