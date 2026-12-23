import type JSZip from 'jszip';
import { isShapeObject, type ObjectPart, type ShapeObject } from './docShapeBlocks';
import { decodeXmlEntities } from './miniXml';
import { attribute, readRelationships, relationshipsXml, relsPathOf, resolveTarget, type Relationship } from './xlsxPreserve';

const DOCUMENT = 'word/document.xml';
const DOCUMENT_RELS = relsPathOf(DOCUMENT);
const THEME = 'word/theme/theme1.xml';
const CONTENT_TYPES = '[Content_Types].xml';
const RELATIONSHIPS_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const OBJECT_TYPE = /\/(?:chart|diagram(?:Data|Layout|QuickStyle|Colors|Drawing))$/;
const TEXT_PART = /\.(?:xml|vml)$/i;
const MAX_OBJECT = 2_000_000;
const MAX_PARTS = 60;
const DIAGRAM_LINKS = [['r:dm', 'dm'], ['r:lo', 'lo'], ['r:qs', 'qs'], ['r:cs', 'cs']] as const;
export const DRAWING_LINK = 'drawing';
export const CHART_LINK = 'r:id';

const DRAWING_REFERENCE = /(<(?:\w+:)?dataModelExt\b[^>]*\brelId=")([^"]*)(")/;

export const drawingReference = (dataXml: string) => DRAWING_REFERENCE.exec(dataXml)?.[2];
export const withDrawingReference = (dataXml: string, id: string) => dataXml.replace(DRAWING_REFERENCE, (_, before: string, _id: string, after: string) => `${before}${id}${after}`);
const isObjectType = (type: string) => OBJECT_TYPE.test(type);

const unescaped = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export function partPath(owner: string, target: string, has: (path: string) => boolean): string {
  const path = resolveTarget(owner, decodeXmlEntities(target));
  return !has(path) && has(unescaped(path)) ? unescaped(path) : path;
}

const inZip = (zip: JSZip) => (path: string) => Boolean(zip.file(path));
const sameName = (tag: string, path: string) => [decodeXmlEntities(attribute(tag, 'PartName')), unescaped(decodeXmlEntities(attribute(tag, 'PartName')))].includes(`/${path}`);

export function contentTypeOf(types: string, path: string): string {
  const override = [...types.matchAll(/<Override\b[^>]*>/g)].find(([tag]) => sameName(tag, path))?.[0];
  if (override) return attribute(override, 'ContentType');
  const extension = /\.(\w+)$/.exec(path)?.[1]?.toLowerCase();
  const fallback = [...types.matchAll(/<Default\b[^>]*>/g)].find(([tag]) => attribute(tag, 'Extension').toLowerCase() === extension)?.[0];
  return fallback ? attribute(fallback, 'ContentType') : '';
}

export type ObjectSource = { relationships: Relationship[]; parts: Map<string, ObjectPart>; failed: Set<string>; colors: Record<string, string> };

async function readObjectParts(zip: JSZip, relationships: Relationship[], failed: Set<string>): Promise<Map<string, ObjectPart>> {
  const parts = new Map<string, ObjectPart>();
  const has = inZip(zip);
  const waiting = relationships.filter((item) => !item.external && isObjectType(item.type)).map((item) => partPath(DOCUMENT, item.target, has));
  if (!waiting.length) return parts;
  const types = (await zip.file(CONTENT_TYPES)?.async('string')) ?? '';
  while (waiting.length) {
    const path = waiting.pop()!;
    const file = zip.file(path);
    if (!file || parts.has(path) || failed.has(path) || path === DOCUMENT) continue;
    const text = TEXT_PART.test(path);
    const read = await Promise.all([zip.file(relsPathOf(path))?.async('string'), file.async(text ? 'string' : 'base64')]).catch(() => undefined);
    if (!read) {
      failed.add(path);
      continue;
    }
    const rels = readRelationships(read[0]);
    parts.set(path, { path, type: contentTypeOf(types, path), data: read[1], ...(text ? {} : { binary: true }), ...(rels.length ? { rels } : {}) });
    waiting.push(...rels.filter((item) => !item.external).map((item) => partPath(path, item.target, has)));
  }
  return parts;
}

export async function readObjectSource(zip: JSZip): Promise<Omit<ObjectSource, 'colors'> | undefined> {
  const relationships = readRelationships(await zip.file(DOCUMENT_RELS)?.async('string'));
  const failed = new Set<string>();
  const parts = await readObjectParts(zip, relationships, failed);
  return parts.size ? { relationships, parts, failed } : undefined;
}

function closure(paths: string[], { parts, failed }: ObjectSource): ObjectPart[] | undefined {
  const found = new Map<string, ObjectPart>();
  const waiting = [...paths];
  while (waiting.length) {
    const path = waiting.pop()!;
    const item = parts.get(path);
    if (!item) {
      if (paths.includes(path) || failed.has(path)) return undefined;
      continue;
    }
    if (found.has(path)) continue;
    found.set(path, item);
    waiting.push(...(item.rels ?? []).filter((rel) => !rel.external).map((rel) => partPath(path, rel.target, (own) => parts.has(own) || failed.has(own))));
  }
  const list = [...found.values()];
  return list.length <= MAX_PARTS && list.reduce((sum, item) => sum + item.data.length, 0) <= MAX_OBJECT ? list : undefined;
}

const trailingNumber = (path: string) => /(\d*)\.xml$/.exec(path)?.[1] ?? '';

export function shapeObjectOf(graphicData: Element, source: ObjectSource): ShapeObject | undefined {
  const holder = Array.from(graphicData.children).find((item) => item.localName === 'chart' || item.localName === 'relIds');
  if (!holder) return undefined;
  const linked = (id: string | null | undefined) => source.relationships.find((item) => item.id === id && !item.external);
  const link = (name: string, item: Relationship | undefined) => (item ? [{ name, id: item.id, type: item.type, path: partPath(DOCUMENT, item.target, (path) => source.parts.has(path)) }] : []);
  const own = (name: string) => linked(holder.getAttributeNS(RELATIONSHIPS_TYPE, name) ?? holder.getAttribute(`r:${name}`));
  const chart = holder.localName === 'chart';
  const links = chart ? link(CHART_LINK, own('id')) : DIAGRAM_LINKS.flatMap(([name, key]) => link(name, own(key)));
  if (links.length !== (chart ? 1 : DIAGRAM_LINKS.length)) return undefined;
  if (!chart) {
    const data = source.parts.get(links[0].path)?.data ?? '';
    const drawing = linked(drawingReference(data)) ?? source.relationships.find((item) => /\/diagramDrawing$/.test(item.type) && trailingNumber(item.target) === trailingNumber(links[0].path));
    if (!drawing || !/\/diagramDrawing$/.test(drawing.type)) return undefined;
    links.push(...link(DRAWING_LINK, drawing));
  }
  const parts = closure(links.map((item) => item.path), source);
  const object = parts && { kind: chart ? 'chart' : 'diagram', links, parts, colors: source.colors };
  return isShapeObject(object) ? object : undefined;
}

export const withoutLinkedFiles = (source: ObjectSource): ObjectSource => ({
  ...source,
  failed: new Set(),
  parts: new Map([...source.parts].filter(([, item]) => !item.binary).map(([path, { type, data }]) => [path, { path, type, data }])),
});

export const linkedPart = (object: ShapeObject, name: string): ObjectPart | undefined => {
  const path = object.links.find((item) => item.name === name)?.path;
  return object.parts.find((item) => item.path === path);
};

export const relatedPart = (object: ShapeObject, owner: ObjectPart, target: string): ObjectPart | undefined => {
  const path = partPath(owner.path, target, (own) => object.parts.some((item) => item.path === own));
  return object.parts.find((item) => item.path === path);
};

export const objectBytes = (object: ShapeObject): number => object.parts.reduce((sum, item) => sum + item.data.length, 0);

export const withPart = (object: ShapeObject, path: string, data: string): ShapeObject => ({
  ...object,
  parts: object.parts.map((item) => (item.path === path ? { ...item, data } : item)),
});

const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' };

export function partMedia(object: ShapeObject, owner: ObjectPart | undefined, id: string): string | undefined {
  const target = owner?.rels?.find((item) => item.id === id && !item.external);
  const media = owner && target && relatedPart(object, owner, target.target);
  const type = IMAGE_TYPES[/\.(\w+)$/.exec(media?.path ?? '')?.[1]?.toLowerCase() ?? ''];
  return media?.binary && type ? `data:${type};base64,${media.data}` : undefined;
}

const linkIds = (xml: string) => new Set([...xml.matchAll(/\br:\w+="([^"]+)"/g)].map((match) => match[1]));

export async function dropUnusedObjects(zip: JSZip, before: string) {
  const relationships = readRelationships(await zip.file(DOCUMENT_RELS)?.async('string'));
  const [was, used] = [linkIds(before), linkIds((await zip.file(DOCUMENT)?.async('string')) ?? '')];
  const dropped = new Set(relationships.filter((item) => !item.external && isObjectType(item.type) && was.has(item.id) && !used.has(item.id)));
  if (!dropped.size) return;
  const has = inZip(zip);
  const drawings = new Map<string, boolean>();
  for (const item of relationships) {
    if (!/\/diagramData$/.test(item.type)) continue;
    const id = drawingReference((await zip.file(partPath(DOCUMENT, item.target, has))?.async('string')) ?? '');
    if (id) drawings.set(id, Boolean(drawings.get(id)) || !dropped.has(item));
  }
  for (const item of relationships) if (drawings.get(item.id) === false) dropped.add(item);
  zip.file(DOCUMENT_RELS, relationshipsXml(relationships.filter((item) => !dropped.has(item))));
  const reached = async (paths: string[]) => {
    const found = new Set<string>();
    while (paths.length) {
      const path = paths.pop()!;
      if (found.has(path)) continue;
      found.add(path);
      paths.push(...readRelationships(await zip.file(relsPathOf(path))?.async('string')).filter((item) => !item.external).map((item) => partPath(path, item.target, has)));
    }
    return found;
  };
  const kept = await reached([DOCUMENT, ...readRelationships(await zip.file('_rels/.rels')?.async('string')).filter((item) => !item.external).map((item) => partPath('', item.target, has))]);
  let types = (await zip.file(CONTENT_TYPES)?.async('string')) ?? '';
  for (const path of await reached([...dropped].map((item) => partPath(DOCUMENT, item.target, has)))) {
    if (kept.has(path)) continue;
    zip.remove(path);
    zip.remove(relsPathOf(path));
    types = types.replace(/<Override\b[^>]*>/g, (tag) => (sameName(tag, path) ? '' : tag));
  }
  zip.file(CONTENT_TYPES, types);
}

export type PlacedObject = { object: ShapeObject; ids: Record<string, string> };

function freePath(zip: JSZip, wanted: string): string {
  const path = wanted.replace(/[^\w./-]/g, '_');
  if (!zip.file(path)) return path;
  const [, stem, number, extension] = /^(.*?)(\d*)(\.\w+)$/.exec(path) ?? ['', path, '', ''];
  let next = Number(number) || 0;
  let result = path;
  while (zip.file(result)) result = `${stem}${(next += 1)}${extension}`;
  return result;
}

async function keepColors(zip: JSZip, colors: Record<string, string>) {
  const theme = await zip.file(THEME)?.async('string');
  if (!theme) return;
  zip.file(THEME, theme.replace(/<a:clrScheme\b[\s\S]*?<\/a:clrScheme>/, (scheme) => scheme.replace(/<a:(\w+)>\s*<a:(?:srgbClr|sysClr)\b[^>]*\/>\s*<\/a:\1>/g, (entry, name: string) => (colors[name] && !entry.includes(`"${colors[name]}"`) ? `<a:${name}><a:srgbClr val="${colors[name]}"/></a:${name}>` : entry))));
}

export async function addShapeObjects(zip: JSZip, placed: PlacedObject[]) {
  let relationships = readRelationships(await zip.file(DOCUMENT_RELS)?.async('string'));
  let types = (await zip.file(CONTENT_TYPES)?.async('string')) ?? '';
  let document = (await zip.file(DOCUMENT)?.async('string')) ?? '';
  const reserved = new Set(placed.flatMap(({ ids }) => Object.values(ids)));
  const used = (id: string) => reserved.has(id) || relationships.some((item) => item.id === id);
  let counter = 0;
  const freeId = () => {
    let id = '';
    do id = `rIdPart${(counter += 1)}`; while (used(id));
    return id;
  };
  const wanted = new Set<string>();

  for (const { object, ids } of placed) {
    const drawing = object.links.find((item) => item.name === DRAWING_LINK);
    const linkIds = new Map(Object.entries(ids));
    let source = object;
    if (drawing) {
      let id = /^[A-Za-z_][\w.-]*$/.test(drawing.id) && !wanted.has(drawing.id) && !reserved.has(drawing.id) ? drawing.id : freeId();
      if (relationships.some((item) => item.id === id)) {
        const moved = freeId();
        relationships = relationships.map((item) => (item.id === id ? { ...item, id: moved } : item));
        document = document.replace(new RegExp(`(\\br:\\w+=")${id.replace(/[.]/g, '\\.')}(")`, 'g'), (_, before: string, after: string) => `${before}${moved}${after}`);
      }
      const data = linkedPart(object, 'r:dm');
      const reference = data && drawingReference(data.data);
      if (data && reference === undefined) id = freeId();
      else if (data && reference !== id) source = withPart(object, data.path, withDrawingReference(data.data, id));
      wanted.add(id);
      linkIds.set(DRAWING_LINK, id);
    }
    const names = new Map<string, string>();
    for (const item of source.parts) {
      const path = freePath(zip, item.path);
      names.set(item.path, path);
      zip.file(path, item.data, item.binary ? { base64: true } : undefined);
    }
    for (const item of source.parts) {
      const path = names.get(item.path)!;
      if (item.type && !types.includes(`PartName="/${path}"`)) types = types.replace('</Types>', `<Override PartName="/${path}" ContentType="${item.type}"/></Types>`);
      if (!item.rels?.length) continue;
      zip.file(relsPathOf(path), relationshipsXml(item.rels.flatMap((rel) => {
        if (rel.external) return [rel];
        const target = partPath(item.path, rel.target, (own) => names.has(own));
        const renamed = names.get(target);
        return renamed ? [renamed === target ? rel : { ...rel, target: `/${renamed}` }] : [];
      })));
    }
    for (const link of source.links) {
      relationships.push({ id: linkIds.get(link.name) ?? freeId(), type: link.type, target: `/${names.get(link.path)}`.replace(/^\/word\//, ''), external: false });
    }
  }
  if (placed.length) await keepColors(zip, placed[0].object.colors);
  zip.file(DOCUMENT, document);
  zip.file(DOCUMENT_RELS, relationshipsXml(relationships));
  zip.file(CONTENT_TYPES, types);
}
