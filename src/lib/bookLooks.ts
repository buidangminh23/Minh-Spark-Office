import type JSZip from 'jszip';
import { localName, parseXml, type XmlNode } from './miniXml';
import type { CellStyle } from './sheetTypes';
import { BORDER_TO_UNIVER, colorAttributes, readColor, toArgb } from './xlsxColors';
import { readWorkbookFonts } from './xlsxExtras';
import { worksheetPaths } from './xlsmPackage';
import { escapeXml, readAttribute, writeAttribute } from './xlsxRewrite';

export const BORDER_SIDES = ['left', 'right', 'top', 'bottom', 'diagonal'] as const;
export type BorderSide = (typeof BORDER_SIDES)[number];
export type LookFont = { name: string; size: number; bold?: boolean; italic?: boolean; strike?: boolean; underline?: string; script?: 'superscript' | 'subscript'; color?: string };
export type LookFill = { pattern: string; front?: string; back?: string };
export type LookBorder = Partial<Record<BorderSide, { style: string; color?: string }>> & { up?: boolean; down?: boolean };
export type LookAlignment = { horizontal?: string; vertical?: string; wrap?: boolean; shrink?: boolean; indent?: number; rotation?: number; readingOrder?: number };
export type LookFormat = { id: number; code?: string };
export type Look = { font: LookFont; fill?: LookFill; border?: LookBorder; alignment?: LookAlignment; format: LookFormat; unlocked?: boolean; hidden?: boolean };
export type RowLook = { style: number; height?: number; custom?: boolean; hidden?: boolean; level?: number; collapsed?: boolean; cells: Map<number, number> };
export type ColumnLook = { first: number; last: number; width?: number; hidden?: boolean; style: number; level?: number; collapsed?: boolean };
export type SheetLook = { columns: ColumnLook[]; rows: Map<number, RowLook>; defaultWidth?: number; defaultHeight?: number };
export type BookLooks = { styles: Look[]; sheets: Map<string, SheetLook> };

const CUSTOM_FORMAT = 164;
export const DEFAULT_FONT: LookFont = { name: 'Calibri', size: 11 };
export const defaultLook = (): Look => ({ font: { ...DEFAULT_FONT }, format: { id: 0 } });
export const emptyRow = (): RowLook => ({ style: 0, cells: new Map() });
export const rowOf = (sheet: SheetLook, row: number) => {
  let entry = sheet.rows.get(row);
  if (!entry) sheet.rows.set(row, entry = emptyRow());
  return entry;
};

const enabled = (value: string | undefined) => value !== undefined && !['0', 'false', 'none'].includes(value);
const child = (node: XmlNode | undefined, name: string) => node?.children.find((item) => localName(item.name) === name);
const childrenOf = (node: XmlNode | undefined, name: string) => node?.children.filter((item) => localName(item.name) === name) ?? [];
const flag = (node: XmlNode | undefined, name: string) => {
  const found = child(node, name);
  return !!found && enabled(found.attrs.val ?? '1');
};

export function lookFont(node: XmlNode | undefined, theme: readonly string[], name?: string): LookFont {
  const underline = child(node, 'u');
  const script = child(node, 'vertAlign')?.attrs.val;
  const color = readColor(colorAttributes(child(node, 'color')?.attrs), theme);
  const kind = underline && (underline.attrs.val ?? 'single');
  return {
    name: name || child(node, 'name')?.attrs.val || DEFAULT_FONT.name,
    size: Number(child(node, 'sz')?.attrs.val) || DEFAULT_FONT.size,
    ...(flag(node, 'b') && { bold: true }),
    ...(flag(node, 'i') && { italic: true }),
    ...(flag(node, 'strike') && { strike: true }),
    ...(kind && kind !== 'none' && { underline: kind }),
    ...((script === 'superscript' || script === 'subscript') && { script }),
    ...(color && { color }),
  };
}

function lookFill(node: XmlNode | undefined, theme: readonly string[]): LookFill | undefined {
  const color = (entry: XmlNode | undefined) => readColor(colorAttributes(entry?.attrs), theme);
  const gradient = child(node, 'gradientFill');
  if (gradient) {
    const front = color(child(childrenOf(gradient, 'stop').at(-1), 'color'));
    return front ? { pattern: 'solid', front } : undefined;
  }
  const pattern = child(node, 'patternFill');
  const type = pattern?.attrs.patternType;
  if (!type || type === 'none') return undefined;
  const front = color(child(pattern, 'fgColor'));
  const back = color(child(pattern, 'bgColor'));
  return { pattern: type, ...(front && { front }), ...(back && { back }) };
}

function lookBorder(node: XmlNode | undefined, theme: readonly string[]): LookBorder | undefined {
  const border: LookBorder = {};
  for (const side of BORDER_SIDES) {
    const entry = child(node, side) ?? (side === 'left' ? child(node, 'start') : side === 'right' ? child(node, 'end') : undefined);
    const style = entry?.attrs.style;
    if (!style || style === 'none') continue;
    const color = readColor(colorAttributes(child(entry, 'color')?.attrs), theme);
    border[side] = { style, ...(color && { color }) };
  }
  if (!Object.keys(border).length) return undefined;
  if (enabled(node?.attrs.diagonalUp)) border.up = true;
  if (enabled(node?.attrs.diagonalDown)) border.down = true;
  return border;
}

function lookAlignment(node: XmlNode | undefined): LookAlignment | undefined {
  if (!node) return undefined;
  const { horizontal, vertical, wrapText, shrinkToFit, indent, textRotation, readingOrder } = node.attrs;
  const alignment: LookAlignment = {
    ...(horizontal && horizontal !== 'general' && { horizontal }),
    ...(vertical && vertical !== 'bottom' && { vertical }),
    ...(enabled(wrapText) && { wrap: true }),
    ...(enabled(shrinkToFit) && { shrink: true }),
    ...(Number(indent) > 0 && { indent: Number(indent) }),
    ...(Number(textRotation) > 0 && { rotation: Number(textRotation) }),
    ...(Number(readingOrder) > 0 && { readingOrder: Number(readingOrder) }),
  };
  return Object.keys(alignment).length ? alignment : undefined;
}

export const columnNumber = (letters: string) => [...letters].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;

function sheetLook(xml: string): SheetLook {
  const sheet: SheetLook = { columns: [], rows: new Map() };
  const start = xml.search(/<(?:\w+:)?sheetData\b/);
  const head = start < 0 ? xml : xml.slice(0, start);
  const format = /<(?:\w+:)?sheetFormatPr\b[^>]*>/.exec(head)?.[0] ?? '';
  const defaultWidth = Number(readAttribute(format, 'defaultColWidth'));
  const defaultHeight = Number(readAttribute(format, 'defaultRowHeight'));
  if (defaultWidth > 0) sheet.defaultWidth = defaultWidth;
  if (defaultHeight > 0) sheet.defaultHeight = defaultHeight;
  for (const [tag] of head.matchAll(/<(?:\w+:)?col\b[^>]*>/g)) {
    const width = Number(readAttribute(tag, 'width'));
    const level = Number(readAttribute(tag, 'outlineLevel') ?? 0);
    sheet.columns.push({
      first: Number(readAttribute(tag, 'min')) - 1,
      last: Number(readAttribute(tag, 'max')) - 1,
      style: Number(readAttribute(tag, 'style') ?? 0),
      ...(width > 0 && { width }),
      ...(enabled(readAttribute(tag, 'hidden') ?? undefined) && { hidden: true }),
      ...(level > 0 && { level }),
      ...(enabled(readAttribute(tag, 'collapsed') ?? undefined) && { collapsed: true }),
    });
  }
  if (start < 0) return sheet;
  let rowIndex = -1;
  let columnIndex = -1;
  let row = emptyRow();
  for (const [tag, name] of xml.slice(start).matchAll(/<(?:\w+:)?(row|c)\b[^>]*>/g)) {
    if (name === 'row') {
      rowIndex = Number(readAttribute(tag, 'r') ?? rowIndex + 2) - 1;
      columnIndex = -1;
      const height = Number(readAttribute(tag, 'ht'));
      const level = Number(readAttribute(tag, 'outlineLevel') ?? 0);
      row = {
        style: enabled(readAttribute(tag, 'customFormat') ?? undefined) ? Number(readAttribute(tag, 's') ?? 0) : 0,
        cells: new Map(),
        ...(height > 0 && { height }),
        ...(enabled(readAttribute(tag, 'customHeight') ?? undefined) && { custom: true }),
        ...(enabled(readAttribute(tag, 'hidden') ?? undefined) && { hidden: true }),
        ...(level > 0 && { level }),
        ...(enabled(readAttribute(tag, 'collapsed') ?? undefined) && { collapsed: true }),
      };
      sheet.rows.set(rowIndex, row);
      continue;
    }
    const letters = /^[A-Z]+/.exec(readAttribute(tag, 'r') ?? '')?.[0];
    columnIndex = letters ? columnNumber(letters) : columnIndex + 1;
    row.cells.set(columnIndex, Number(readAttribute(tag, 's') ?? 0));
  }
  return sheet;
}

export async function readXlsxLooks(zip: JSZip, locale = 'viVN'): Promise<BookLooks> {
  const { theme, normal } = await readWorkbookFonts(zip, locale);
  const root = parseXml(await zip.file('xl/styles.xml')?.async('string') ?? '').children[0];
  const codes = new Map(childrenOf(child(root, 'numFmts'), 'numFmt').map(({ attrs }) => [Number(attrs.numFmtId), attrs.formatCode ?? '']));
  const fonts = childrenOf(child(root, 'fonts'), 'font').map((node) => lookFont(node, theme, child(node, 'scheme') && child(node, 'scheme')!.attrs.val === 'minor' && !child(node, 'name') ? normal.name : undefined));
  const fills = childrenOf(child(root, 'fills'), 'fill').map((node) => lookFill(node, theme));
  const borders = childrenOf(child(root, 'borders'), 'border').map((node) => lookBorder(node, theme));
  const styles = childrenOf(child(root, 'cellXfs'), 'xf').map((node): Look => {
    const fill = fills[Number(node.attrs.fillId ?? 0)];
    const border = borders[Number(node.attrs.borderId ?? 0)];
    const alignment = lookAlignment(child(node, 'alignment'));
    const protection = child(node, 'protection')?.attrs;
    const id = Number(node.attrs.numFmtId ?? 0);
    const code = codes.get(id);
    return {
      font: fonts[Number(node.attrs.fontId ?? 0)] ?? { ...DEFAULT_FONT },
      format: { id, ...(code && { code }) },
      ...(fill && { fill }),
      ...(border && { border }),
      ...(alignment && { alignment }),
      ...(protection?.locked !== undefined && !enabled(protection.locked) && { unlocked: true }),
      ...(enabled(protection?.hidden) && { hidden: true }),
    };
  });
  const workbook = await zip.file('xl/workbook.xml')?.async('string') ?? '';
  const names = childrenOf(child(parseXml(workbook).children[0], 'sheets'), 'sheet').map(({ attrs }) => attrs.name ?? '');
  const sheets = new Map<string, SheetLook>();
  for (const [index, path] of (await worksheetPaths(zip)).entries()) {
    const xml = path && await zip.file(path)?.async('string');
    if (xml) sheets.set(names[index], sheetLook(xml));
  }
  return { styles: styles.length ? styles : [defaultLook()], sheets };
}

export type LookParts = { fonts: LookFont[]; fills: LookFill[]; borders: LookBorder[]; formats: { id: number; code: string }[]; styles: { look: Look; font: number; fill: number; border: number; format: number }[] };

export function lookParts(looks: readonly Look[]): LookParts {
  const table = <T>(...initial: T[]) => {
    const list = [...initial];
    const known = new Map(list.map((item, index) => [JSON.stringify(item), index]));
    return { list, add: (item: T) => {
      const key = JSON.stringify(item);
      let index = known.get(key);
      if (index === undefined) known.set(key, index = list.push(item) - 1);
      return index;
    } };
  };
  const fonts = table<LookFont>();
  const fills = table<LookFill>({ pattern: 'none' }, { pattern: 'gray125' });
  const borders = table<LookBorder>({});
  const codes = table<string>();
  const styles = looks.map((look) => ({
    look,
    font: fonts.add(look.font),
    fill: look.fill ? fills.add(look.fill) : 0,
    border: look.border ? borders.add(look.border) : 0,
    format: look.format.code ? CUSTOM_FORMAT + codes.add(look.format.code) : look.format.id,
  }));
  return { fonts: fonts.list, fills: fills.list, borders: borders.list, formats: codes.list.map((code, index) => ({ id: CUSTOM_FORMAT + index, code })), styles };
}

const colorXml = (name: string, color: string | undefined) => (color ? `<${name} rgb="${toArgb(color)}"/>` : '');

const fontXml = (font: LookFont) => `<font>${font.bold ? '<b/>' : ''}${font.italic ? '<i/>' : ''}${font.strike ? '<strike/>' : ''}${font.underline ? `<u${font.underline === 'single' ? '' : ` val="${font.underline}"`}/>` : ''}${font.script ? `<vertAlign val="${font.script}"/>` : ''}<sz val="${font.size}"/>${colorXml('color', font.color)}<name val="${escapeXml(font.name)}"/></font>`;
const fillXml = (fill: LookFill) => `<fill><patternFill patternType="${fill.pattern}">${colorXml('fgColor', fill.front)}${colorXml('bgColor', fill.back)}</patternFill></fill>`;
const borderXml = (border: LookBorder) => `<border${border.up ? ' diagonalUp="1"' : ''}${border.down ? ' diagonalDown="1"' : ''}>${BORDER_SIDES.map((side) => (border[side] ? `<${side} style="${border[side].style}">${colorXml('color', border[side].color)}</${side}>` : `<${side}/>`)).join('')}</border>`;

function alignmentXml(alignment: LookAlignment) {
  const attributes: Record<string, string | number | undefined> = {
    horizontal: alignment.horizontal, vertical: alignment.vertical, textRotation: alignment.rotation, wrapText: alignment.wrap ? 1 : undefined,
    indent: alignment.indent, shrinkToFit: alignment.shrink ? 1 : undefined, readingOrder: alignment.readingOrder,
  };
  return `<alignment${Object.entries(attributes).filter(([, value]) => value !== undefined).map(([name, value]) => ` ${name}="${value}"`).join('')}/>`;
}

function stylesXml(looks: readonly Look[]) {
  const parts = lookParts(looks);
  const list = (name: string, items: string[]) => (items.length ? `<${name} count="${items.length}">${items.join('')}</${name}>` : '');
  const xf = ({ look, font, fill, border, format }: LookParts['styles'][number]) => {
    const body = `${look.alignment ? alignmentXml(look.alignment) : ''}${look.unlocked || look.hidden ? `<protection${look.unlocked ? ' locked="0"' : ''}${look.hidden ? ' hidden="1"' : ''}/>` : ''}`;
    return `<xf numFmtId="${format}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"${format ? ' applyNumberFormat="1"' : ''}${font ? ' applyFont="1"' : ''}${fill ? ' applyFill="1"' : ''}${border ? ' applyBorder="1"' : ''}${look.alignment ? ' applyAlignment="1"' : ''}${look.unlocked || look.hidden ? ' applyProtection="1"' : ''}>${body}</xf>`;
  };
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${[
    list('numFmts', parts.formats.map(({ id, code }) => `<numFmt numFmtId="${id}" formatCode="${escapeXml(code)}"/>`)),
    list('fonts', parts.fonts.map(fontXml)),
    list('fills', parts.fills.map(fillXml)),
    list('borders', parts.borders.map(borderXml)),
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    list('cellXfs', parts.styles.map(xf)),
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/>',
  ].join('')}</styleSheet>`;
}

export const columnLetters = (index: number): string => (index < 0 ? '' : columnLetters(Math.floor(index / 26) - 1) + String.fromCharCode(65 + index % 26));

function columnXml(column: ColumnLook, defaultWidth = 9.140625) {
  return `<col min="${column.first + 1}" max="${column.last + 1}" width="${column.width ?? defaultWidth}"${column.style ? ` style="${column.style}"` : ''}${column.hidden ? ' hidden="1"' : ''}${column.width ? ' customWidth="1"' : ''}${column.level ? ` outlineLevel="${column.level}"` : ''}${column.collapsed ? ' collapsed="1"' : ''}/>`;
}

function rowXml(index: number, row: RowLook | undefined, body: string) {
  const attributes = row ? `${row.style ? ` s="${row.style}" customFormat="1"` : ''}${row.height ? ` ht="${row.height}"` : ''}${row.hidden ? ' hidden="1"' : ''}${row.custom ? ' customHeight="1"' : ''}${row.level ? ` outlineLevel="${row.level}"` : ''}${row.collapsed ? ' collapsed="1"' : ''}` : '';
  return `<row r="${index + 1}"${attributes}>${body}</row>`;
}

function styledSheet(xml: string, look: SheetLook) {
  const data = /<sheetData\b[^>]*?(?:\/>|>([\s\S]*?)<\/sheetData>)/.exec(xml);
  if (!data) return xml;
  const written = new Map<number, Map<number, string>>();
  for (const [, tag, body] of (data[1] ?? '').matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const cells = new Map<number, string>();
    for (const [cell] of (body ?? '').matchAll(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)) cells.set(columnNumber(/\br="([A-Z]+)/.exec(cell)?.[1] ?? 'A'), cell);
    written.set(Number(/\br="(\d+)"/.exec(tag)?.[1]) - 1, cells);
  }
  const rows = [...new Set([...written.keys(), ...look.rows.keys()])].sort((a, b) => a - b).map((index) => {
    const row = look.rows.get(index);
    const cells = new Map(written.get(index));
    for (const [column, cell] of cells) cells.set(column, writeAttribute(cell, 's', String(row?.cells.get(column) ?? row?.style ?? 0)));
    for (const [column, style] of row?.cells ?? []) if (style && !cells.has(column)) cells.set(column, `<c r="${columnLetters(column)}${index + 1}" s="${style}"/>`);
    return rowXml(index, row, [...cells].sort(([a], [b]) => a - b).map(([, cell]) => cell).join(''));
  });
  const head = xml.slice(0, data.index).replace(/<cols>[\s\S]*?<\/cols>|<cols\/>/, '').replace(/<sheetFormatPr\b[^>]*\/>/, '');
  const format = `<sheetFormatPr${look.defaultWidth ? ` defaultColWidth="${look.defaultWidth}"` : ''} defaultRowHeight="${look.defaultHeight ?? 15}"${look.defaultHeight && look.defaultHeight !== 15 ? ' customHeight="1"' : ''}/>`;
  const columns = look.columns.length ? `<cols>${look.columns.map((column) => columnXml(column, look.defaultWidth)).join('')}</cols>` : '';
  return `${head}${format}${columns}<sheetData>${rows.join('')}</sheetData>${xml.slice(data.index + data[0].length)}`;
}

export async function writeXlsxLooks(zip: JSZip, looks: BookLooks) {
  const workbook = await zip.file('xl/workbook.xml')?.async('string') ?? '';
  const names = childrenOf(child(parseXml(workbook).children[0], 'sheets'), 'sheet').map(({ attrs }) => attrs.name ?? '');
  for (const [index, path] of (await worksheetPaths(zip)).entries()) {
    const look = looks.sheets.get(names[index]);
    const xml = path && await zip.file(path)?.async('string');
    if (xml) zip.file(path, styledSheet(xml, look ?? { columns: [], rows: new Map() }));
  }
  zip.file('xl/styles.xml', stylesXml(looks.styles));
}

const HORIZONTAL: Record<string, number> = { left: 1, fill: 1, center: 2, centerContinuous: 2, right: 3, justify: 4, distributed: 6 };
const VERTICAL: Record<string, number> = { top: 1, center: 2, justify: 2, distributed: 2 };

export function lookCellStyle(look: Look): CellStyle {
  const style: CellStyle = { ff: look.font.name, fs: look.font.size };
  if (look.font.bold) style.bl = 1;
  if (look.font.italic) style.it = 1;
  if (look.font.underline) style.ul = { s: 1 };
  if (look.font.strike) style.st = { s: 1 };
  if (look.font.color) style.cl = { rgb: look.font.color };
  const background = look.fill && (look.fill.pattern === 'solid' ? look.fill.front : look.fill.front ?? look.fill.back);
  if (background) style.bg = { rgb: background };
  if (look.border) {
    const bd: NonNullable<CellStyle['bd']> = {};
    for (const [side, key] of [['left', 'l'], ['right', 'r'], ['top', 't'], ['bottom', 'b']] as const) {
      const line = look.border[side];
      if (line) bd[key] = { s: BORDER_TO_UNIVER[line.style] ?? 1, cl: { rgb: line.color ?? '#000000' } };
    }
    if (Object.keys(bd).length) style.bd = bd;
  }
  const horizontal = HORIZONTAL[look.alignment?.horizontal ?? ''];
  if (horizontal) style.ht = horizontal;
  style.vt = VERTICAL[look.alignment?.vertical ?? ''] ?? 3;
  if (look.alignment?.wrap) style.tb = 3;
  return style;
}
