import { conversionSourceKind } from './conversionRegistry';
import { conversionAliases, withConversionExtension } from './conversionAliases';
import { excelCompatExtension, excelCompatName } from './excelCompatFormats';
import { decodeDelimitedBytes } from './delimitedTable';

export type ImportFormat = 'word' | 'text' | 'spreadsheet' | 'pdf' | 'presentation' | 'image';
export type ImportTarget = { format: ImportFormat; editor: 'doc' | 'sheet' | 'pdf' | 'slide' | 'image' };
export type ImportConversion = { source: string; target: 'docx' | 'pptx' | 'xlsx' | 'xlsm' | 'html' };

const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const RTF_SIGNATURE = '{\\rtf';
const LEGACY_FORMATS: Record<string, ImportConversion['target']> = { doc: 'docx', ppt: 'pptx' };

export function importTargetOf(fileName: string): ImportTarget | null {
  const editor = conversionSourceKind(fileName);
  switch (editor) {
    case 'doc': return { format: /\.(txt|md|markdown|html?|xhtml|xht)$/i.test(fileName) ? 'text' : 'word', editor };
    case 'sheet': return { format: 'spreadsheet', editor };
    case 'slide': return { format: 'presentation', editor };
    case 'pdf': return { format: 'pdf', editor };
    case 'image': return { format: 'image', editor };
    default: return null;
  }
}

export const isOleContainer = (bytes: Uint8Array) =>
  bytes.length > OLE_SIGNATURE.length && OLE_SIGNATURE.every((value, index) => bytes[index] === value);

const isRtf = (bytes: Uint8Array) => new TextDecoder().decode(bytes.subarray(0, 64)).trimStart().startsWith(RTF_SIGNATURE);

export function importConversionOf(fileName: string, bytes: Uint8Array): ImportConversion | null {
  if (excelCompatExtension(fileName)) return null;
  const extension = /\.([^.]+)$/.exec(fileName)?.[1].toLowerCase() ?? '';
  const source = Object.hasOwn(conversionAliases, extension) ? conversionAliases[extension] : extension;
  if (Object.hasOwn(LEGACY_FORMATS, source)) {
    if (isOleContainer(bytes)) return { source, target: LEGACY_FORMATS[source] };
    return source === 'doc' && isRtf(bytes) ? { source: 'rtf', target: 'docx' } : null;
  }
  switch (importTargetOf(fileName)?.format) {
    case 'word': return ['docx', 'docm', 'dotm'].includes(source) ? null : { source, target: 'docx' };
    case 'presentation': return ['pptx', 'pptm', 'ppsm', 'potm'].includes(source) ? null : { source, target: 'pptx' };
    case 'text': return source === 'xhtml' ? { source, target: 'html' } : null;
    case 'spreadsheet':
      if (['xlsx', 'xlsm', 'xlsb', 'xls', 'ods', 'csv', 'tsv'].includes(source)) return null;
      return { source, target: source === 'xltm' ? 'xlsm' : 'xlsx' };
    default: return null;
  }
}

export function importReaderName(fileName: string, conversion: ImportConversion | null) {
  if (conversion) return withConversionExtension(fileName, conversion.target);
  return /\.tab$/i.test(fileName) ? withConversionExtension(fileName, 'tsv') : excelCompatName(fileName);
}

function declaredCharset(bytes: Uint8Array): string | null {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  const label = /<meta[^>]+charset\s*=\s*["']?\s*([\w:.-]+)/i.exec(head)?.[1] ?? /<\?xml[^>]*\bencoding\s*=\s*["']\s*([\w:.-]+)/i.exec(head)?.[1];
  if (!label || /^(utf-?16|utf-?32|ucs-?[24])/i.test(label) || /^utf-?8$/i.test(label)) return null;
  try {
    return new TextDecoder(label).encoding;
  } catch {
    return null;
  }
}

export function decodeTextFile(bytes: Uint8Array): string {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const decoded = decodeDelimitedBytes(buffer);
  if (decoded.encoding !== 'Windows-1258') return decoded.text;
  const charset = declaredCharset(bytes);
  return charset ? new TextDecoder(charset).decode(bytes) : decoded.text;
}
