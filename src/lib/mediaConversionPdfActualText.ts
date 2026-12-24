import type { PDFDocumentProxy, PDFPageProxy, TextItem, TextMarkedContent } from 'pdfjs-dist/types/src/display/api';
import type { PDFContext, PDFDict, PDFDocument, PDFObject } from 'pdf-lib';

type Marker = { tag: string; text: string | null };
type PdfLib = typeof import('pdf-lib');

const MAX_FORM_DEPTH = 12;
const MAX_MARKERS = 200_000;
const DELIMITER = /[\s()<>[\]{}/%]/;
const IMAGE_END = /EI(?=$|[ \r\n](?:[\0\r\n -\x7f]{15}|[\0\r\n -\x7f]*$))/g;
const documents = new WeakMap<PDFDocumentProxy, Promise<PDFDocument | null>>();

export function latin1(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  return parts.join('');
}

function tokenEnd(source: string, start: number): number {
  const first = source[start];
  if (first === '(') {
    let depth = 0;
    for (let i = start; i < source.length; i += 1) {
      if (source[i] === '\\') i += 1;
      else if (source[i] === '(') depth += 1;
      else if (source[i] === ')' && !(depth -= 1)) return i + 1;
    }
    return source.length;
  }
  if (first === '%') { const end = source.slice(start).search(/[\r\n]/); return end < 0 ? source.length : start + end; }
  if (first === '<' && source[start + 1] !== '<') { const end = source.indexOf('>', start); return end < 0 ? source.length : end + 1; }
  if (source.startsWith('<<', start) || source.startsWith('>>', start)) return start + 2;
  if (first !== '/' && DELIMITER.test(first)) return start + 1;
  let end = start + 1;
  while (end < source.length && !DELIMITER.test(source[end])) end += 1;
  return end;
}

function inlineImageEnd(source: string, start: number): number {
  let at = start;
  while (at < source.length) {
    if (/\s/.test(source[at])) { at += 1; continue; }
    const end = tokenEnd(source, at);
    if (source.slice(at, end) === 'ID') {
      IMAGE_END.lastIndex = end + 1;
      const close = IMAGE_END.exec(source);
      return close ? close.index + 2 : -1;
    }
    at = end;
  }
  return -1;
}

export function graphicsStateBalance(source: string): { extraRestores: number[]; openSaves: number } {
  const extraRestores: number[] = [];
  let openSaves = 0;
  let nesting = 0;
  for (let at = 0; at < source.length;) {
    if (/\s/.test(source[at])) { at += 1; continue; }
    const start = at;
    const token = source.slice(start, at = tokenEnd(source, start));
    if (token === '<<' || token === '[') nesting += 1;
    else if (token === '>>' || token === ']') nesting = Math.max(0, nesting - 1);
    else if (nesting) continue;
    else if (token === 'BI') {
      at = inlineImageEnd(source, at);
      if (at < 0) break;
    } else if (token === 'q') openSaves += 1;
    else if (token === 'Q' && openSaves) openSaves -= 1;
    else if (token === 'Q') extraRestores.push(start);
  }
  return { extraRestores, openSaves };
}

const decodedName = (name: string) => name.replace(/#([\da-f]{2})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)));

export function contentMarkers(lib: PdfLib, context: PDFContext, source: string, resources: PDFDict | undefined, depth = 0): Marker[] {
  const markers: Marker[] = [];
  const category = (name: string) => { const value = resources?.lookup(lib.PDFName.of(name)); return value instanceof lib.PDFDict ? value : undefined; };
  let operands: { start: number; text: string }[] = [];
  let nesting = 0;
  for (let at = 0; at < source.length;) {
    if (/\s/.test(source[at])) { at += 1; continue; }
    const end = tokenEnd(source, at);
    const token = source.slice(at, end);
    if (token[0] === '%') { at = end; continue; }
    if (token === '<<' || token === '[') { if (!nesting) operands.push({ start: at, text: token }); nesting += 1; at = end; continue; }
    if (token === '>>' || token === ']') {
      nesting = Math.max(0, nesting - 1);
      const last = operands.at(-1);
      if (!nesting && last) last.text = source.slice(last.start, end);
      at = end;
      continue;
    }
    if (nesting) { at = end; continue; }
    if (/^[/(<+\-.\d]/.test(token)) { operands.push({ start: at, text: token }); at = end; continue; }
    at = end;
    if (token === 'BI') {
      const close = inlineImageEnd(source, end);
      if (close < 0) return markers;
      at = close;
    } else if (token === 'BMC' || token === 'BDC') {
      const tag = decodedName(operands.at(token === 'BMC' ? -1 : -2)?.text.slice(1) ?? '');
      markers.push({ tag, text: token === 'BDC' ? actualText(lib, context, operands.at(-1)?.text ?? '', category('Properties')) : null });
    } else if (token === 'Do' && depth < MAX_FORM_DEPTH) {
      const name = operands.at(-1)?.text.slice(1) ?? '';
      const form = category('XObject')?.lookup(lib.PDFName.of(name));
      if (form instanceof lib.PDFRawStream && form.dict.get(lib.PDFName.of('Subtype')) === lib.PDFName.of('Form')) {
        const own = form.dict.lookup(lib.PDFName.of('Resources'));
        markers.push(...contentMarkers(lib, context, latin1(lib.decodePDFRawStream(form).decode()), own instanceof lib.PDFDict ? own : resources, depth + 1));
      }
    }
    if (markers.length > MAX_MARKERS) return markers;
    operands = [];
  }
  return markers;
}

function actualText(lib: PdfLib, context: PDFContext, operand: string, properties: PDFDict | undefined): string | null {
  let value: PDFObject | undefined;
  if (operand.startsWith('<<')) {
    if (!operand.includes('/ActualText')) return null;
    value = lib.PDFObjectParser.forBytes(Uint8Array.from(operand, (character) => character.charCodeAt(0)), context).parseObject();
  } else value = properties?.lookup(lib.PDFName.of(operand.slice(1)));
  const text = value instanceof lib.PDFDict ? value.lookup(lib.PDFName.of('ActualText')) : undefined;
  if (!(text instanceof lib.PDFString || text instanceof lib.PDFHexString)) return null;
  const bytes = text.asBytes();
  return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? new TextDecoder().decode(bytes) : text.decodeText();
}

async function loadStructure(lib: PdfLib, doc: PDFDocumentProxy): Promise<PDFDocument> {
  const load = (bytes: Uint8Array) => lib.PDFDocument.load(bytes, { updateMetadata: false });
  try { return await load(await doc.getData()); }
  catch (error) {
    if (!(error instanceof Error) || !/encrypt/i.test(error.message)) throw error;
    const blank = await lib.PDFDocument.create();
    blank.addPage();
    const readable = await doc.extractPages([{ document: null }, { document: await blank.save() }]);
    if (!readable) throw error;
    return load(readable);
  }
}

async function readMarkers(doc: PDFDocumentProxy, number: number): Promise<Marker[]> {
  const lib = await import('pdf-lib');
  let loading = documents.get(doc);
  if (!loading) documents.set(doc, loading = loadStructure(lib, doc).catch(() => null));
  const pdf = await loading;
  if (!pdf) return [];
  const { node } = pdf.getPage(number - 1);
  const contents = node.Contents();
  const streams = contents instanceof lib.PDFArray ? contents.asArray().map((entry) => pdf.context.lookup(entry)) : [contents];
  const source = streams.map((stream) => stream instanceof lib.PDFRawStream ? latin1(lib.decodePDFRawStream(stream).decode()) : '').join('\n');
  return contentMarkers(lib, pdf.context, source, node.Resources());
}

const offsetAlong = (item: TextItem, origin: TextItem) => {
  const [a, b] = origin.transform;
  return ((item.transform[4] - origin.transform[4]) * a + (item.transform[5] - origin.transform[5]) * b) / (Math.hypot(a, b) || 1);
};

function replaced(items: TextItem[], text: string, following: TextItem | TextMarkedContent | undefined): TextItem | null {
  const first = items.findIndex((item) => item.str.trim());
  if (first < 0) return null;
  const visible = items[first];
  const painted = items.slice(first);
  const [a, b] = visible.transform;
  const scale = Math.hypot(a, b) || 1;
  let start = Math.min(...painted.map((item) => offsetAlong(item, visible)));
  let end = Math.max(...painted.map((item) => offsetAlong(item, visible) + item.width));
  if (following && 'str' in following && !following.str.trim() && offsetAlong(following, visible) <= end && offsetAlong(following, visible) >= -scale) {
    start = Math.min(start, offsetAlong(following, visible));
    end = Math.max(end, offsetAlong(following, visible) + following.width);
  }
  const transform = [...visible.transform];
  transform[4] += a / scale * start;
  transform[5] += b / scale * start;
  return { ...visible, transform, width: end - start, str: `${/^\s/u.test(visible.str) ? ' ' : ''}${text.normalize('NFC')}` };
}

export async function itemsWithActualText(doc: PDFDocumentProxy, page: PDFPageProxy, items: (TextItem | TextMarkedContent)[]): Promise<TextItem[]> {
  const plain = items.filter((item): item is TextItem => 'str' in item);
  const opening = (item: TextItem | TextMarkedContent): item is TextMarkedContent => 'type' in item && item.type !== 'endMarkedContent';
  const tags = items.filter(opening).map((item) => (item as TextMarkedContent & { tag?: string }).tag ?? '');
  if (!tags.includes('Span')) return plain;
  const markers = await readMarkers(doc, page.pageNumber).catch(() => []);
  if (markers.length !== tags.length || markers.some((marker, index) => marker.tag !== tags[index]) || !markers.some((marker) => marker.text)) return plain;
  const output: TextItem[] = [];
  const open: boolean[] = [];
  let next = 0;
  let active: { text: string; items: TextItem[]; depth: number } | null = null;
  for (const [index, item] of items.entries()) {
    if ('str' in item) (active?.items ?? output).push(item);
    else if (opening(item)) {
      const { text } = markers[next++];
      open.push(true);
      if (!active && text?.replace(/[\s\u00ad]/gu, '')) active = { text, items: [], depth: open.length };
    } else {
      if (active && open.length === active.depth) {
        const merged = replaced(active.items, active.text, items[index + 1]);
        output.push(...(merged ? [merged] : active.items));
        active = null;
      }
      open.pop();
    }
  }
  if (active) output.push(...active.items);
  return output;
}
