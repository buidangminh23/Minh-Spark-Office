import type { CellObject, ParsingOptions, WorkBook, WorkSheet } from 'xlsx';
import { openOfficeZip } from './openOfficeZip';
import { decodeTextFile } from './importTarget';
import { ambiguousColumnsNotice, inferDelimitedRows, readDelimitedTable, type DelimitedCell } from './delimitedTable';
import { definedNameFormula } from './xlsxExtras';
import type { WorkbookData } from './sheetTypes';
import { vietnameseDate } from './vietnameseDates';
import { markOdsHiddenLines } from './hiddenCells';

type Engine = typeof import('xlsx');
type Note = { id: string; row: number; col: number; note: string; width: number; height: number; show: boolean };

const VIETNAMESE_TEXT = /[À-ỹ]/;
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ERROR_CODES: Record<string, number> = { '#NULL!': 0, '#DIV/0!': 7, '#VALUE!': 15, '#REF!': 23, '#NAME?': 29, '#NUM!': 36, '#N/A': 42 };
const DAY_MS = 86_400_000;
const SERIAL_EPOCH = Date.UTC(1899, 11, 30);
const HTML_TABLE = /<table\b/i;
const FOREIGN_TEXT = /^(?:<|\{\\rtf|ID;|TABLE\r?\n|MIME-Version:)/i;
let codepages: Promise<void> | undefined;

export const loadCodepages = (xlsx: Engine) => (codepages ??= import('xlsx/dist/cpexcel.full.mjs').then((tables) => { xlsx.set_cptable(tables); }).catch((error) => {
  codepages = undefined;
  console.warn('Legacy codepage tables are unavailable:', error);
}));

export function spreadsheetReadError(error: unknown, extension: string): Error {
  if (error instanceof DOMException && error.name === 'AbortError') return error;
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof Error && VIETNAMESE_TEXT.test(message)) return error;
  if (/password|encrypt/i.test(message)) return new Error('Tệp bảng tính đang được đặt mật khẩu. Hãy gỡ mật khẩu trong ứng dụng gốc rồi mở lại.', { cause: error });
  const kind = extension ? ` ${extension.toUpperCase()}` : '';
  return new Error(`Không đọc được tệp bảng tính${kind}: tệp bị hỏng, tải về chưa đủ hoặc không đúng định dạng. Hãy mở và lưu lại từ ứng dụng gốc rồi thử lại.`, { cause: error });
}

function typedCell(cell: DelimitedCell, text: string): CellObject | null {
  if (cell.kind === 'text') return cell.value === '' ? null : { t: 's', v: cell.value };
  if (cell.kind === 'boolean') return { t: 'b', v: cell.value, w: text };
  if (cell.kind === 'date') return { t: 'n', v: (cell.value.getTime() - SERIAL_EPOCH) / DAY_MS, z: cell.format, w: text };
  return { t: 'n', v: cell.value, ...(cell.format && { z: cell.format }), w: text };
}

const ambiguousSheets = new WeakMap<WorkSheet, string>();
export const ambiguousSheetNotices = (book: WorkBook) => [...new Set(Object.values(book.Sheets).flatMap((sheet) => ambiguousSheets.get(sheet) ?? []))];
const noteAmbiguity = (sheet: WorkSheet, rows: readonly string[][]) => {
  const notice = ambiguousColumnsNotice(rows);
  if (notice) ambiguousSheets.set(sheet, notice);
  return sheet;
};

export function typedTextSheet(xlsx: Engine, rows: readonly string[][]): WorkSheet {
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
  return noteAmbiguity(xlsx.utils.aoa_to_sheet(inferDelimitedRows(rows, columns).map((row, r) => row.map((cell, c) => typedCell(cell, rows[r][c] ?? '')))), rows);
}

function typeMarkupSheet(xlsx: Engine, sheet: WorkSheet) {
  if (!sheet['!ref']) return;
  const { s, e } = xlsx.utils.decode_range(sheet['!ref']);
  const address = (r: number, c: number) => xlsx.utils.encode_cell({ r: r + s.r, c: c + s.c });
  const rows = Array.from({ length: Math.max(0, e.r - s.r + 1) }, (_, r) => Array.from({ length: e.c - s.c + 1 }, (_, c) => String(sheet[address(r, c)]?.v ?? '')));
  noteAmbiguity(sheet, rows);
  inferDelimitedRows(rows, e.c - s.c + 1).forEach((row, r) => row.forEach((cell, c) => {
    if (cell.kind !== 'text') sheet[address(r, c)] = { ...sheet[address(r, c)], ...typedCell(cell, rows[r][c]) };
  }));
}

function readSpreadsheetText(xlsx: Engine, bytes: Uint8Array, options: ParsingOptions): WorkBook {
  const text = decodeTextFile(bytes);
  if (!FOREIGN_TEXT.test(text.trimStart())) {
    const { rows } = readDelimitedTable(new TextEncoder().encode(text).buffer, text.includes('\t') ? 'tsv' : 'csv');
    return { SheetNames: ['Sheet1'], Sheets: { Sheet1: typedTextSheet(xlsx, rows) } };
  }
  const markup = HTML_TABLE.test(text) && !/<(?:\w+:)?Workbook\b/.test(text.slice(0, 8192));
  const book = xlsx.read(text, { ...options, type: 'string', ...(markup && { raw: true }) });
  if (markup) for (const sheet of Object.values(book.Sheets)) typeMarkupSheet(xlsx, sheet);
  return book;
}

async function withoutOdsErrors(buffer: ArrayBuffer): Promise<{ buffer: ArrayBuffer; patched: boolean; content?: string }> {
  const zip = await openOfficeZip(buffer);
  const content = await zip.file('content.xml')?.async('string');
  if (!content || !/\boffice:value-type="error"/.test(content)) return { buffer, patched: false, content };
  zip.file('content.xml', content.replace(/\boffice:value-type="error"/g, 'office:value-type="string"'));
  return { buffer: await zip.generateAsync({ type: 'arraybuffer' }), patched: true, content };
}

function restoreErrors(book: WorkBook) {
  for (const sheet of Object.values(book.Sheets)) {
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith('!') || cell?.t !== 's' || !Object.hasOwn(ERROR_CODES, String(cell.v))) continue;
      sheet[address] = { ...cell, t: 'e', w: String(cell.v), v: ERROR_CODES[String(cell.v)] };
    }
  }
}

function decodedTarget(target: string) {
  if (!/[\x80-\xff]/.test(target) || /[\u0100-\uffff]/.test(target)) return target;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(target, (char) => char.charCodeAt(0)));
  } catch { return target; }
}

function repairReading(book: WorkBook, xlsx: Engine): WorkBook {
  const links = new Set<unknown>();
  const date1904 = !!book.Workbook?.WBProps?.date1904;
  for (const sheet of Object.values(book.Sheets ?? {})) {
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith('!') || !cell) continue;
      const link = cell.l as { Target: string; Rel?: { Target: string; TargetMode?: string } } | undefined;
      if (link?.Rel && link.Rel.TargetMode !== 'Internal' && !links.has(link)) {
        links.add(link);
        link.Target = decodedTarget(link.Rel.Target) + link.Target.slice(link.Rel.Target.length);
      }
      if (cell.t === 'n' && cell.z) cell.w = vietnameseDate(String(cell.z), Number(cell.v), xlsx.SSF, date1904) ?? cell.w;
    }
  }
  return book;
}

async function readBook(xlsx: Engine, buffer: ArrayBuffer, extension: string, options: ParsingOptions): Promise<WorkBook> {
  try {
    if (extension === 'ods') {
      const source = await withoutOdsErrors(buffer);
      const book = xlsx.read(source.buffer, { ...options, type: 'array' });
      if (source.patched) restoreErrors(book);
      if (options.cellStyles && source.content && book.Sheets) markOdsHiddenLines(source.content, book);
      return book;
    }
    if (extension === 'xls') {
      await loadCodepages(xlsx);
      const bytes = new Uint8Array(buffer);
      const text = !OLE_SIGNATURE.every((byte, index) => bytes[index] === byte) && bytes[0] !== 9;
      if (text) return readSpreadsheetText(xlsx, bytes, options);
      return xlsx.read(buffer, { ...options, type: 'array', codepage: 1252 });
    }
    if (extension === 'xlsb') await loadCodepages(xlsx);
    return xlsx.read(buffer, { ...options, type: 'array' });
  } catch (error) {
    throw spreadsheetReadError(error, extension);
  }
}

export const readWithSheetJs = async (xlsx: Engine, buffer: ArrayBuffer, extension: string, options: ParsingOptions): Promise<WorkBook> => repairReading(await readBook(xlsx, buffer, extension, options), xlsx);

export function attachSheetJsExtras(data: WorkbookData, book: WorkBook, xlsx: Engine, readFormula: (formula: string) => string) {
  const names: Record<string, unknown> = {};
  for (const [index, entry] of (book.Workbook?.Names ?? []).entries()) {
    const value = readFormula(entry.Ref ?? '').trim();
    if (!entry.Name || /^(?:_xl.*|Print_(?:Area|Titles))$/i.test(entry.Name) || !value || value.includes('#REF!')) continue;
    const id = `xl-name-${index + 1}`;
    const localSheetId = entry.Sheet === undefined ? undefined : data.sheetOrder[entry.Sheet];
    names[id] = { id, name: entry.Name, formulaOrRefString: definedNameFormula(value), ...(localSheetId && { localSheetId }), ...((entry as { Hidden?: boolean }).Hidden && { hidden: true }) };
  }
  const notes: Record<string, Record<number, Record<number, Note>>> = {};
  for (const [index, sheetName] of book.SheetNames.entries()) {
    const sheetId = data.sheetOrder[index];
    for (const [address, cell] of Object.entries(book.Sheets[sheetName])) {
      if (address.startsWith('!') || !cell?.c?.length) continue;
      const { r: row, c: col } = xlsx.utils.decode_cell(address);
      const note = (cell.c as { t?: string }[]).map((comment) => comment.t ?? '').join('\n').normalize('NFC');
      if (note) ((notes[sheetId] ??= {})[row] ??= {})[col] = { id: `xl-note-${index + 1}-${address}`, row, col, note, width: 200, height: 100, show: false };
    }
  }
  const resources = [
    ...(Object.keys(names).length ? [{ name: 'SHEET_DEFINED_NAME_PLUGIN', data: JSON.stringify(names) }] : []),
    ...(Object.keys(notes).length ? [{ name: 'SHEET_NOTE_PLUGIN', data: JSON.stringify(notes) }] : []),
  ];
  if (resources.length) data.resources = [...(data.resources ?? []), ...resources];
}
