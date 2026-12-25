import { convertForImport, type ImportConverter } from './importConversion';
import { withConversionExtension } from './conversionAliases';
import type { ConversionOptions } from './conversionTypes';
import type { ImportConversion } from './importTarget';
import { openOfficeZip } from './openOfficeZip';
import { readWithSheetJs } from './sheetJsReader';
import { decodeXmlEntities } from './miniXml';
import { isOleContainer } from './importTarget';
import { resolveCellStyle } from './xlsxShared';
import type { CellStyle, CellValue, SheetData, WorkbookData } from './sheetTypes';

const ENGINE_LIMIT = 50 * 1024 * 1024;
const LEGACY_EXTENSION = /\.(xls|xlsb|ods)$/i;

export type LegacySpreadsheet = { name: string; bytes: Uint8Array<ArrayBuffer>; upgraded: boolean; reason?: string };

export const isLegacySpreadsheet = (name: string) => LEGACY_EXTENSION.test(name);

const decodedNames = (matches: Iterable<RegExpMatchArray>) => [...matches].map((match) => decodeXmlEntities(match[1]).normalize('NFC'));

async function sheetNamesOf(name: string, bytes: Uint8Array<ArrayBuffer>, extension: string) {
  if (extension === 'xlsx') {
    const zip = await openOfficeZip(bytes.buffer);
    const workbook = await zip.file('xl/workbook.xml')?.async('string') ?? '';
    return decodedNames(workbook.matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g));
  }
  if (extension === 'ods') {
    const zip = await openOfficeZip(bytes.buffer);
    if (/<manifest:encryption-data\b/.test(await zip.file('META-INF/manifest.xml')?.async('string') ?? '')) throw new Error(`${name} is encrypted`);
    const sheets = decodedNames((await zip.file('content.xml')?.async('string') ?? '').matchAll(/<table:table\s[^>]*?\btable:name="([^"]*)"/g));
    if (!sheets.length) throw new Error(`No worksheet found in ${name}`);
    return sheets;
  }
  if (extension === 'xls' && !isOleContainer(bytes)) throw new Error(`${name} is not a binary workbook`);
  const book = await readWithSheetJs(await import('xlsx'), bytes.buffer, extension, { bookSheets: true });
  if (!book.SheetNames.length) throw new Error(`No worksheet found in ${name}`);
  return book.SheetNames.map((sheet) => sheet.normalize('NFC'));
}

const THIN_BORDER = /(\bfo:border(?:-[a-z]+)?=")thin (?=solid|dashed|dotted|double)/g;

async function withMeasuredBorders(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const zip = await openOfficeZip(bytes.buffer);
  let changed = false;
  for (const path of ['content.xml', 'styles.xml']) {
    const xml = await zip.file(path)?.async('string');
    const measured = xml?.replace(THIN_BORDER, (_, lead: string) => `${lead}0.75pt `);
    if (measured === undefined || measured === xml) continue;
    zip.file(path, measured);
    changed = true;
  }
  if (!changed) return bytes;
  const type = await zip.file('mimetype')?.async('string');
  if (type) zip.file('mimetype', type, { compression: 'STORE' });
  return new Uint8Array(await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' }));
}

export async function upgradeLegacySpreadsheet(name: string, source: Uint8Array, options: ConversionOptions = {}, convert?: ImportConverter): Promise<LegacySpreadsheet> {
  const bytes = new Uint8Array(source);
  const extension = LEGACY_EXTENSION.exec(name)?.[1].toLowerCase();
  const original = (reason: string): LegacySpreadsheet => ({ name, bytes, upgraded: false, reason });
  if (!extension) return original('not a legacy spreadsheet');
  if (!bytes.length || bytes.length > ENGINE_LIMIT) return original('size limit');
  if (!convert && typeof window === 'undefined') return original('engine needs a browser window');
  try {
    const conversion: ImportConversion = { source: extension, target: 'xlsx' };
    const before = await sheetNamesOf(name, bytes, extension);
    const output = await convertForImport(name, extension === 'ods' ? await withMeasuredBorders(bytes) : bytes, conversion, options, convert);
    const after = await sheetNamesOf(name, output, 'xlsx');
    if (before.join('\n') !== after.join('\n')) return original('engine changed the worksheets');
    return { name: withConversionExtension(name, 'xlsx'), bytes: output, upgraded: true };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    console.warn('Layout engine could not upgrade the spreadsheet; using the built-in reader:', error);
    return original(error instanceof Error ? error.message : String(error));
  }
}

const BINARY_EXTENSION = /\.(xls|xlsb)$/i;
const NAMES = 'SHEET_DEFINED_NAME_PLUGIN';
const NOTES = 'SHEET_NOTE_PLUGIN';
type Resource = { name: string; data: string };

const resourceOf = (book: WorkbookData, name: string) => (book.resources as Resource[] | undefined)?.find((entry) => entry.name === name);
const richTextOf = (cell: CellValue) => cell.p?.body?.dataStream?.replace(/\r\n$/, '').replace(/\r/g, '\n');
const plainText = (cell: CellValue) => String(cell.v ?? '').replace(/\r\n?/g, '\n');

function carriedNumberFormat(original: CellStyle['n'], upgraded: CellStyle['n']) {
  return original?.excel === 14 && upgraded?.pattern === 'm/d/yy' ? upgraded : original;
}

function mergeCells(original: WorkbookData, upgraded: WorkbookData, from: SheetData, to: SheetData, formatted: Map<string, string>) {
  for (const [rowKey, columns] of Object.entries(from.cellData)) {
    for (const [columnKey, source] of Object.entries(columns ?? {})) {
      const target = ((to.cellData[Number(rowKey)] ??= {})[Number(columnKey)] ??= {});
      for (const key of ['v', 't', 'f'] as const) {
        if (source[key] === undefined) delete target[key];
        else Object.assign(target, { [key]: source[key] });
      }
      if (target.p && (target.f || richTextOf(target) !== plainText(target))) delete target.p;
      const style = resolveCellStyle(upgraded, target.s) ?? {};
      const blank = source.v === undefined && !source.f;
      const known = resolveCellStyle(original, source.s)?.n;
      const format = blank && !known ? style.n : carriedNumberFormat(known, style.n);
      if (JSON.stringify(format) === JSON.stringify(style.n)) continue;
      const { n: _, ...look } = style;
      const merged: CellStyle = format ? { ...look, n: format } : look;
      const key = JSON.stringify(merged);
      let id = formatted.get(key);
      if (!id) {
        id = `legacy${formatted.size + 1}`;
        formatted.set(key, id);
        upgraded.styles[id] = merged;
      }
      target.s = id;
    }
  }
}

function remappedResource(original: WorkbookData, upgraded: WorkbookData, name: string): Resource | undefined {
  const source = resourceOf(original, name);
  if (!source) return undefined;
  const ids = new Map(original.sheetOrder.map((id, index) => [id, upgraded.sheetOrder[index]]));
  const entries = Object.entries(JSON.parse(source.data) as Record<string, { localSheetId?: string }>);
  const data = name === NOTES
    ? entries.map(([sheet, notes]) => [ids.get(sheet) ?? sheet, notes])
    : entries.map(([id, entry]) => [id, entry.localSheetId ? { ...entry, localSheetId: ids.get(entry.localSheetId) } : entry]);
  return { name, data: JSON.stringify(Object.fromEntries(data)) };
}

type Name = { id?: string; name: string; localSheetId?: string };

function mergeOpenDocumentNames(carried: Resource, upgraded: Resource): Resource {
  const own = Object.values(JSON.parse(carried.data) as Record<string, Name>);
  const shared = new Set(own.filter((entry) => !entry.localSheetId).map((entry) => entry.name.toLowerCase()));
  const key = (entry: Name) => `${entry.localSheetId ?? ''}\n${entry.name.toLowerCase()}`;
  const known = new Set(own.map(key));
  const extra = Object.values(JSON.parse(upgraded.data) as Record<string, Name>).filter((entry) => !known.has(key(entry)) && !(entry.localSheetId && shared.has(entry.name.toLowerCase())));
  return { name: NAMES, data: JSON.stringify(Object.fromEntries([...own, ...extra].map((entry, index) => [`xl-name-${index + 1}`, { ...entry, id: `xl-name-${index + 1}` }]))) };
}

export function mergeLegacyWorkbook(name: string, original: WorkbookData, upgraded: WorkbookData): WorkbookData {
  const binary = BINARY_EXTENSION.test(name);
  const formatted = new Map<string, string>();
  original.sheetOrder.forEach((id, index) => {
    const from = original.sheets[id];
    const to = upgraded.sheets[upgraded.sheetOrder[index]];
    if (!from || !to) return;
    if (from.hidden) to.hidden = from.hidden;
    if (from.custom) to.custom = { ...from.custom, ...to.custom };
    if (binary) mergeCells(original, upgraded, from, to, formatted);
    to.rowCount = Math.max(to.rowCount, from.rowCount);
    to.columnCount = Math.max(to.columnCount, from.columnCount);
  });
  for (const plugin of [NAMES, NOTES]) {
    const existing = resourceOf(upgraded, plugin);
    if (existing && plugin !== NAMES) continue;
    const source = remappedResource(original, upgraded, plugin);
    const carried = source && existing && !binary ? mergeOpenDocumentNames(source, existing) : source;
    if (carried) upgraded.resources = [...((upgraded.resources as Resource[] | undefined) ?? []).filter((entry) => entry.name !== plugin), carried];
  }
  return { ...upgraded, name: original.name, ...(original.vba && { vba: original.vba }), ...(original.vbaError && { vbaError: original.vbaError }), ...(original.importTruncation && { importTruncation: original.importTruncation }) };
}

type SpreadsheetReader = (buffer: ArrayBuffer, name: string) => Promise<WorkbookData>;

export async function readLegacySpreadsheet(name: string, source: Uint8Array, read: SpreadsheetReader, options: ConversionOptions = {}, convert?: ImportConverter): Promise<WorkbookData> {
  const result = await upgradeLegacySpreadsheet(name, source, options, convert);
  const original = await read(new Uint8Array(source).buffer, name);
  if (!result.upgraded) return original;
  try {
    return mergeLegacyWorkbook(name, original, await read(result.bytes.buffer, result.name));
  } catch (error) {
    console.warn('The upgraded spreadsheet could not be read; using the built-in reader:', error);
    return original;
  }
}
