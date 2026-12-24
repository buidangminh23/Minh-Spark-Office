import type JSZip from 'jszip';
import { safeHttpUrl } from '../editors/doc/safeUrl';
import { readRelationships, relsPathOf } from './xlsxPreserve';
import { parseArea } from './xlsxFormula';
import { readAttribute } from './xlsxRewrite';
import { cellName } from './sheetShift';
import type { CellStyle, CellValue, SheetData, WorkbookData } from './sheetTypes';
import { resolveCellStyle } from './xlsxShared';

const LINK_RANGE = 0;
const FONT_KEYS = ['ff', 'fs', 'bl', 'it', 'ul', 'st', 'va', 'cl'] as const;

type LinkRange = { startIndex: number; endIndex: number; rangeId: string; rangeType: number; properties: { url: string; tooltip?: string } };
export type CellLink = { ref: string; url: string; tooltip?: string };
export type ShownLinks = Map<string, Set<string>>;

const safeLinkUrl = (target: string) => safeHttpUrl(target) || (/^(?:mailto|tel):[^\s<>"]+$/i.test(target) ? target : '');

function placeUrl(location: string, data: WorkbookData, own: string): string {
  const split = /^(?:'((?:[^']|'')+)'|([^'!]+))!(.+)$/.exec(location);
  const name = split && (split[1]?.replaceAll("''", "'") ?? split[2]).toLowerCase();
  const id = split ? data.sheetOrder.find((key) => data.sheets[key]?.name.toLowerCase() === name) : own;
  const range = (split ? split[3] : location).replaceAll('$', '');
  return id && /^[A-Z]{1,3}\d+(?::[A-Z]{1,3}\d+)?$/i.test(range) && parseArea(range) ? `#gid=${id}&range=${range.toUpperCase()}` : '';
}

export const linkUrl = (target: string, location: string, data: WorkbookData, sheetId: string) =>
  (target ? safeLinkUrl(location ? `${target}#${location}` : target) : placeUrl(location, data, sheetId));

export function setCellLink(data: WorkbookData, cell: CellValue, id: string, url: string, tooltip?: string) {
  const text = cell.p?.body?.dataStream?.replace(/\r\n$/, '') ?? String(cell.v).replace(/\r\n?|\n/g, '\r');
  const range: LinkRange = { startIndex: 0, endIndex: text.length - 1, rangeId: id, rangeType: LINK_RANGE, properties: { url, ...(tooltip && { tooltip }) } };
  if (cell.p?.body) {
    Object.assign(cell.p.body, { customRanges: [range] });
    return;
  }
  const style = resolveCellStyle(data, cell.s) as Record<string, unknown> | undefined;
  const ts = Object.fromEntries(FONT_KEYS.flatMap((key) => (style?.[key] === undefined || style[key] === null ? [] : [[key, style[key]]]))) as CellStyle;
  const dataStream = `${text}\r\n`;
  const paragraphs = [...dataStream.matchAll(/\r/g)].map((match) => ({ startIndex: match.index }));
  const body = { dataStream, textRuns: [{ st: 0, ed: text.length, ts }], paragraphs, customRanges: [range] };
  cell.p = { id: `${id}-text`, documentStyle: {}, body };
}

export const holdsLinkText = (cell: CellValue | undefined): cell is CellValue => !!cell && !cell.f && !cell.si && typeof cell.v === 'string' && !!cell.v && (cell.t === 1 || cell.t === undefined);

function linkedCell(sheet: SheetData, ref: string): CellValue | undefined {
  const area = parseArea(ref);
  if (!area) return undefined;
  const { start, end } = area;
  const single = start.row === end.row && start.column === end.column;
  const merged = sheet.mergeData.some((merge) => merge.startRow === start.row && merge.endRow === end.row && merge.startColumn === start.column && merge.endColumn === end.column);
  const cell = single || merged ? sheet.cellData[start.row]?.[start.column] : undefined;
  return holdsLinkText(cell) ? cell : undefined;
}

export async function attachCellLinks(zip: JSZip, data: WorkbookData, paths: string[]): Promise<ShownLinks> {
  const shown: ShownLinks = new Map();
  for (const [index, id] of data.sheetOrder.entries()) {
    const path = paths[index];
    const xml = path ? await zip.file(path)?.async('string') : undefined;
    const items = xml?.slice(xml.lastIndexOf('</sheetData>') + 1).match(/<hyperlink\b[^>]*>/g);
    if (!items) continue;
    const targets = new Map(readRelationships(await zip.file(relsPathOf(path))?.async('string')).map((item) => [item.id, item]));
    const refs = new Set<string>();
    for (const [position, item] of items.entries()) {
      const ref = readAttribute(item, 'ref') ?? '';
      const relation = targets.get(readAttribute(item, 'r:id') ?? '');
      if (readAttribute(item, 'r:id') && !relation) continue;
      const target = relation ? readAttribute(`<a t="${relation.target}">`, 't') ?? '' : '';
      const cell = refs.has(ref) ? undefined : linkedCell(data.sheets[id], ref);
      const url = cell && linkUrl(target, readAttribute(item, 'location') ?? '', data, id);
      if (!cell || !url) continue;
      setCellLink(data, cell, `xl-link-${index + 1}-${position + 1}`, url, readAttribute(item, 'tooltip'));
      refs.add(ref);
    }
    if (refs.size) shown.set(path, refs);
  }
  return shown;
}

export function withoutShownLinks(xml: string, refs: ReadonlySet<string> | undefined): string {
  if (!refs) return xml;
  return xml.replace(/<hyperlink\b[^>]*?(?:\/>|>[\s\S]*?<\/hyperlink>)/g, (item) => (refs.has(readAttribute(item, 'ref') ?? '') ? '' : item)).replace(/<hyperlinks\b[^>]*>\s*<\/hyperlinks>/, '');
}

export function cellLinks(sheet: SheetData): CellLink[] {
  const found: CellLink[] = [];
  for (const [row, columns] of Object.entries(sheet.cellData ?? {})) {
    for (const [column, cell] of Object.entries(columns ?? {})) {
      const ranges = (cell?.p?.body as { customRanges?: Partial<LinkRange>[] } | undefined)?.customRanges;
      const properties = ranges?.find((range) => range.rangeType === LINK_RANGE && range.properties?.url)?.properties;
      if (!properties) continue;
      const [top, left] = [Number(row), Number(column)];
      const merge = sheet.mergeData?.find((area) => area.startRow === top && area.startColumn === left);
      const ref = cellName(top, left) + (merge ? `:${cellName(merge.endRow, merge.endColumn)}` : '');
      found.push({ ref, url: properties.url, ...(typeof properties.tooltip === 'string' && properties.tooltip && { tooltip: properties.tooltip }) });
    }
  }
  return found;
}
