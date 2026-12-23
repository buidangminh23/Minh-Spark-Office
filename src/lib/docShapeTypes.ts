import JSZip from 'jszip';
import { VML_PRESETS } from './docxDrawing';
import { flattenShapesForRtf } from './rtfShapes';

const DGG_INFO = 0x022a;
const FREE_FORM = 0xfff;
const [DGG_CONTAINER, DRAWING_CONTAINER, SHAPE, PROPERTIES] = [0xf000, 0xf002, 0xf00a, 0xf00b];
const [FIRST_GEOMETRY, LAST_GEOMETRY, FIRST_ADJUSTMENT] = [320, 343, 327];
const ARRAYS = new Set([325, 326, 337, 338, 341, 342, 343, 407]);
const NATIVE = new Map<string, number>([
  ...Object.entries(VML_PRESETS).map(([type, name]): [string, number] => [name, Number(type)]).reverse(),
  ['straightConnector1', 32],
]);
const SHAPE_NAME = 896;
const KEPT_NATIVE = new Set(['rect', 'line']);

export interface SourceShape {
  type: number;
  adjustment?: number;
  name?: string;
}

type Next = () => SourceShape | undefined;

const decodeText = (value: string) => value.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

export function sourceShapes(documentXml: string): (SourceShape | undefined)[] {
  const drawn = documentXml.replace(/<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g, '');
  const holders = [...drawn.matchAll(/<wp:(anchor|inline)\b([^>]*)>[\s\S]*?<\/wp:\1>/g)].map(([xml, , attributes]) => ({
    xml,
    behind: /\bbehindDoc="(?:1|true)"/.test(attributes),
    layer: Number(/\brelativeHeight="(\d+)"/.exec(attributes)?.[1]) || 0,
    name: xml.includes('<wpg:') ? '' : decodeText(/<wp:docPr\b[^>]*\bname="([^"]*)"/.exec(xml)?.[1] ?? ''),
  }));
  holders.sort((left, right) => Number(right.behind) - Number(left.behind) || left.layer - right.layer);
  const pieces = holders.flatMap(({ xml, name }) => [...xml.matchAll(/<wps:spPr\b[^>]*>[\s\S]*?<\/wps:spPr>/g)].map(([properties]) => ({ properties, title: name })));
  return pieces.flatMap(({ properties, title }) => {
    const name = /<a:prstGeom\b[^>]*\bprst="(\w+)"/.exec(properties)?.[1];
    if (name && KEPT_NATIVE.has(name)) return [];
    const type = NATIVE.get(name ?? '');
    const guides = [...properties.matchAll(/<a:gd\b[^>]*\bfmla="val (-?\d+)"/g)].map((match) => Number(match[1]));
    if (!type || (guides.length && name !== 'roundRect')) return [undefined];
    return [{ type, ...(title && { name: title }), ...(guides.length && { adjustment: Math.round((guides[0] * 21600) / 100000) }) }];
  });
}

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function join(parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    result.set(part, at);
    at += part.length;
  }
  return result;
}

function record(version: number, instance: number, type: number, body: Uint8Array): Uint8Array {
  const header = new Uint8Array(8);
  const view = viewOf(header);
  view.setUint16(0, version | (instance << 4), true);
  view.setUint16(2, type, true);
  view.setUint32(4, body.length, true);
  return join([header, body]);
}

function records(bytes: Uint8Array) {
  const view = viewOf(bytes);
  const list: { version: number; instance: number; type: number; body: Uint8Array; end: number }[] = [];
  for (let at = 0; at + 8 <= bytes.length;) {
    const head = view.getUint16(at, true);
    const end = at + 8 + view.getUint32(at + 4, true);
    if (end > bytes.length) throw new Error('Drawing record is damaged');
    list.push({ version: head & 15, instance: head >> 4, type: view.getUint16(at + 2, true), body: bytes.subarray(at + 8, end), end });
    at = end;
  }
  return list;
}

function propertyList(body: Uint8Array, count: number) {
  const view = viewOf(body);
  let extra = count * 6;
  return Array.from({ length: count }, (_, index) => {
    const code = view.getUint16(index * 6, true);
    let size = code & 0x8000 ? view.getUint32(index * 6 + 2, true) : 0;
    if (size && ARRAYS.has(code & 0x3fff) && extra + 6 <= body.length) {
      const item = view.getInt16(extra + 4, true);
      if (view.getUint16(extra, true) * (item < 0 ? -item >> 2 : item) === size) size += 6;
    }
    const data = body.subarray(extra, extra + size);
    if (data.length !== size) throw new Error('Drawing properties are damaged');
    extra += size;
    return { id: code & 0x3fff, entry: body.subarray(index * 6, index * 6 + 6), data };
  });
}

const shapeName = (body: Uint8Array, count: number) => {
  const data = propertyList(body, count).find((item) => item.id === SHAPE_NAME)?.data;
  return data ? new TextDecoder('utf-16le').decode(data).replace(/\0+$/, '') : '';
};

function plainProperties(body: Uint8Array, count: number, adjustment: number | undefined): Uint8Array {
  const [entries, extras]: [Uint8Array[], Uint8Array[]] = [[], []];
  let placed = adjustment === undefined;
  const adjust = () => {
    const entry = new Uint8Array(6);
    viewOf(entry).setUint16(0, FIRST_ADJUSTMENT, true);
    viewOf(entry).setInt32(2, adjustment ?? 0, true);
    entries.push(entry);
    placed = true;
  };
  for (const { id, entry, data } of propertyList(body, count)) {
    if (id >= FIRST_GEOMETRY && id <= LAST_GEOMETRY) continue;
    if (!placed && id > LAST_GEOMETRY) adjust();
    entries.push(entry);
    extras.push(data);
  }
  if (!placed) adjust();
  return record(3, entries.length, PROPERTIES, join([...entries, ...extras]));
}

const countFreeForms = (bytes: Uint8Array): number => records(bytes).reduce((total, item) => {
  if (item.version === 15) return total + countFreeForms(item.body);
  return total + (item.type === SHAPE && item.instance === FREE_FORM ? 1 : 0);
}, 0);

function rewrite(bytes: Uint8Array, next: Next): Uint8Array {
  let shape: SourceShape | undefined;
  const items = records(bytes);
  return join(items.map((item) => {
    if (item.version === 15) return record(15, item.instance, item.type, rewrite(item.body, next));
    if (item.type === SHAPE) {
      shape = item.instance === FREE_FORM ? next() : undefined;
      const properties = items.find((other) => other.type === PROPERTIES);
      const drawnName = shape?.name && properties ? shapeName(properties.body, properties.instance) : '';
      if (drawnName && drawnName !== shape?.name) throw new Error('Shapes are in another order');
      return record(item.version, shape?.type ?? item.instance, SHAPE, item.body);
    }
    if (item.type === PROPERTIES && shape) return plainProperties(item.body, item.instance, shape.adjustment);
    return record(item.version, item.instance, item.type, item.body);
  }));
}

export function nativeShapeDrawings(drawings: Uint8Array, shapes: (SourceShape | undefined)[]): Uint8Array | undefined {
  const head = records(drawings.subarray(0, 8 + viewOf(drawings).getUint32(4, true)))[0];
  if (head?.type !== DGG_CONTAINER || drawings[head.end] !== 0) return undefined;
  const start = head.end + 1;
  const end = start + 8 + viewOf(drawings).getUint32(start + 4, true);
  const main = drawings.subarray(start, end);
  if (viewOf(main).getUint16(2, true) !== DRAWING_CONTAINER || countFreeForms(main) !== shapes.length) return undefined;
  let index = 0;
  return join([drawings.subarray(0, start), rewrite(main, () => shapes[index++]), drawings.subarray(end)]);
}

export function withWrittenVml(xml: string): string {
  return xml.replace(/<mc:AlternateContent\b[^>]*>(?:(?!<mc:AlternateContent\b)[\s\S])*?<\/mc:AlternateContent>/g, (block) => {
    const written = /<mc:Fallback\b[^>]*>([\s\S]*)<\/mc:Fallback>/.exec(block)?.[1];
    const name = /<a:prstGeom\b[^>]*\bprst="(\w+)"/.exec(block)?.[1];
    if (!written?.includes('<w:pict') || block.includes('<wpg:') || block.includes('<w:txbxContent') || (name && KEPT_NATIVE.has(name))) return block;
    return written;
  });
}

export async function useWrittenVml(bytes: Uint8Array): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(bytes);
  let changed = await flattenShapesForRtf(zip);
  for (const path of Object.keys(zip.files).filter((name) => /^word\/(?:document|header\d*|footer\d*)\.xml$/.test(name))) {
    const xml = await zip.file(path)!.async('string');
    const written = withWrittenVml(xml);
    if (written === xml) continue;
    zip.file(path, written);
    changed = true;
  }
  return changed ? zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) : bytes;
}

export function nativeRtfShapes(rtf: string, shapes: (SourceShape | undefined)[]): string {
  const types = new Map(shapes.flatMap((shape) => (shape?.name && shape.adjustment === undefined ? [[shape.name, shape.type] as const] : [])));
  return rtf.split(/(?=\{\\shp\{)/).map((part) => {
    const head = /^\{\\shp\{\\\*\\shpinst(?:\\[a-z]+-?\d*)+/.exec(part)?.[0];
    if (!head) return part;
    const placed = head.includes('\\shpwr') ? part : `${head}\\shpwr3${part.slice(head.length)}`;
    const type = types.get(/\{\\sn wzName\}\{\\sv ([^{}\\]*)\}/.exec(placed)?.[1] ?? '');
    if (!type || !placed.includes('{\\sn shapeType}{\\sv 0}')) return placed;
    return placed.replace('{\\sn shapeType}{\\sv 0}', `{\\sn shapeType}{\\sv ${type}}`)
      .replace(/\{\\sp\{\\sn (?:pVerticies|pSegmentInfo|shapePath|geo(?:Left|Top|Right|Bottom))\}\{\\sv [^{}]*\}\}/g, '');
  }).join('');
}

export async function keepNativeRtfShapes(bytes: Uint8Array<ArrayBuffer>, source: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const documentXml = await (await JSZip.loadAsync(source)).file('word/document.xml')?.async('string');
  let rtf = '';
  for (let at = 0; at < bytes.length; at += 0x8000) rtf += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  const written = nativeRtfShapes(rtf, sourceShapes(documentXml ?? ''));
  return written === rtf ? bytes : Uint8Array.from(written, (letter) => letter.charCodeAt(0));
}

export async function keepNativeDocShapes(bytes: Uint8Array<ArrayBuffer>, source: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const documentXml = await (await JSZip.loadAsync(source)).file('word/document.xml')?.async('string');
  const shapes = sourceShapes(documentXml ?? '');
  if (!shapes.some(Boolean)) return bytes;
  const { read, find, write } = await import('cfb');
  const file = read(bytes, { type: 'array' });
  const text = find(file, '/WordDocument');
  if (!text) return bytes;
  const fib = Uint8Array.from(text.content);
  const view = viewOf(fib);
  const table = find(file, view.getUint16(10, true) & 0x0200 ? '/1Table' : '/0Table');
  const [at, size] = [view.getUint32(DGG_INFO, true), view.getUint32(DGG_INFO + 4, true)];
  if (!table || !size) return bytes;
  const content = Uint8Array.from(table.content);
  const drawings = nativeShapeDrawings(content.slice(at, at + size), shapes);
  if (!drawings || drawings.length > size) return bytes;
  content.fill(0, at, at + size);
  content.set(drawings, at);
  view.setUint32(DGG_INFO + 4, drawings.length, true);
  table.content = content;
  text.content = fib;
  return Uint8Array.from(write(file, { type: 'array', fileType: 'cfb' }));
}
