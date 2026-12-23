import type JSZip from 'jszip';
import { localName, parseXml, type XmlNode } from './miniXml';
import { cellName } from './sheetShift';
import type { SheetData } from './sheetTypes';
import { parseArea } from './xlsxFormula';
import { readRelationships, relsPathOf, resolveTarget, type Relationship } from './xlsxPreserve';
import { readAttribute } from './xlsxRewrite';

export type AppNote = { id?: string; row: number; col: number; note: string; width?: number; height?: number; show?: boolean };

export const NOTE_WIDTH = 200;
export const NOTE_HEIGHT = 100;
const POINT_TO_PIXEL = 4 / 3;
const COMMENT = /<comment\b[^>]*?(?:\/>|>[\s\S]*?<\/comment>)/g;
export const NOTE_SHAPE = /<v:shape\b(?:(?!<\/v:shape>)[\s\S])*?<x:ClientData\b[^>]*ObjectType="Note"[\s\S]*?<\/v:shape>/g;

const childrenOf = (node: XmlNode | undefined, name: string) => node?.children.filter((item) => localName(item.name) === name) ?? [];
const partOf = (path: string, relationships: Relationship[], type: string) => {
  const found = relationships.find((item) => item.type.endsWith(type) && !item.external);
  return found && resolveTarget(path, found.target);
};

function commentText(xml: string) {
  const text = childrenOf(parseXml(xml).children[0], 'text')[0];
  if (!text) return '';
  return text.children.map((item) => (localName(item.name) === 't' ? item.text : localName(item.name) === 'r' ? childrenOf(item, 't').map((part) => part.text).join('') : '')).join('');
}

const storedText = (text: string) => text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, code: string) => String.fromCharCode(parseInt(code, 16))).replace(/\r\n?/g, '\n').normalize('NFC');

async function threadTexts(zip: JSZip, path: string | undefined) {
  const xml = path && await zip.file(path)?.async('string');
  const threads = new Map<string, string>();
  if (!xml) return threads;
  const people = new Map<string, string>();
  for (const file of zip.file(/^xl\/persons\/[^/]+\.xml$/)) {
    for (const [tag] of (await file.async('string')).matchAll(/<person\b[^>]*>/g)) people.set(readAttribute(tag, 'id') ?? '', readAttribute(tag, 'displayName') ?? '');
  }
  for (const item of childrenOf(parseXml(xml).children[0], 'threadedComment')) {
    const ref = item.attrs.ref ?? '';
    const author = people.get(item.attrs.personId ?? '');
    const line = `${author ? `${author}: ` : ''}${childrenOf(item, 'text')[0]?.text ?? ''}`;
    threads.set(ref, threads.has(ref) ? `${threads.get(ref)}\n${line}` : line);
  }
  return threads;
}

function shapeLooks(vml: string) {
  const looks = new Map<string, { width?: number; height?: number; show: boolean }>();
  for (const [shape] of vml.matchAll(NOTE_SHAPE)) {
    const row = /<x:Row>\s*(\d+)/.exec(shape)?.[1];
    const column = /<x:Column>\s*(\d+)/.exec(shape)?.[1];
    if (row === undefined || column === undefined) continue;
    const style = /\bstyle=(?:"([^"]*)"|'([^']*)')/.exec(shape);
    const size = (name: string) => {
      const found = new RegExp(`(?:^|[;\\s])${name}:\\s*([\\d.]+)(pt|px|in)?`).exec(style?.[1] ?? style?.[2] ?? '');
      const pixels = found && Number(found[1]) * (found[2] === 'px' ? 1 : found[2] === 'in' ? 96 : POINT_TO_PIXEL);
      return pixels && pixels > 0 ? Math.round(pixels) : undefined;
    };
    looks.set(cellName(Number(row), Number(column)), { width: size('width'), height: size('height'), show: /<x:Visible\b(?!\s*>\s*False)/i.test(shape) });
  }
  return looks;
}

export async function readSheetNotes(zip: JSZip, path: string, sheet: Pick<SheetData, 'rowCount' | 'columnCount'>, prefix: string, relationships?: Relationship[]): Promise<Map<string, AppNote>> {
  const links = relationships ?? readRelationships(await zip.file(relsPathOf(path))?.async('string'));
  const notes = new Map<string, AppNote>();
  const commentsPath = partOf(path, links, '/comments');
  const xml = commentsPath && await zip.file(commentsPath)?.async('string');
  if (!xml) return notes;
  const drawings = await Promise.all(links.filter((item) => item.type.endsWith('/vmlDrawing') && !item.external).map((item) => zip.file(resolveTarget(path, item.target))?.async('string')));
  const looks = shapeLooks(drawings.join('\n'));
  const threads = await threadTexts(zip, partOf(path, links, '/threadedComment'));
  for (const item of xml.match(COMMENT) ?? []) {
    const ref = (readAttribute(item, 'ref') ?? '').replaceAll('$', '');
    const at = parseArea(ref)?.start;
    const note = storedText(threads.get(ref) ?? commentText(item));
    if (!at || at.row >= sheet.rowCount || at.column >= sheet.columnCount || !note.trim()) continue;
    const look = looks.get(ref);
    notes.set(ref, { id: `${prefix}-${ref}`, row: at.row, col: at.column, note, width: look?.width ?? NOTE_WIDTH, height: look?.height ?? NOTE_HEIGHT, show: look?.show ?? false });
  }
  return notes;
}
