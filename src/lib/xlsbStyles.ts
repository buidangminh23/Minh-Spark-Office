import type JSZip from 'jszip';
import { BORDER_SIDES, DEFAULT_FONT, defaultLook, emptyRow, lookParts, rowOf, type BookLooks, type BorderSide, type ColumnLook, type Look, type LookBorder, type LookFill, type LookFont, type RowLook, type SheetLook } from './bookLooks';
import { readColor } from './xlsxColors';
import { readWorkbookFonts } from './xlsxExtras';
import { readRelationships, resolveTarget } from './xlsxPreserve';

const RECORD = {
  row: 0, format: 44, font: 43, fill: 45, border: 46, xf: 47, columnInfo: 60, beginData: 145, endData: 146, dimension: 148, sheet: 156,
  beginColumns: 390, endColumns: 391, sheetFormat: 485, beginFills: 603, endFills: 604, beginFonts: 611, endFonts: 612, beginBorders: 613, endBorders: 614,
  beginFormats: 615, endFormats: 616, beginCellXfs: 617, endCellXfs: 618, beginStyleXfs: 626, endStyleXfs: 627,
};
const LAST_CELL = 11;
const FIRST_SHORT_CELL = 12;
const LAST_SHORT_CELL = 18;
const SEGMENT = 1024;
export const STYLES_PART = 'xl/styles.bin';
export const PATTERNS = ['none', 'solid', 'mediumGray', 'darkGray', 'lightGray', 'darkHorizontal', 'darkVertical', 'darkDown', 'darkUp', 'darkGrid', 'darkTrellis', 'lightHorizontal', 'lightVertical', 'lightDown', 'lightUp', 'lightGrid', 'lightTrellis', 'gray125', 'gray0625'];
export const LINES = ['none', 'thin', 'medium', 'dashed', 'dotted', 'thick', 'double', 'hair', 'mediumDashed', 'dashDot', 'mediumDashDot', 'dashDotDot', 'mediumDashDotDot', 'slantDashDot'];
const HORIZONTAL = ['general', 'left', 'center', 'right', 'fill', 'justify', 'centerContinuous', 'distributed'];
const VERTICAL = ['top', 'center', 'bottom', 'justify', 'distributed'];
export const UNDERLINES: Record<number, string> = { 1: 'single', 2: 'double', 33: 'singleAccounting', 34: 'doubleAccounting' };
const BORDER_ORDER: BorderSide[] = ['top', 'bottom', 'left', 'right', 'diagonal'];

export type BinaryRecord = { type: number; body: Uint8Array };

export function readRecords(bytes: Uint8Array): BinaryRecord[] {
  const records: BinaryRecord[] = [];
  let at = 0;
  while (at < bytes.length) {
    let type = bytes[at++];
    if (type & 0x80) type = (type & 0x7f) | ((bytes[at++] & 0x7f) << 7);
    let size = 0;
    for (let shift = 0; shift < 28; shift += 7) {
      const part = bytes[at++];
      size |= (part & 0x7f) << shift;
      if (!(part & 0x80)) break;
    }
    if (at + size > bytes.length) throw new Error('Truncated BIFF12 record');
    records.push({ type, body: bytes.subarray(at, at + size) });
    at += size;
  }
  return records;
}

export function joinRecords(records: readonly BinaryRecord[]) {
  const headers = records.map(({ type, body }) => {
    const header = type < 0x80 ? [type] : [(type & 0x7f) | 0x80, type >> 7];
    let size = body.length;
    do {
      header.push((size & 0x7f) | (size > 0x7f ? 0x80 : 0));
      size >>= 7;
    } while (size);
    return header;
  });
  const output = new Uint8Array(records.reduce((total, { body }, index) => total + headers[index].length + body.length, 0));
  let at = 0;
  records.forEach(({ body }, index) => {
    output.set(headers[index], at);
    output.set(body, at + headers[index].length);
    at += headers[index].length + body.length;
  });
  return output;
}

export const view = (body: Uint8Array) => new DataView(body.buffer, body.byteOffset, body.byteLength);

export class Writer {
  private readonly bytes: number[] = [];
  u8(...values: number[]) { for (const value of values) this.bytes.push(value & 0xff); return this; }
  u16(value: number) { return this.u8(value, value >> 8); }
  u32(value: number) { return this.u8(value, value >>> 8, value >>> 16, value >>> 24); }
  text(value: string) {
    this.u32(value.length);
    for (let index = 0; index < value.length; index += 1) this.u16(value.charCodeAt(index));
    return this;
  }
  color(color: string | undefined, fallback: 'auto' | 'front' | 'back' = 'auto') {
    if (!color) return fallback === 'auto' ? this.u8(1, 0, 0, 0, 0, 0, 0, 0) : this.u8(3, fallback === 'front' ? 64 : 65, 0, 0, 0, 0, 0, 0);
    const rgb = Number.parseInt(color.replace('#', ''), 16);
    return this.u8(5, 0, 0, 0, rgb >> 16, rgb >> 8, rgb, 255);
  }
  end() { return Uint8Array.from(this.bytes); }
}

export const record = (type: number, writer = new Writer()): BinaryRecord => ({ type, body: writer.end() });

const fontRecord = (font: LookFont) => record(RECORD.font, new Writer()
  .u16(Math.round(font.size * 20))
  .u16((font.italic ? 2 : 0) | (font.strike ? 8 : 0))
  .u16(font.bold ? 700 : 400)
  .u16(font.script === 'superscript' ? 1 : font.script === 'subscript' ? 2 : 0)
  .u8(Number(Object.entries(UNDERLINES).find(([, name]) => name === font.underline)?.[0] ?? (font.underline ? 1 : 0)), 0, 0, 0)
  .color(font.color)
  .u8(0)
  .text(font.name.slice(0, 31)));

function fillRecord(fill: LookFill) {
  const writer = new Writer().u32(Math.max(0, PATTERNS.indexOf(fill.pattern))).color(fill.front, 'front').color(fill.back, 'back').u32(0);
  for (let index = 0; index < 11; index += 1) writer.u32(0);
  return record(RECORD.fill, writer);
}

function borderRecord(border: LookBorder) {
  const writer = new Writer().u8((border.down ? 1 : 0) | (border.up ? 2 : 0));
  for (const side of BORDER_ORDER) {
    const line = border[side];
    writer.u8(line ? Math.max(1, LINES.indexOf(line.style)) : 0, 0).color(line?.color);
  }
  return record(RECORD.border, writer);
}

function styleRecord(look: Look, font: number, fill: number, border: number, format: number, parent = 0) {
  const { alignment } = look;
  const flags = Math.max(0, HORIZONTAL.indexOf(alignment?.horizontal ?? 'general'))
    | (alignment?.vertical ? Math.max(0, VERTICAL.indexOf(alignment.vertical)) : 2) << 3
    | (alignment?.wrap ? 1 : 0) << 6
    | (alignment?.shrink ? 1 : 0) << 8
    | (alignment?.readingOrder ?? 0) << 10
    | (look.unlocked ? 0 : 1) << 12
    | (look.hidden ? 1 : 0) << 13;
  const used = (format ? 1 : 0) | (font ? 2 : 0) | (alignment ? 4 : 0) | (border ? 8 : 0) | (fill ? 16 : 0) | (look.unlocked || look.hidden ? 32 : 0);
  return record(RECORD.xf, new Writer().u16(parent).u16(format).u16(font).u16(fill).u16(border).u8(alignment?.rotation ?? 0, alignment?.indent ?? 0).u16(flags).u8(used, 0));
}

function styleRecords(looks: readonly Look[]): BinaryRecord[] {
  const parts = lookParts(looks);
  const list = (begin: number, end: number, items: BinaryRecord[]) => (items.length ? [record(begin, new Writer().u32(items.length)), ...items, record(end)] : []);
  return [
    ...list(RECORD.beginFormats, RECORD.endFormats, parts.formats.map(({ id, code }) => record(RECORD.format, new Writer().u16(id).text(code)))),
    ...list(RECORD.beginFonts, RECORD.endFonts, parts.fonts.map(fontRecord)),
    ...list(RECORD.beginFills, RECORD.endFills, parts.fills.map(fillRecord)),
    ...list(RECORD.beginBorders, RECORD.endBorders, parts.borders.map(borderRecord)),
    ...list(RECORD.beginStyleXfs, RECORD.endStyleXfs, [styleRecord(defaultLook(), 0, 0, 0, 0, 0xffff)]),
    ...list(RECORD.beginCellXfs, RECORD.endCellXfs, parts.styles.map((item) => styleRecord(item.look, item.font, item.fill, item.border, item.format))),
  ];
}

const columnRecord = (column: ColumnLook, defaultWidth = 9.140625) => record(RECORD.columnInfo, new Writer()
  .u32(column.first)
  .u32(column.last)
  .u32(Math.round((column.width ?? defaultWidth) * 256))
  .u32(column.style)
  .u16((column.hidden ? 1 : 0) | (column.width ? 2 : 0) | (column.level ?? 0) << 8 | (column.collapsed ? 1 : 0) << 12));

function rowRecord(index: number, row: RowLook, defaultHeight: number, columns: number[]) {
  const spans = new Map<number, [number, number]>();
  for (const column of columns) {
    const segment = Math.floor(column / SEGMENT);
    const span = spans.get(segment);
    if (span) span[1] = column;
    else spans.set(segment, [column, column]);
  }
  const writer = new Writer().u32(index).u32(row.style).u16(Math.round((row.height ?? defaultHeight) * 20))
    .u8(0, (row.level ?? 0) | (row.collapsed ? 8 : 0) | (row.hidden ? 16 : 0) | (row.custom ? 32 : 0) | (row.style ? 64 : 0), 0)
    .u32(spans.size);
  for (const [first, last] of spans.values()) writer.u32(first).u32(last);
  return record(RECORD.row, writer);
}

function styledSheet(bytes: Uint8Array, look: SheetLook) {
  const records = readRecords(bytes);
  const begin = records.findIndex(({ type }) => type === RECORD.beginData);
  const end = records.findIndex(({ type }) => type === RECORD.endData);
  if (begin < 0 || end < 0) throw new Error('XLSB worksheet has no cell table');
  const written = new Map<number, Map<number, BinaryRecord[]>>();
  let row = new Map<number, BinaryRecord[]>();
  let column = -1;
  for (const { type, body } of records.slice(begin + 1, end)) {
    if (type === RECORD.row) {
      row = new Map();
      column = -1;
      written.set(view(body).getUint32(0, true), row);
    } else if (type <= LAST_CELL) {
      column = view(body).getUint32(0, true);
      row.set(column, [{ type, body: body.slice() }]);
    } else if (type >= FIRST_SHORT_CELL && type <= LAST_SHORT_CELL) {
      column += 1;
      const full = new Uint8Array(body.length + 4);
      new DataView(full.buffer).setUint32(0, column, true);
      full.set(body, 4);
      row.set(column, [{ type: type - FIRST_SHORT_CELL + 1, body: full }]);
    } else {
      row.get(column)?.push({ type, body });
    }
  }
  const defaultHeight = look.defaultHeight ?? 15;
  const table: BinaryRecord[] = [];
  const bounds = { top: Infinity, bottom: 0, left: Infinity, right: 0 };
  for (const index of [...new Set([...written.keys(), ...look.rows.keys()])].sort((a, b) => a - b)) {
    const styles = look.rows.get(index) ?? emptyRow();
    const cells = new Map(written.get(index));
    for (const [at, style] of styles.cells) if (style && !cells.has(at)) cells.set(at, [{ type: 1, body: new Uint8Array(8) }]);
    const columns = [...cells.keys()].sort((a, b) => a - b);
    if (columns.length) {
      bounds.top = Math.min(bounds.top, index);
      bounds.bottom = index;
      bounds.left = Math.min(bounds.left, columns[0]);
      bounds.right = Math.max(bounds.right, columns.at(-1)!);
    }
    table.push(rowRecord(index, styles, defaultHeight, columns));
    for (const at of columns) {
      const [cell, ...rest] = cells.get(at)!;
      const target = view(cell.body);
      target.setUint32(0, at, true);
      target.setUint32(4, (styles.cells.get(at) ?? styles.style) & 0xffffff, true);
      table.push(cell, ...rest);
    }
  }
  const head = records.slice(0, begin).filter(({ type }) => type !== RECORD.beginColumns && type !== RECORD.endColumns && type !== RECORD.columnInfo).map((item) => {
    if (item.type === RECORD.dimension && Number.isFinite(bounds.top)) return record(RECORD.dimension, new Writer().u32(bounds.top).u32(bounds.bottom).u32(bounds.left).u32(bounds.right));
    if (item.type !== RECORD.sheetFormat) return item;
    return record(RECORD.sheetFormat, new Writer().u32(look.defaultWidth ? Math.round(look.defaultWidth * 256) : 0xffffffff).u16(8).u16(Math.round(defaultHeight * 20)).u16(look.defaultHeight && look.defaultHeight !== 15 ? 1 : 0)
      .u8(Math.max(0, ...[...look.rows.values()].map((item) => item.level ?? 0)), Math.max(0, ...look.columns.map((item) => item.level ?? 0))));
  });
  const columns = [...look.columns].sort((a, b) => a.first - b.first).map((item) => columnRecord(item, look.defaultWidth));
  const infos = columns.length ? [record(RECORD.beginColumns), ...columns, record(RECORD.endColumns)] : [];
  return joinRecords([...head, ...infos, records[begin], ...table, ...records.slice(end)]);
}

export const wideText = (body: Uint8Array, at: number) => {
  const length = view(body).getUint32(at, true);
  if (length === 0xffffffff) return { text: '', end: at + 4 };
  return { text: new TextDecoder('utf-16le').decode(body.subarray(at + 4, at + 4 + length * 2)), end: at + 4 + length * 2 };
};

export async function binarySheets(zip: JSZip) {
  const workbook = await zip.file('xl/workbook.bin')?.async('uint8array');
  if (!workbook) return [];
  const links = new Map(readRelationships(await zip.file('xl/_rels/workbook.bin.rels')?.async('string')).map((item) => [item.id, resolveTarget('xl/workbook.bin', item.target)]));
  return readRecords(workbook).filter(({ type }) => type === RECORD.sheet).map(({ body }) => {
    const relationship = wideText(body, 8);
    return { path: links.get(relationship.text) ?? '', name: wideText(body, relationship.end).text };
  });
}

export async function writeXlsbLooks(zip: JSZip, looks: BookLooks) {
  const styles = await zip.file(STYLES_PART)?.async('uint8array');
  if (!styles) throw new Error('XLSB package has no style part');
  const records = readRecords(styles);
  const last = records.findIndex(({ type }) => type === RECORD.endCellXfs);
  zip.file(STYLES_PART, joinRecords([records[0], ...styleRecords(looks.styles), ...records.slice(last + 1)]));
  for (const { path, name } of await binarySheets(zip)) {
    const bytes = await zip.file(path)?.async('uint8array');
    if (bytes) zip.file(path, styledSheet(bytes, looks.sheets.get(name) ?? { columns: [], rows: new Map() }));
  }
}

export function readBinaryColor(body: Uint8Array, at: number, theme: readonly string[]) {
  const kind = body[at] >> 1;
  const tint = view(body).getInt16(at + 2, true) / 32767;
  if (kind === 1) return readColor({ indexed: body[at + 1], tint }, theme);
  if (kind === 2) return `#${[body[at + 4], body[at + 5], body[at + 6]].map((part) => part.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  return kind === 3 ? readColor({ theme: body[at + 1], tint }, theme) : undefined;
}

function readFont(body: Uint8Array, theme: readonly string[]): LookFont {
  const data = view(body);
  const flags = data.getUint16(2, true);
  const script = data.getUint16(6, true);
  const color = readBinaryColor(body, 12, theme);
  return {
    name: wideText(body, 21).text || DEFAULT_FONT.name,
    size: data.getUint16(0, true) / 20,
    ...(data.getUint16(4, true) >= 600 && { bold: true }),
    ...(flags & 2 && { italic: true }),
    ...(flags & 8 && { strike: true }),
    ...(body[8] && { underline: UNDERLINES[body[8]] ?? 'single' }),
    ...((script === 1 || script === 2) && { script: script === 1 ? 'superscript' as const : 'subscript' as const }),
    ...(color && { color }),
  };
}

function readFill(body: Uint8Array, theme: readonly string[]): LookFill | undefined {
  const pattern = view(body).getUint32(0, true);
  if (pattern === 0x28) {
    const stops = body.length >= 68 ? view(body).getUint32(64, true) : 0;
    const front = stops ? readBinaryColor(body, 68 + (stops - 1) * 16, theme) : undefined;
    return front ? { pattern: 'solid', front } : undefined;
  }
  if (!PATTERNS[pattern] || !pattern) return undefined;
  const front = readBinaryColor(body, 4, theme);
  const back = readBinaryColor(body, 12, theme);
  return { pattern: PATTERNS[pattern], ...(front && { front }), ...(back && { back }) };
}

function readBorder(body: Uint8Array, theme: readonly string[]): LookBorder | undefined {
  const border: LookBorder = {};
  BORDER_ORDER.forEach((side, index) => {
    const style = LINES[body[1 + index * 10]];
    if (!style || style === 'none') return;
    const color = readBinaryColor(body, 3 + index * 10, theme);
    border[side] = { style, ...(color && { color }) };
  });
  if (!BORDER_SIDES.some((side) => border[side])) return undefined;
  if (body[0] & 1) border.down = true;
  if (body[0] & 2) border.up = true;
  return border;
}

function readStyle(body: Uint8Array, parts: { formats: Map<number, string>; fonts: LookFont[]; fills: (LookFill | undefined)[]; borders: (LookBorder | undefined)[] }): Look {
  const data = view(body);
  const id = data.getUint16(2, true);
  const flags = data.getUint16(12, true);
  const horizontal = HORIZONTAL[flags & 7];
  const vertical = VERTICAL[flags >> 3 & 7];
  const alignment = {
    ...(horizontal !== 'general' && { horizontal }),
    ...(vertical && vertical !== 'bottom' && { vertical }),
    ...(flags & 1 << 6 && { wrap: true }),
    ...(flags & 1 << 8 && { shrink: true }),
    ...(body[11] && { indent: body[11] }),
    ...(body[10] && { rotation: body[10] }),
    ...(flags >> 10 & 3 && { readingOrder: flags >> 10 & 3 }),
  };
  const code = parts.formats.get(id);
  const fill = parts.fills[data.getUint16(6, true)];
  const border = parts.borders[data.getUint16(8, true)];
  return {
    font: parts.fonts[data.getUint16(4, true)] ?? { ...DEFAULT_FONT },
    format: { id, ...(code && { code }) },
    ...(fill && { fill }),
    ...(border && { border }),
    ...(Object.keys(alignment).length && { alignment }),
    ...(!(flags & 1 << 12) && { unlocked: true }),
    ...(flags & 1 << 13 && { hidden: true }),
  };
}

function readSheet(bytes: Uint8Array): SheetLook {
  const sheet: SheetLook = { columns: [], rows: new Map() };
  let row = emptyRow();
  let column = -1;
  let inside = false;
  for (const { type, body } of readRecords(bytes)) {
    if (type === RECORD.beginData) inside = true;
    else if (type === RECORD.endData) break;
    else if (type === RECORD.sheetFormat) {
      const width = view(body).getUint32(0, true);
      if (width !== 0xffffffff && width) sheet.defaultWidth = width / 256;
      const height = view(body).getUint16(6, true);
      if (height) sheet.defaultHeight = height / 20;
    } else if (type === RECORD.columnInfo) {
      const data = view(body);
      const flags = data.getUint16(16, true);
      const width = data.getUint32(8, true) / 256;
      sheet.columns.push({ first: data.getUint32(0, true), last: data.getUint32(4, true), style: data.getUint32(12, true), ...(width > 0 && { width }), ...(flags & 1 && { hidden: true }), ...(flags >> 8 & 7 && { level: flags >> 8 & 7 }), ...(flags & 1 << 12 && { collapsed: true }) });
    } else if (inside && type === RECORD.row) {
      const data = view(body);
      const flags = body[11];
      row = rowOf(sheet, data.getUint32(0, true));
      column = -1;
      row.style = flags & 64 ? data.getUint32(4, true) : 0;
      if (data.getUint16(8, true)) row.height = data.getUint16(8, true) / 20;
      if (flags & 32) row.custom = true;
      if (flags & 16) row.hidden = true;
      if (flags & 8) row.collapsed = true;
      if (flags & 7) row.level = flags & 7;
    } else if (inside && type <= LAST_CELL) {
      column = view(body).getUint32(0, true);
      row.cells.set(column, view(body).getUint32(4, true) & 0xffffff);
    } else if (inside && type >= FIRST_SHORT_CELL && type <= LAST_SHORT_CELL) {
      column += 1;
      row.cells.set(column, view(body).getUint32(0, true) & 0xffffff);
    }
  }
  return sheet;
}

export async function readXlsbLooks(zip: JSZip, locale = 'viVN'): Promise<BookLooks | null> {
  const bytes = await zip.file(STYLES_PART)?.async('uint8array');
  if (!bytes) return null;
  const { theme } = await readWorkbookFonts(zip, locale);
  const parts = { formats: new Map<number, string>(), fonts: [] as LookFont[], fills: [] as (LookFill | undefined)[], borders: [] as (LookBorder | undefined)[] };
  const styles: Look[] = [];
  let section = 0;
  for (const { type, body } of readRecords(bytes)) {
    if ([RECORD.beginFormats, RECORD.beginFonts, RECORD.beginFills, RECORD.beginBorders, RECORD.beginCellXfs].includes(type)) section = type;
    else if ([RECORD.endFormats, RECORD.endFonts, RECORD.endFills, RECORD.endBorders, RECORD.endCellXfs].includes(type)) section = 0;
    else if (type === RECORD.format && section === RECORD.beginFormats) parts.formats.set(view(body).getUint16(0, true), wideText(body, 2).text);
    else if (type === RECORD.font && section === RECORD.beginFonts) parts.fonts.push(readFont(body, theme));
    else if (type === RECORD.fill && section === RECORD.beginFills) parts.fills.push(readFill(body, theme));
    else if (type === RECORD.border && section === RECORD.beginBorders) parts.borders.push(readBorder(body, theme));
    else if (type === RECORD.xf && section === RECORD.beginCellXfs) styles.push(readStyle(body, parts));
  }
  const sheets = new Map<string, SheetLook>();
  for (const { path, name } of await binarySheets(zip)) {
    const sheet = await zip.file(path)?.async('uint8array');
    if (sheet && /worksheets\//.test(path)) sheets.set(name, readSheet(sheet));
  }
  return { styles: styles.length ? styles : [defaultLook()], sheets };
}
