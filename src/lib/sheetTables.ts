import JSZip from 'jszip';
import type { SheetNamedTable, WorkbookData } from './sheetTypes';
import { decodeXmlEntities } from './miniXml';
import { readRelationships, relsPathOf, resolveTarget } from './xlsxPreserve';
import { escapeXml, readAttribute, writeAttribute } from './xlsxRewrite';
import { cellName } from './sheetShift';
import { parseArea } from './xlsxFormula';

const TABLE_PART = /^xl\/tables\/[^/]+\.xml$/i;
const FORMULA_ELEMENTS = /(<(f|definedName|calculatedColumnFormula|totalsRowFormula|formula|formula1|formula2)\b[^>]*(?<!\/)>)([^<]*)(<\/\2>)/g;

const tableRoot = (xml: string) => /<table\b[^>]*>/.exec(xml)?.[0] ?? '';
const columnsIn = (xml: string): Record<string, string> => Object.fromEntries([...xml.matchAll(/<tableColumn\b[^>]*>/g)].flatMap(([tag]) => {
  const id = readAttribute(tag, 'id');
  const name = readAttribute(tag, 'name');
  return id && name ? [[id, name]] : [];
}));
const nameIn = (root: string) => readAttribute(root, 'displayName') ?? readAttribute(root, 'name') ?? '';

export async function readNamedTables(zip: JSZip, sheets: Record<string, string>): Promise<SheetNamedTable[]> {
  const tables: SheetNamedTable[] = [];
  for (const [sheetId, path] of Object.entries(sheets)) {
    for (const item of readRelationships(await zip.file(relsPathOf(path))?.async('string'))) {
      if (!item.type.endsWith('/table') || item.external) continue;
      const xml = await zip.file(resolveTarget(path, item.target))?.async('string') ?? '';
      const root = tableRoot(xml);
      const name = nameIn(root);
      if (name) tables.push({ name, source: name, sheetId, range: readAttribute(root, 'ref') ?? '', columns: columnsIn(xml) });
    }
  }
  return tables;
}

export function renameTablesInFormula(formula: string, renames: ReadonlyMap<string, string>): string {
  if (!renames.size) return formula;
  const names = [...renames.keys()].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const reference = new RegExp(`(?<![\\p{L}\\p{N}_.!'\\[])(?:${names})(?![\\p{L}\\p{N}_.(!'])`, 'giu');
  return formula.split(/("(?:[^"]|"")*"|'(?:[^']|'')*'!)/).map((part, index) => (index % 2 ? part : part.replace(reference, (name) => renames.get(name.toLowerCase()) ?? name))).join('');
}

const columnReference = (name: string) => `[${name.replace(/['#[\]@]/g, "'$&")}]`;

function renameColumnsInFormula(formula: string, table: string, columns: ReadonlyMap<string, string>): string {
  const name = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const reference = new RegExp(`(?<![\\p{L}\\p{N}_.!'\\[])${name}\\[(?:[^\\[\\]']|'.|\\[(?:[^\\[\\]']|'.)*\\])*\\]`, 'giu');
  return formula.split(/("(?:[^"]|"")*")/).map((part, index) => (index % 2 ? part : part.replace(reference, (whole) => whole.replace(/\[(?:[^[\]']|'.)*\]/g, (column) => columns.get(column.toLowerCase()) ?? column)))).join('');
}

async function renamedColumns(zip: JSZip, tables: readonly SheetNamedTable[]): Promise<Array<[string, Map<string, string>]>> {
  const parts = await Promise.all(Object.keys(zip.files).filter((path) => TABLE_PART.test(path)).map((path) => zip.file(path)!.async('string')));
  return tables.flatMap(({ name, source, columns }): Array<[string, Map<string, string>]> => {
    const part = columns && parts.find((xml) => nameIn(tableRoot(xml)).toLowerCase() === source?.toLowerCase());
    if (!part) return [];
    const now = columnsIn(part);
    const changed = Object.entries(columns).filter(([id, old]) => now[id] && now[id] !== old && !Object.values(now).includes(old));
    return changed.length ? [[name, new Map(changed.map(([id, old]) => [columnReference(old).toLowerCase(), columnReference(now[id])]))]] : [];
  });
}

export async function writeTableNames(zip: JSZip, tables: WorkbookData['tables']) {
  const renames = new Map((tables ?? []).flatMap(({ name, source }) => (source && source !== name ? [[source.toLowerCase(), name] as const] : [])));
  if (!renames.size) return;
  const columns = await renamedColumns(zip, (tables ?? []).filter(({ name, source }) => source && source !== name));
  const rename = (formula: string) => columns.reduce((text, [table, names]) => renameColumnsInFormula(text, table, names), renameTablesInFormula(formula, renames));
  for (const path of Object.keys(zip.files)) {
    const isTable = TABLE_PART.test(path);
    if (!isTable && path !== 'xl/workbook.xml' && !/^xl\/worksheets\/[^/]+\.xml$/i.test(path)) continue;
    const original = await zip.file(path)!.async('string');
    let xml = original.replace(FORMULA_ELEMENTS, (_, open: string, _name: string, body: string, close: string) => open + escapeXml(rename(decodeXmlEntities(body))) + close);
    const root = isTable ? tableRoot(xml) : '';
    const renamed = root && renames.get(nameIn(root).toLowerCase());
    if (renamed) xml = xml.replace(root, () => writeAttribute(writeAttribute(root, 'name', renamed), 'displayName', renamed));
    if (xml !== original) zip.file(path, xml);
  }
}

export const takenTableNames = (tables: readonly SheetNamedTable[]) => new Set(tables.flatMap(({ name, source }) => [name, source ?? name]).map((name) => name.toLowerCase()));

type Box = { startRow: number; endRow: number; startColumn: number; endColumn: number };

type TableLook = { color?: string; totals?: boolean };

export function tableAfterFormat(tables: readonly SheetNamedTable[], sheetId: string, range: string, readBox: (range: string) => Box | null | undefined, { color, totals }: TableLook = {}): SheetNamedTable[] {
  const look = { ...(color && { color }), ...(totals && { totals }) };
  const box = readBox(range);
  const overlaps = (table: SheetNamedTable) => {
    const other = table.sheetId === sheetId && box ? readBox(table.range) : null;
    return Boolean(other && box && other.startRow <= box.endRow && other.endRow >= box.startRow && other.startColumn <= box.endColumn && other.endColumn >= box.startColumn);
  };
  const current = tables.find(overlaps);
  if (current) {
    const { totals: _totals, color: _color, ...kept } = current;
    const resized = current.source && (current.resized || current.range !== range) ? { resized: true } : {};
    return tables.flatMap((table) => (table === current ? [{ ...kept, range, ...resized, ...look }] : overlaps(table) && !table.source ? [] : [table]));
  }
  const used = takenTableNames(tables);
  let number = 1;
  while (used.has(`table${number}`)) number += 1;
  return [...tables, { name: `Table${number}`, sheetId, range, ...look }];
}

type Span = { start: number; end: number };

export function shiftSpan({ start, end }: Span, at: number, delta: number): Span | null {
  if (delta > 0) return { start: start >= at ? start + delta : start, end: end >= at ? end + delta : end };
  const removed = -delta;
  const last = at + removed - 1;
  const from = start > last ? start - removed : Math.min(start, at);
  const to = end > last ? end - removed : Math.min(end, at - 1);
  return to >= from ? { start: from, end: to } : null;
}

export function shiftTables(tables: readonly SheetNamedTable[], sheetId: string, axis: 'rows' | 'cols', at: number, delta: number): SheetNamedTable[] {
  return tables.flatMap((table) => {
    const area = table.sheetId === sheetId && delta ? parseArea(table.range.replaceAll('$', '')) : null;
    if (!area) return [table];
    const key = axis === 'rows' ? 'row' : 'column';
    const removes = (index: number) => delta < 0 && index >= at && index < at - delta;
    if (axis === 'rows' && removes(area.start.row)) return [];
    const span = shiftSpan({ start: area.start[key], end: area.end[key] }, at, delta);
    if (!span) return [];
    const range = `${cellName(axis === 'rows' ? span.start : area.start.row, axis === 'cols' ? span.start : area.start.column)}:${cellName(axis === 'rows' ? span.end : area.end.row, axis === 'cols' ? span.end : area.end.column)}`;
    if (range === table.range) return [table];
    const { totals, ...rest } = table;
    return [{ ...rest, range, ...(totals && !(axis === 'rows' && removes(area.end.row)) && { totals }) }];
  });
}

export type RemovedTables = { before: readonly SheetNamedTable[]; after: readonly SheetNamedTable[] };
export type TableRemoval = { key: string } & RemovedTables;
export type TableShift = { sheetId: string; axis: 'rows' | 'cols'; at: number; delta: number };

export function restoreTables(shifted: readonly SheetNamedTable[], current: readonly SheetNamedTable[], { before, after }: RemovedTables): SheetNamedTable[] {
  const named = (tables: readonly SheetNamedTable[], name: string) => tables.find((table) => table.name === name);
  const restored = shifted.map((table) => {
    const previous = named(before, table.name);
    return previous && named(current, table.name)?.range === named(after, table.name)?.range ? { ...table, range: previous.range, ...(previous.totals && { totals: true }) } : table;
  });
  return [...restored, ...before.filter((table) => !named(after, table.name) && !named(current, table.name))];
}

export function trackTableShift(removals: readonly TableRemoval[], tables: readonly SheetNamedTable[], { sheetId, axis, at, delta }: TableShift, isUndoing: boolean): { tables: SheetNamedTable[]; removals: readonly TableRemoval[] } {
  const key = `${sheetId}|${axis}|${at}|${Math.abs(delta)}`;
  const shifted = shiftTables(tables, sheetId, axis, at, delta);
  const last = removals.at(-1);
  if (!isUndoing) return { tables: shifted, removals: delta < 0 ? [...removals.slice(-49), { key, before: tables, after: shifted }] : removals };
  return delta > 0 && last?.key === key ? { tables: restoreTables(shifted, tables, last), removals: removals.slice(0, -1) } : { tables: shifted, removals };
}
