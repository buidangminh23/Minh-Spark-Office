import type { ParsingOptions, WorkBook } from 'xlsx';
import { openOfficeZip } from './openOfficeZip';
import { decodeTextFile } from './importTarget';
import { definedNameFormula } from './xlsxExtras';
import type { WorkbookData } from './sheetTypes';

type Engine = typeof import('xlsx');
type Note = { id: string; row: number; col: number; note: string; width: number; height: number; show: boolean };

const VIETNAMESE_TEXT = /[À-ỹ]/;
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ERROR_CODES: Record<string, number> = { '#NULL!': 0, '#DIV/0!': 7, '#VALUE!': 15, '#REF!': 23, '#NAME?': 29, '#NUM!': 36, '#N/A': 42 };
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

async function withoutOdsErrors(buffer: ArrayBuffer): Promise<{ buffer: ArrayBuffer; patched: boolean }> {
  const zip = await openOfficeZip(buffer);
  const content = await zip.file('content.xml')?.async('string');
  if (!content || !/\boffice:value-type="error"/.test(content)) return { buffer, patched: false };
  zip.file('content.xml', content.replace(/\boffice:value-type="error"/g, 'office:value-type="string"'));
  return { buffer: await zip.generateAsync({ type: 'arraybuffer' }), patched: true };
}

function restoreErrors(book: WorkBook) {
  for (const sheet of Object.values(book.Sheets)) {
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith('!') || cell?.t !== 's' || !Object.hasOwn(ERROR_CODES, String(cell.v))) continue;
      sheet[address] = { ...cell, t: 'e', w: String(cell.v), v: ERROR_CODES[String(cell.v)] };
    }
  }
}

export async function readWithSheetJs(xlsx: Engine, buffer: ArrayBuffer, extension: string, options: ParsingOptions): Promise<WorkBook> {
  try {
    if (extension === 'ods') {
      const source = await withoutOdsErrors(buffer);
      const book = xlsx.read(source.buffer, { ...options, type: 'array' });
      if (source.patched) restoreErrors(book);
      return book;
    }
    if (extension === 'xls') {
      await loadCodepages(xlsx);
      const bytes = new Uint8Array(buffer);
      const text = !OLE_SIGNATURE.every((byte, index) => bytes[index] === byte) && bytes[0] !== 9;
      if (text) return xlsx.read(decodeTextFile(bytes), { ...options, type: 'string' });
      return xlsx.read(buffer, { ...options, type: 'array', codepage: 1252 });
    }
    if (extension === 'xlsb') await loadCodepages(xlsx);
    return xlsx.read(buffer, { ...options, type: 'array' });
  } catch (error) {
    throw spreadsheetReadError(error, extension);
  }
}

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
