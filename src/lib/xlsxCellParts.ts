import type JSZip from 'jszip';
import type { CellStyle, SheetData, WorkbookData } from './sheetTypes';
import { shiftRange, type ShiftContext } from './sheetShift';
import { columnNumber, parseArea } from './xlsxFormula';
import { readAttribute, writeAttribute } from './xlsxRewrite';
import { worksheetPaths } from './xlsmPackage';

const QUOTE_KEY = 'office23Quote';
export const ARRAY_KEY = 'office23Array';
const CELL_FORMATS = /<cellXfs\b[^>]*>[\s\S]*?<\/cellXfs>/;
const CELL_FORMAT = /<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g;

const position = (ref: string): [number, number] | null => {
  const match = /^([A-Z]+)(\d+)$/.exec(ref);
  return match && [Number(match[2]) - 1, columnNumber(match[1])];
};

export const quotedFormats = (styles: string | undefined) =>
  new Set([...(CELL_FORMATS.exec(styles ?? '')?.[0].matchAll(CELL_FORMAT) ?? [])].flatMap(([format], index) => (/^(?:1|true)$/.test(readAttribute(format, 'quotePrefix') ?? '') ? [index] : [])));

export function markQuotedCells(sheet: SheetData, xml: string, quoted: ReadonlySet<number>) {
  if (!quoted.size) return;
  for (const [tag] of xml.matchAll(/<c\b[^>]*>/g)) {
    if (!quoted.has(Number(readAttribute(tag, 's') ?? -1))) continue;
    const at = position(readAttribute(tag, 'r') ?? '');
    const cell = at && sheet.cellData[at[0]]?.[at[1]];
    if (cell && !cell.f && typeof cell.v === 'string') cell.custom = { ...cell.custom, [QUOTE_KEY]: 1 };
  }
}

export async function writeQuotedCells(zip: JSZip, data: WorkbookData) {
  const paths = await worksheetPaths(zip);
  const added = new Map<number, number>();
  const styles = await zip.file('xl/styles.xml')?.async('string') ?? '';
  const formats = [...(CELL_FORMATS.exec(styles)?.[0].matchAll(CELL_FORMAT) ?? [])].map(([format]) => format);
  if (!formats.length) return;
  for (const [index, id] of data.sheetOrder.filter((key) => data.sheets[key]).entries()) {
    const { cellData } = data.sheets[id];
    if (!Object.values(cellData ?? {}).some((row) => Object.values(row ?? {}).some((cell) => cell?.custom?.[QUOTE_KEY]))) continue;
    const xml = await zip.file(paths[index])?.async('string');
    if (!xml) continue;
    zip.file(paths[index], xml.replace(/<c\b[^>]*>/g, (tag) => {
      const at = position(readAttribute(tag, 'r') ?? '');
      const cell = at && cellData[at[0]]?.[at[1]];
      if (!cell?.custom?.[QUOTE_KEY] || cell.f || cell.si || typeof cell.v !== 'string') return tag;
      const format = Number(readAttribute(tag, 's') ?? 0);
      if (!formats[format]) return tag;
      if (!added.has(format)) added.set(format, formats.length + added.size);
      return writeAttribute(tag, 's', String(added.get(format)));
    }));
  }
  if (!added.size) return;
  const extra = [...added.keys()].map((format) => writeAttribute(formats[format], 'quotePrefix', '1')).join('');
  zip.file('xl/styles.xml', styles.replace(CELL_FORMATS, (list) => writeAttribute(list.replace('</cellXfs>', () => `${extra}</cellXfs>`), 'count', String(formats.length + added.size))));
}

export function arrayRanges(sheet: SheetData) {
  const claimed = new Set<string>();
  return (row: number, column: number): [number, number] | undefined => {
    const size = sheet.cellData[row]?.[column]?.custom?.[ARRAY_KEY];
    if (!Array.isArray(size) || !size.every((value) => Number.isInteger(value) && value > 0)) return undefined;
    const [rows, columns] = size as [number, number];
    const [bottom, right] = [row + rows - 1, column + columns - 1];
    if (bottom >= sheet.rowCount || right >= sheet.columnCount) return undefined;
    if (sheet.mergeData?.some((merge) => merge.startRow <= bottom && merge.endRow >= row && merge.startColumn <= right && merge.endColumn >= column)) return undefined;
    const covered: string[] = [];
    for (let r = row; r <= bottom; r += 1) {
      for (let c = column; c <= right; c += 1) {
        const cell = sheet.cellData[r]?.[c];
        const taken = (r !== row || c !== column) && cell && (cell.f || cell.si || cell.p || (cell.v !== undefined && cell.v !== null && cell.v !== ''));
        if (taken || claimed.has(`${r}:${c}`)) return undefined;
        covered.push(`${r}:${c}`);
      }
    }
    covered.forEach((key) => claimed.add(key));
    return [rows, columns];
  };
}

export type SourceDataTable = { formula: string; results: number };

function resultsOf(sheet: SheetData, ref: string): number | null {
  const area = parseArea(ref);
  if (!area) return null;
  let hash = 2166136261;
  for (let row = area.start.row; row <= area.end.row; row += 1) {
    for (let column = area.start.column; column <= area.end.column; column += 1) {
      const cell = sheet.cellData[row]?.[column];
      if (cell?.f || cell?.si) return null;
      for (const char of `${cell?.v ?? ''}\u0000`) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
    }
  }
  return hash;
}

export function readDataTables(sheet: SheetData, xml: string): SourceDataTable[] {
  return [...xml.matchAll(/<f\b[^>]*\bt="dataTable"[^>]*>/g)].flatMap(([tag]) => {
    const results = resultsOf(sheet, readAttribute(tag, 'ref') ?? '');
    return results === null ? [] : [{ formula: tag.replace(/\s*\/?>$/, '/>'), results }];
  });
}

export function restoreDataTables(xml: string, sheet: SheetData, tables: SourceDataTable[] | undefined, { own }: ShiftContext): string {
  let result = xml;
  for (const { formula, results } of tables ?? []) {
    let moved: string | null = formula;
    for (const name of ['ref', 'r1', 'r2']) {
      const from = readAttribute(formula, name);
      const to = from && shiftRange(from, own);
      if (from && !to) moved = null;
      else if (moved && to) moved = writeAttribute(moved, name, to);
    }
    const ref = moved && readAttribute(moved, 'ref');
    if (!moved || !ref || resultsOf(sheet, ref) !== results) continue;
    const cell = new RegExp(`(<c\\b[^>]*\\br="${ref.split(':')[0]}"[^>]*>)(<v>)`);
    result = result.replace(cell, (whole, open: string, value: string) => (readAttribute(open, 't') === 's' ? whole : open + moved + value));
  }
  return result;
}

const PLAIN_STYLE: Record<string, unknown> = {
  bl: 0, it: 0, ul: { s: 0 }, st: { s: 0 }, va: 1, cl: { rgb: '#000000' }, bg: { rgb: '' }, ht: 0, vt: 0, tb: 0, tr: { a: 0 }, pd: { t: 0, b: 2, l: 2, r: 2 }, stf: 0, n: { pattern: 'General' },
};

export const resetStyle = (keys: string[], normal: CellStyle = {}): CellStyle =>
  Object.fromEntries(keys.flatMap((key) => {
    const value = normal[key as keyof CellStyle] ?? PLAIN_STYLE[key];
    return value === undefined && key !== 'bd' ? [] : [[key, structuredClone(value ?? null)]];
  }));

export function ownStyle(style: CellStyle | undefined, column: CellStyle | undefined, normal: CellStyle): CellStyle | undefined {
  if (!column) return style;
  const missing = Object.keys(column).filter((key) => style?.[key as keyof CellStyle] === undefined);
  return missing.length ? { ...style, ...resetStyle(missing, normal) } : style;
}

export function columnLook(style: CellStyle | undefined, normal: CellStyle): CellStyle | undefined {
  const entries = Object.entries(style ?? {}).filter(([key, value]) => value !== (normal[key as keyof CellStyle] ?? PLAIN_STYLE[key]));
  return entries.length ? Object.fromEntries(entries) as CellStyle : undefined;
}
