export type WordXmlKind = 'flat-opc' | 'word-2003';

export const WORD_2003_MESSAGE = 'Tệp Word XML 2003 (WordprocessingML) chưa mở trực tiếp được. Hãy mở bằng Word, lưu thành .docx rồi mở lại.';

const decode = (bytes: Uint8Array) => new TextDecoder('utf-8').decode(bytes);

export function detectWordXml(bytes: Uint8Array): WordXmlKind | null {
  if (bytes.length < 40 || bytes[0] === 0x50 || bytes[0] === 0xd0) return null;
  const text = decode(bytes);
  const head = text.slice(0, 4096);
  if (/<w:wordDocument[\s>]/.test(head) || /<(?:\w+:)?wordDocument[^>]+schemas\.microsoft\.com\/office\/word\/2003\/wordml/.test(head)) return 'word-2003';
  if (/<pkg:package[\s>]/.test(head) && /pkg:name\s*=\s*["']\/word\/document\.xml["']/.test(text)) return 'flat-opc';
  return null;
}

const attribute = (tag: string, name: string) => new RegExp(`${name}\\s*=\\s*"([^"]*)"|${name}\\s*=\\s*'([^']*)'`).exec(tag);
const unescape = (value: string) => value.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export async function flatOpcToDocx(bytes: Uint8Array): Promise<Uint8Array> {
  const text = decode(bytes);
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const overrides: string[] = [];
  const defaults = new Map<string, string>();
  let parts = 0;
  for (const match of text.matchAll(/<pkg:part\b([^>]*)>([\s\S]*?)<\/pkg:part>/g)) {
    const name = attribute(match[1], 'pkg:name');
    const type = attribute(match[1], 'pkg:contentType');
    const path = unescape(name?.[1] ?? name?.[2] ?? '').replace(/^\/+/, '');
    if (!path || path.includes('..')) continue;
    const contentType = unescape(type?.[1] ?? type?.[2] ?? '');
    const xml = /<pkg:xmlData[^>]*>([\s\S]*?)<\/pkg:xmlData>/.exec(match[2]);
    const binary = /<pkg:binaryData[^>]*>([\s\S]*?)<\/pkg:binaryData>/.exec(match[2]);
    if (xml) zip.file(path, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${xml[1].trim()}`);
    else if (binary) zip.file(path, binary[1].replace(/\s+/g, ''), { base64: true });
    else continue;
    parts += 1;
    if (path.endsWith('.rels')) defaults.set('rels', contentType);
    else overrides.push(`<Override PartName="/${escapeAttribute(path)}" ContentType="${escapeAttribute(contentType)}"/>`);
  }
  if (!zip.file('word/document.xml')) throw new Error('Tệp XML không chứa tài liệu Word hợp lệ.');
  const rels = defaults.get('rels') ?? 'application/vnd.openxmlformats-package.relationships+xml';
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="${escapeAttribute(rels)}"/><Default Extension="xml" ContentType="application/xml"/>${overrides.join('')}</Types>`);
  if (!parts) throw new Error('Tệp XML không chứa tài liệu Word hợp lệ.');
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
