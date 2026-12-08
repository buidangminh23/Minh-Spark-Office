import { isImageFile } from './imageFormatNames';
import { decodeDelimitedBytes } from './delimitedTable';

export type ImportFormat = 'word' | 'text' | 'spreadsheet' | 'pdf' | 'presentation' | 'image';
export type ImportTarget = { format: ImportFormat; editor: 'doc' | 'sheet' | 'pdf' | 'slide' | 'image' };
export type ImportConversion = { source: string; target: 'docx' | 'pptx' };

const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const RTF_SIGNATURE = '{\\rtf';
const CONVERTED_FORMATS: Record<string, ImportConversion['target']> = { odt: 'docx', rtf: 'docx', epub: 'docx', odp: 'pptx', ppsx: 'pptx', potx: 'pptx' };
const LEGACY_FORMATS: Record<string, ImportConversion['target']> = { doc: 'docx', ppt: 'pptx' };

export function importTargetOf(fileName: string): ImportTarget | null {
  if (/\.(docx|doc|odt|rtf|epub)$/i.test(fileName)) return { format: 'word', editor: 'doc' };
  if (/\.(txt|md|markdown|html|htm)$/i.test(fileName)) return { format: 'text', editor: 'doc' };
  if (/\.(xlsx|xlsm|xlsb|xls|ods|csv|tsv)$/i.test(fileName)) return { format: 'spreadsheet', editor: 'sheet' };
  if (/\.pdf$/i.test(fileName)) return { format: 'pdf', editor: 'pdf' };
  if (/\.(pptx|ppt|ppsx|potx|odp)$/i.test(fileName)) return { format: 'presentation', editor: 'slide' };
  if (isImageFile(fileName)) return { format: 'image', editor: 'image' };
  return null;
}

export const isOleContainer = (bytes: Uint8Array) =>
  bytes.length > OLE_SIGNATURE.length && OLE_SIGNATURE.every((value, index) => bytes[index] === value);

const isRtf = (bytes: Uint8Array) => new TextDecoder().decode(bytes.subarray(0, 64)).trimStart().startsWith(RTF_SIGNATURE);

export function importConversionOf(fileName: string, bytes: Uint8Array): ImportConversion | null {
  const source = /\.([^.]+)$/.exec(fileName)?.[1].toLowerCase() ?? '';
  if (Object.hasOwn(LEGACY_FORMATS, source)) {
    if (isOleContainer(bytes)) return { source, target: LEGACY_FORMATS[source] };
    return source === 'doc' && isRtf(bytes) ? { source: 'rtf', target: 'docx' } : null;
  }
  return Object.hasOwn(CONVERTED_FORMATS, source) ? { source, target: CONVERTED_FORMATS[source] } : null;
}

export const decodeTextFile = (bytes: Uint8Array) =>
  decodeDelimitedBytes(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).text;
