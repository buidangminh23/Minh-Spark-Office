import { withConversionExtension } from './conversionAliases';
import { odfMime, odfTypes, officePackages, packageContentType } from './conversionPackages';
import { conversionSourceKind } from './conversionRegistry';
import { resolveExcelCompat } from './excelCompat';
import { decodeTextFile, isOleContainer } from './importTarget';
import { isMhtml, mhtmlToHtml } from './mhtmlDocument';
import { openOfficeZip } from './openOfficeZip';

export type ConversionSource = { file: File; markup?: 'html'; notice?: string };

const LEGACY_FAMILY: Record<string, 'doc' | 'xls' | 'ppt'> = { doc: 'doc', dot: 'doc', xls: 'xls', xlt: 'xls', ppt: 'ppt', pot: 'ppt', pps: 'ppt' };
const FLAT_ODF: Record<string, string> = { text: 'fodt', spreadsheet: 'fods', presentation: 'fodp' };
const MAX_SNIFFED_BYTES = 50 * 1024 * 1024;
const HTML_START = /<(?:!doctype\s+html|html|head|body|table)\b/i;
const TABLE_SHAPE = /[\t,;|\r\n]/;
const HTML_ENGINE_WINDOW = 1024;

const officeKeys = Object.keys(officePackages) as (keyof typeof officePackages)[];
const odfKeys = Object.keys(odfTypes) as (keyof typeof odfTypes)[];
const mismatch = (extension: string) => new Error('Nội dung tệp không khớp với định dạng ' + extension.toUpperCase() + '.');

async function zipExtension(buffer: ArrayBuffer, extension: string): Promise<string | undefined> {
  const zip = await openOfficeZip(buffer);
  if (zip.file('xl/workbook.bin')) return 'xlsb';
  const types = await zip.file('[Content_Types].xml')?.async('string') ?? '';
  const present = officeKeys.filter((key) => zip.file(officePackages[key][1]));
  if (present.length) return present.find((key) => key === extension) ?? present.find((key) => types.includes(packageContentType(key))) ?? present[0];
  const mimetype = await zip.file('mimetype')?.async('string');
  if (mimetype === 'application/epub+zip') return 'epub';
  return odfKeys.find((key) => mimetype === odfMime(key)) ?? (zip.file('Index/Document.iwa') && zip.file(/^Index\/Tables\//).length ? 'numbers' : undefined);
}

async function oleExtension(bytes: Uint8Array): Promise<'doc' | 'xls' | 'ppt' | undefined> {
  const { read } = await import('cfb');
  const names = new Set(read(bytes, { type: 'array' }).FileIndex.filter((entry) => entry.type === 2).map((entry) => entry.name.toLowerCase()));
  if (names.has('encryptedpackage')) return undefined;
  return names.has('worddocument') ? 'doc' : names.has('workbook') || names.has('book') ? 'xls' : names.has('powerpoint document') ? 'ppt' : undefined;
}

function markupExtension(text: string): string | undefined {
  const head = text.slice(0, 8192).trimStart();
  if (head.startsWith('{\\rtf')) return 'rtf';
  if (/<(?:\w+:)?Workbook\b/.test(head) && head.includes('urn:schemas-microsoft-com:office:spreadsheet')) return 'xml';
  const flat = /<office:document\b[^>]*office:mimetype="application\/vnd\.oasis\.opendocument\.(text|spreadsheet|presentation)"/.exec(head)?.[1];
  if (flat) return FLAT_ODF[flat];
  return HTML_START.test(head) || (head.startsWith('<') && /<table\b/i.test(text)) ? 'html' : undefined;
}

const plainSheetExtension = (text: string) => (/^ID;/.test(text) ? 'slk' : /^TABLE\r?\n/.test(text) ? 'dif' : text.includes('\t') ? 'tsv' : 'csv');

async function openedByDefaultPassword(bytes: Uint8Array): Promise<ArrayBuffer | undefined> {
  const { DEFAULT_EXCEL_PASSWORD, decryptOfficeFile, isEncryptedOffice } = await import('./officeCrypto');
  if (!isEncryptedOffice(bytes)) return undefined;
  const plain = await decryptOfficeFile(bytes, DEFAULT_EXCEL_PASSWORD).catch(() => undefined);
  return plain && ((plain[0] === 0x50 && plain[1] === 0x4b) || isOleContainer(plain)) ? plain.slice().buffer : undefined;
}

export async function resolveConversionSource(file: File): Promise<ConversionSource> {
  const extension = file.name.split('.').pop()!.toLowerCase();
  const kind = conversionSourceKind(file.name);
  if (!kind || kind === 'image' || file.size > MAX_SNIFFED_BYTES) return { file };
  const signature = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const zipped = signature[0] === 0x50 && signature[1] === 0x4b && signature[2] === 3 && signature[3] === 4;
  const legacy = LEGACY_FAMILY[extension];
  const packaged = Object.hasOwn(officePackages, extension) || Object.hasOwn(odfTypes, extension) || extension === 'xlsb';
  const renamed = (actual: string, content: BlobPart = file): ConversionSource => ({
    file: new File([content], withConversionExtension(file.name, actual), { lastModified: file.lastModified }),
    notice: `Nội dung tệp là ${actual.toUpperCase()} dù phần mở rộng là ${extension.toUpperCase()}. Tệp được chuyển theo nội dung thật.`,
  });
  if (zipped || isOleContainer(signature)) {
    const buffer = await file.arrayBuffer();
    const opened = zipped ? undefined : await openedByDefaultPassword(new Uint8Array(buffer));
    if (opened) return resolveConversionSource(new File([opened], file.name, { type: file.type, lastModified: file.lastModified }));
    const actual = zipped ? await zipExtension(buffer, extension) : await oleExtension(new Uint8Array(buffer));
    return !actual || actual === extension || (!zipped && legacy === actual) ? { file } : renamed(actual);
  }
  if (extension !== 'pdf' && new TextDecoder('latin1').decode(signature).startsWith('%PDF-')) return renamed('pdf');
  if (!legacy && !packaged) return { file };
  if (legacy === 'xls' && signature[0] === 9) return { file };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const archived = isMhtml(bytes);
  const text = archived ? mhtmlToHtml(bytes) : decodeTextFile(bytes);
  const actual = archived ? 'html' : markupExtension(text);
  if (actual === 'html') {
    const visible = text.slice(0, HTML_ENGINE_WINDOW).search(/<(?:html|table)\b/i) >= 0 ? text : `<html>${text}`;
    if (!legacy || legacy === 'ppt') return renamed('html', visible);
    if (legacy === 'xls') await resolveExcelCompat(withConversionExtension(file.name, 'xlshtml'), new TextEncoder().encode(visible));
    return { file: new File(['\uFEFF', visible], withConversionExtension(file.name, legacy), { lastModified: file.lastModified }), markup: 'html' };
  }
  if (actual) return renamed(actual);
  if (legacy !== 'xls' && legacy !== 'ppt') return { file };
  if (legacy === 'ppt' || text.includes('\0') || !TABLE_SHAPE.test(text.trim())) throw mismatch(extension);
  return renamed(plainSheetExtension(text.trimStart()));
}
