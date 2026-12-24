import JSZip from 'jszip';
import type { WorkbookData } from './sheetTypes';
import type { SheetHeaderFooter } from './storage';
import { decodeXmlEntities } from './miniXml';

const TOKENS: Record<string, string> = { P: '&[Page]', N: '&[Pages]', A: '&[Sheet]', F: '&[File]', D: '&[Date]', T: '&[Time]' };
const SECTIONS = { L: 'left', C: 'center', R: 'right' } as const;

export function parseHeaderText(text: string): SheetHeaderFooter {
  const bands: SheetHeaderFooter = { left: '', center: '', right: '' };
  let section: keyof SheetHeaderFooter = 'center';
  for (const [part, code] of text.matchAll(/&(?:"[^"]*"|K(?:[\dA-F]{6}|\d{2}[+-]\d{3})|\d+|([\s\S]))|[^&]+/gi)) {
    if (!part.startsWith('&')) bands[section] += part;
    else if (code === '&') bands[section] += '&';
    else if (code) {
      const key = code.toUpperCase();
      if (key in SECTIONS) section = SECTIONS[key as keyof typeof SECTIONS];
      else bands[section] += TOKENS[key] ?? '';
    }
  }
  return bands;
}

export async function readPageBands({ sourcePackage, sheetOrder }: WorkbookData): Promise<{ header?: SheetHeaderFooter; footer?: SheetHeaderFooter }> {
  const path = sourcePackage?.sheets[sheetOrder[0]];
  if (!sourcePackage || !path) return {};
  const zip = await JSZip.loadAsync(sourcePackage.archive, { base64: true });
  const xml = await zip.file(path)?.async('string') ?? '';
  const band = (name: string) => {
    const text = new RegExp(`<${name}\\b[^>]*>([^<]*)</${name}>`).exec(xml)?.[1];
    return text ? parseHeaderText(decodeXmlEntities(text)) : undefined;
  };
  const header = band('oddHeader');
  const footer = band('oddFooter');
  return { ...(header && { header }), ...(footer && { footer }) };
}
