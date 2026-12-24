import { PDFName, PDFRawStream, PDFStream, decodePDFRawStream, type PDFDocument } from 'pdf-lib';

export type XmpChanges = { title?: string; author?: string; subject?: string; keywords?: string };

const NAMESPACES = { dc: 'http://purl.org/dc/elements/1.1/', pdf: 'http://ns.adobe.com/pdf/1.3/', xmp: 'http://ns.adobe.com/xap/1.0/' };
type Prefix = keyof typeof NAMESPACES;

const escapeXml = (text: string) => text.replace(/[^\P{Cc}\t\n\r]/gu, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function withoutProperty(xml: string, prefix: Prefix, property: string): string {
  const prefixes = new Set([prefix, ...[...xml.matchAll(/xmlns:([\w.-]+)\s*=\s*["']([^"']*)["']/g)].filter(([, , uri]) => uri === NAMESPACES[prefix]).map(([, used]) => used)]);
  return [...prefixes].reduce((text, used) => {
    const tag = `${used}:${property}`.replace(/[.-]/g, '\\$&');
    return text
      .replace(new RegExp(`<${tag}(?:\\s[^>]*)?/>|<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}\\s*>`, 'g'), '')
      .replace(new RegExp(`\\s${tag}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'g'), '');
  }, xml);
}

export function updatedXmp(xml: string, changes: XmpChanges, modified: Date): string | null {
  const end = /<\/([\w.-]+):RDF\s*>/.exec(xml);
  if (!end) return null;
  const rdf = end[1];
  const list = (container: string, text: string) => `<rdf:${container}><rdf:li${container === 'Alt' ? ' xml:lang="x-default"' : ''}>${escapeXml(text)}</rdf:li></rdf:${container}>`;
  const properties: [Prefix, string, string | undefined, (text: string) => string][] = [
    ['dc', 'title', changes.title, (text) => list('Alt', text)],
    ['dc', 'creator', changes.author, (text) => list('Seq', text)],
    ['dc', 'description', changes.subject, (text) => list('Alt', text)],
    ['pdf', 'Keywords', changes.keywords, escapeXml],
    ['xmp', 'ModifyDate', modified.toISOString(), escapeXml],
    ['xmp', 'MetadataDate', modified.toISOString(), escapeXml],
  ];
  let text = xml;
  let added = '';
  for (const [prefix, property, value, write] of properties) {
    if (value === undefined) continue;
    text = withoutProperty(text, prefix, property);
    if (value) added += `<${prefix}:${property}>${write(value)}</${prefix}:${property}>`;
  }
  if (changes.keywords !== undefined) {
    text = withoutProperty(text, 'dc', 'subject');
    const words = changes.keywords.split(/[,;]/).map((word) => word.trim()).filter(Boolean);
    if (words.length) added += `<dc:subject><rdf:Bag>${words.map((word) => `<rdf:li>${escapeXml(word)}</rdf:li>`).join('')}</rdf:Bag></dc:subject>`;
  }
  const about = new RegExp(`<${rdf}:Description\\b[^>]*?\\s${rdf}:about\\s*=\\s*("[^"]*"|'[^']*')`).exec(text)?.[1] ?? '""';
  const spaces = Object.entries({ rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#', ...NAMESPACES }).map(([prefix, uri]) => ` xmlns:${prefix}="${uri}"`).join('');
  const at = text.lastIndexOf(`</${rdf}:RDF`);
  return `${text.slice(0, at)}<rdf:Description rdf:about=${about}${spaces}>${added}</rdf:Description>${text.slice(at)}`;
}

function decodeXml(bytes: Uint8Array): string {
  const [first, second] = bytes;
  const encoding = first === 0xfe && second === 0xff || first === 0 && second === 0x3c ? 'utf-16be' : first === 0xff && second === 0xfe || first === 0x3c && second === 0 ? 'utf-16le' : 'utf-8';
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

export function writeXmp(doc: PDFDocument, changes: XmpChanges, modified: Date) {
  const key = PDFName.of('Metadata');
  const stream = doc.catalog.lookup(key);
  if (!(stream instanceof PDFStream)) return;
  let xml: string | null = null;
  try {
    if (stream instanceof PDFRawStream) xml = updatedXmp(decodeXml(decodePDFRawStream(stream).decode()), changes, modified);
  } catch { xml = null; }
  if (xml === null) doc.catalog.delete(key);
  else doc.catalog.set(key, doc.context.register(doc.context.stream(new TextEncoder().encode(xml), { Type: 'Metadata', Subtype: 'XML' })));
}
