import type { WorkBook } from 'xlsx';
import { openOfficeZip } from './openOfficeZip';

type Flag = { value: boolean; formula: boolean };
type Flags = Map<string, Map<string, Flag>>;

const SOURCES = /^xl(?:s|t|sb|sx|sm|tx|tm)$/;

function flagsOf(book: WorkBook): Flags {
  const flags: Flags = new Map();
  for (const [name, sheet] of Object.entries(book.Sheets)) {
    const own = new Map<string, Flag>();
    for (const [address, cell] of Object.entries(sheet)) if (!address.startsWith('!') && cell?.t === 'b') own.set(address, { value: Boolean(cell.v), formula: Boolean(cell.f ?? cell.F) });
    if (own.size) flags.set(name, own);
  }
  return flags;
}

export function flaggedSheetXml(xml: string, flags: ReadonlyMap<string, Flag>): string {
  return xml.replace(/<c\b([^>]*[^/>])>(.*?)<\/c>/gs, (whole, attributes: string, content: string) => {
    const flag = flags.get(/\br="([^"]+)"/.exec(attributes)?.[1] ?? '');
    if (!flag) return whole;
    const kept = flag.formula ? content : content.replace(/<f\b[^>]*?(?:\/>|>.*?<\/f>)/s, '');
    return `<c${attributes.replace(/\s+t="[^"]*"/, '')} t="b">${kept.replace(/<v>.*?<\/v>/s, `<v>${Number(flag.value)}</v>`)}</c>`;
  });
}

export function flaggedOdsXml(xml: string, flags: Flags, address: (cell: { r: number; c: number }) => string): string {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  const children = (element: Element) => Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
  const repeated = (element: Element, name: string) => Number(element.getAttribute(`table:number-${name}-repeated`) || 1);
  for (const table of Array.from(document.getElementsByTagName('table:table'))) {
    const own = flags.get(table.getAttribute('table:name') ?? '');
    if (!own) continue;
    let r = 0;
    const visit = (parent: Element) => {
      for (const node of children(parent)) {
        if (node.tagName !== 'table:table-row') {
          if (/^table:table-(?:header-rows|rows|row-group)$/.test(node.tagName)) visit(node);
          continue;
        }
        let c = 0;
        for (const cell of children(node).filter(({ tagName }) => /^table:(?:covered-)?table-cell$/.test(tagName))) {
          const flag = own.get(address({ r, c }));
          c += repeated(cell, 'columns');
          if (!flag) continue;
          if (!flag.formula) cell.removeAttribute('table:formula');
          cell.removeAttribute('office:value');
          cell.setAttribute('office:value-type', 'boolean');
          cell.setAttribute('office:boolean-value', String(flag.value));
          if (cell.hasAttribute('calcext:value-type')) cell.setAttribute('calcext:value-type', 'boolean');
          const text = children(cell).find(({ tagName }) => tagName === 'text:p');
          if (text) text.textContent = flag.value ? 'TRUE' : 'FALSE';
        }
        r += repeated(node, 'rows');
      }
    };
    visit(table);
  }
  return new XMLSerializer().serializeToString(document);
}

export async function carrySourceBooleans(bytes: Uint8Array<ArrayBuffer>, format: string, source: Uint8Array, extension: string): Promise<Uint8Array<ArrayBuffer>> {
  if (!SOURCES.test(extension) || !['xlsx', 'ods', 'fods'].includes(format)) return bytes;
  try {
    const [xlsx, { readWithSheetJs }] = await Promise.all([import('xlsx'), import('./sheetJsReader')]);
    const book = await readWithSheetJs(xlsx, Uint8Array.from(source).buffer, extension === 'xlt' ? 'xls' : extension, { cellText: false });
    const flags = flagsOf(book);
    if (!flags.size) return bytes;
    if (format === 'fods') return new TextEncoder().encode(flaggedOdsXml(new TextDecoder().decode(bytes), flags, xlsx.utils.encode_cell));
    const zip = await openOfficeZip(Uint8Array.from(bytes).buffer);
    if (format === 'ods') zip.file('content.xml', flaggedOdsXml(await zip.file('content.xml')!.async('string'), flags, xlsx.utils.encode_cell));
    else {
      const paths = await (await import('./xlsmPackage')).worksheetPaths(zip);
      if (paths.length !== book.SheetNames.length) return bytes;
      for (const [index, name] of book.SheetNames.entries()) {
        const own = flags.get(name);
        const entry = own && zip.file(paths[index]);
        if (own && entry) zip.file(paths[index], flaggedSheetXml(await entry.async('string'), own));
      }
    }
    return await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) as Uint8Array<ArrayBuffer>;
  } catch (error) {
    console.warn('Logical values could not be carried over from the source workbook:', error);
    return bytes;
  }
}
