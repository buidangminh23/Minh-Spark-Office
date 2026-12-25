import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { orderPackage } from './ooxmlOrder';
import { buildVbaProject, extractWorkbookVba, fromBase64, readVbaProject, updateVbaProject } from './vbaProject';
import { RECORDED_VBA_MODULE, addMinhBundle, addVbaProject, readCodeNames, readMinhBundle, worksheetPaths } from './xlsmPackage';
import { readSheetObjects } from './formButtons';
import { applyCenterAcross, isCenterAcrossMerge } from './centerAcross';
import { captureSourcePackage, restoreSourcePackage, valuePackage, writeRelativeTargets, type MovedFormulas } from './xlsxPreserve';
import { OUTLINE_KEY, TAIL_COLUMNS_KEY, VERY_HIDDEN_KEY, ZERO_HEIGHT_KEY, attachWorkbookExtras, definedNamesOf, excelColumnPixels, excelDigitWidth, excelFontName, readWorkbookFonts, type TailColumns, type WorkbookFonts } from './xlsxExtras';
import type { CellStyle, CellValue, ImportTruncation, SheetData, WorkbookData } from './sheetTypes';
import { ARRAY_KEY, arrayRanges, columnLook, ownStyle, writeQuotedCells } from './xlsxCellParts';
import { attachCellLinks, holdsLinkText, linkUrl, setCellLink } from './xlsxLinks';
import { emptySheet, uid } from './workbookBasics';
import { xmlSafeText } from './xmlText';
import { EXCEL_EPOCH, MAX_CELL_TEXT, cellTooLong, escapeCellText, MAX_IMPORT_COLS, MAX_IMPORT_ROWS, delimitedCellValue, importedFontFamily, normalizeHexColor, resolveCellStyle, toNfc } from './xlsxShared';
import { inferDelimitedRows, readDelimitedTable } from './delimitedTable';
import { isOleFile, openOfficeZip, openSpreadsheetPackage } from './openOfficeZip';
import { MAX_SHEET_COLUMN, MAX_SHEET_ROW, formulaFromExcel, formulaToExcel, joinFormula, needsArrayEvaluation, offsetFormula, tokenizeFormula } from './xlsxFormula';
import { readAxis, shiftFormula } from './sheetShift';
import { lookCellStyle, type SheetLook } from './bookLooks';
import { readXlsbLooks } from './xlsbStyles';
import { readFileRules } from './bookRules';
import { DATE_1904_OFFSET, calendarFormat, rebaseCellFormulas, rebasePackageDates, workbookUses1904 } from './dateSystem1904';
import { attachBookRules } from './xlsxRuleXml';
import { attachShownRules, type ShownRules } from './xlsxShownRules';
import { writeWorkbookResources } from './xlsxResources';
import { attachSheetJsExtras, readWithSheetJs, spreadsheetReadError } from './sheetJsReader';
import { readNamedTables, writeTableNames } from './sheetTables';
import { writeTableParts } from './sheetTableParts';
import { withOutlineLevels, writePageSetup } from './xlsxPageSetup';
import { BORDER_FROM_UNIVER, BORDER_TO_UNIVER, readColor, readFillColor, toArgb } from './xlsxColors';
import { binaryNumberFormat, exportedNumberFormat, importedNumberFormat, nameBuiltInFormats, restoreBuiltInFormats } from './xlsxSystemFormats';

export { applyTint } from './xlsxColors';

const H_ALIGN_TO_UNIVER: Record<string, number> = { left: 1, center: 2, right: 3, justify: 4, fill: 1, centerContinuous: 2, distributed: 6 };
const H_ALIGN_FROM_UNIVER: Record<number, ExcelJS.Alignment['horizontal']> = { 1: 'left', 2: 'center', 3: 'right', 4: 'justify', 5: 'justify', 6: 'distributed' };
const V_ALIGN_TO_UNIVER: Record<string, number> = { top: 1, middle: 2, bottom: 3, justify: 2, distributed: 2 };
const V_ALIGN_FROM_UNIVER: Record<number, ExcelJS.Alignment['vertical']> = { 1: 'top', 2: 'middle', 3: 'bottom' };

const dateToSerial = (date: Date) => (date.getTime() - EXCEL_EPOCH) / 86400000;

const INDENT_PIXELS = 9;
const CELL_PADDING = 2;
const DOUBLE_UNDERLINE = 10;
const PROTECTION_KEY = 'office23Protection';
const LINE_STYLE_KEY = 'office23LineStyle';

function fontStyle(font: Partial<ExcelJS.Font> | undefined, { families, normal, theme }: WorkbookFonts): CellStyle {
  const style: CellStyle = {};
  if (font) {
    const family = excelFontName(font, families);
    if (family) style.ff = importedFontFamily(family);
    if (font.size) style.fs = font.size;
    if (font.bold || normal.bold) style.bl = font.bold ? 1 : 0;
    if (font.italic || normal.italic) style.it = font.italic ? 1 : 0;
    if (font.underline) style.ul = { s: 1, ...(/^double/.test(String(font.underline)) && { t: DOUBLE_UNDERLINE }) };
    if (font.strike) style.st = { s: 1 };
    if (font.vertAlign === 'superscript') style.va = 3;
    if (font.vertAlign === 'subscript') style.va = 2;
    const color = readColor(font.color, theme);
    if (color && color.toUpperCase() !== '#000000') style.cl = { rgb: color };
  }
  return style;
}

function richTextDocument(parts: ExcelJS.RichText[], cell: ExcelJS.Cell, fonts: WorkbookFonts): CellValue['p'] | undefined {
  const base = fontStyle(cell.font, fonts);
  const textRuns: { st: number; ed: number; ts: CellStyle }[] = [];
  let stream = '';
  for (const part of parts) {
    const text = toNfc(part.text).replace(/\r\n?|\n/g, '\r');
    if (!text) continue;
    textRuns.push({ st: stream.length, ed: stream.length + text.length, ts: part.font ? fontStyle(part.font, fonts) : base });
    stream += text;
  }
  const plain = JSON.stringify(base);
  if (textRuns.every((run) => JSON.stringify(run.ts) === plain)) return undefined;
  const dataStream = `${stream}\r\n`;
  const paragraphs = [...dataStream.matchAll(/\r/g)].map((match) => ({ startIndex: match.index }));
  return { id: `xl-rich-${cell.address}`, documentStyle: {}, body: { dataStream, textRuns, paragraphs } };
}

function richTextValue(cell: CellValue, base: CellStyle | undefined): ExcelJS.CellValue {
  const text = cell.p!.body!.dataStream!.replace(/\r\n$/, '');
  const clean = (part: string) => xmlSafeText(part).replace(/\r/g, '\n');
  const runs = (cell.p!.body!.textRuns ?? []).filter((run) => run.ts && run.st < run.ed && run.st < text.length).sort((a, b) => a.st - b.st);
  if (!runs.length) return clean(text);
  const plain = JSON.stringify(excelFont(base ?? {}));
  if (runs[0].st === 0 && runs.every((run, index) => run.ed >= (runs[index + 1]?.st ?? text.length) && JSON.stringify(excelFont({ ff: base?.ff, fs: base?.fs, ...run.ts })) === plain)) return clean(text);
  const richText: ExcelJS.RichText[] = [];
  const add = (start: number, end: number, style: CellStyle | undefined) => {
    if (end <= start) return;
    const font = excelFont(style ? { ff: base?.ff, fs: base?.fs, ...style } : base ?? {});
    richText.push({ text: clean(text.slice(start, end)), ...(Object.keys(font).length && { font }) } as ExcelJS.RichText);
  };
  let position = 0;
  for (const run of runs) {
    const start = Math.max(position, run.st);
    const end = Math.min(run.ed, text.length);
    add(position, start, undefined);
    add(start, end, run.ts);
    position = Math.max(position, end);
  }
  add(position, text.length, undefined);
  return { richText };
}

function excelFont(style: CellStyle): Partial<ExcelJS.Font> {
  const font: Partial<ExcelJS.Font> = {};
  if (style.ff) font.name = style.ff;
  if (style.fs) font.size = style.fs;
  if (style.bl) font.bold = true;
  if (style.it) font.italic = true;
  if (style.ul?.s) font.underline = style.ul.t === DOUBLE_UNDERLINE ? 'double' : true;
  if (style.st?.s) font.strike = true;
  if (style.va === 3) font.vertAlign = 'superscript';
  if (style.va === 2) font.vertAlign = 'subscript';
  const color = toArgb(style.cl?.rgb);
  if (color) font.color = { argb: color };
  return font;
}

function styleFromExcel(cell: Pick<ExcelJS.Style, 'font' | 'fill' | 'alignment' | 'border' | 'numFmt'>, fonts: WorkbookFonts): CellStyle | undefined {
  const { theme } = fonts;
  const style = fontStyle(cell.font, fonts);
  const fill = cell.fill as ExcelJS.FillPattern | undefined;
  if (fill && fill.type === 'pattern' && fill.pattern !== 'none') {
    const color = readFillColor(fill.fgColor, theme) ?? (fill.pattern === 'solid' ? undefined : readFillColor(fill.bgColor, theme));
    if (color) style.bg = { rgb: color };
  }
  const alignment = cell.alignment;
  if (alignment) {
    if (alignment.horizontal && H_ALIGN_TO_UNIVER[alignment.horizontal]) style.ht = H_ALIGN_TO_UNIVER[alignment.horizontal];
    if (alignment.vertical && V_ALIGN_TO_UNIVER[alignment.vertical]) style.vt = V_ALIGN_TO_UNIVER[alignment.vertical];
    if (alignment.wrapText) style.tb = 3;
    if (alignment.shrinkToFit) style.stf = 1;
    if (typeof alignment.textRotation === 'number' && alignment.textRotation) style.tr = { a: -alignment.textRotation };
    if (alignment.textRotation === 'vertical') style.tr = { a: 0, v: 1 };
    if (alignment.indent && alignment.indent > 0) style.pd = { t: 0, b: CELL_PADDING, l: CELL_PADDING, r: CELL_PADDING, [alignment.horizontal === 'right' ? 'r' : 'l']: CELL_PADDING + Math.round(alignment.indent) * INDENT_PIXELS };
  }
  const border = cell.border;
  if (border) {
    const bd: NonNullable<CellStyle['bd']> = {};
    for (const [side, key] of [['top', 't'], ['bottom', 'b'], ['left', 'l'], ['right', 'r']] as const) {
      const item = border[side];
      if (item?.style) bd[key] = { s: BORDER_TO_UNIVER[item.style] ?? 1, cl: { rgb: readColor(item.color, theme) ?? '#000000' } };
    }
    const diagonal = border.diagonal as (Partial<ExcelJS.Border> & { up?: boolean; down?: boolean }) | undefined;
    if (diagonal?.style) {
      const line = { s: BORDER_TO_UNIVER[diagonal.style] ?? 1, cl: { rgb: readColor(diagonal.color, theme) ?? '#000000' } };
      if (diagonal.down) bd.tl_br = line;
      if (diagonal.up) bd.bl_tr = line;
    }
    if (Object.keys(bd).length) style.bd = bd;
  }
  if (cell.numFmt && cell.numFmt !== 'General') style.n = importedNumberFormat(cell.numFmt);
  return Object.keys(style).length ? style : undefined;
}

const FORMULA_GENERAL = { pattern: 'General' };

const isArrayFormula = (value: unknown): value is { shareType: 'array'; ref: string } => (value as { shareType?: string } | null)?.shareType === 'array';

function releaseSpillRange(sheet: SheetData, ref: string) {
  const range = XLSX.utils.decode_range(ref);
  if (range.s.r === range.e.r && range.s.c === range.e.c) return;
  const endRow = Math.min(range.e.r, sheet.rowCount - 1);
  const endColumn = Math.min(range.e.c, sheet.columnCount - 1);
  for (let r = range.s.r; r <= endRow; r += 1) {
    for (let c = range.s.c; c <= endColumn; c += 1) {
      const cell = sheet.cellData[r]?.[c];
      if (!cell || (cell.f && (r !== range.s.r || c !== range.s.c))) continue;
      delete cell.v;
      delete cell.t;
      if (!Object.keys(cell).length) delete sheet.cellData[r][c];
    }
  }
}

const isoSerial = (text: string) => {
  const parts = /^(\d{4}-\d{2}-\d{2})?T?(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?/.exec(text);
  if (!parts || (!parts[1] && !parts[2])) return NaN;
  return dateToSerial(new Date(`${parts[1] ?? '1899-12-30'}T${parts[2] ?? '00:00'}Z`));
};

async function rawCellNumbers(zip: JSZip, path: string | undefined) {
  const xml = path ? await zip.file(path)?.async('string') : undefined;
  const values = new Map<string, { value: number; absolute: boolean }>();
  for (const [, attributes, body] of (xml ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const address = /\br="([A-Z]+\d+)"/.exec(attributes)?.[1];
    const type = /\bt="([^"]*)"/.exec(attributes)?.[1];
    const text = /<v\b[^>]*>([^<]*)<\/v>/.exec(body ?? '')?.[1];
    if (!address || !text || (type && type !== 'n' && type !== 'd')) continue;
    const value = type === 'd' ? isoSerial(text) : Number(text);
    if (Number.isFinite(value)) values.set(address, { value, absolute: type === 'd' });
  }
  return values;
}

function valueFromExcel(cell: ExcelJS.Cell): CellValue | null {
  const raw = cell.value;
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return { v: raw, t: 2 };
  if (typeof raw === 'string') return { v: toNfc(raw), t: ERROR_RESULT.test(raw) ? 4 : 1 };
  if (typeof raw === 'boolean') return { v: raw ? 1 : 0, t: 3 };
  if (raw instanceof Date) return { v: dateToSerial(raw), t: 2 };
  if (typeof raw === 'object') {
    if ('formula' in raw || 'sharedFormula' in raw) {
      const formula = cell.formula;
      const result = (raw as ExcelJS.CellFormulaValue).result;
      const value: CellValue = formula ? { f: `=${formulaFromExcel(formula, isArrayFormula(raw))}` } : {};
      if (result instanceof Date) { value.v = dateToSerial(result); value.t = 2; }
      else if (typeof result === 'number') { value.v = result; value.t = 2; }
      else if (typeof result === 'string') { value.v = toNfc(result); value.t = 1; }
      else if (typeof result === 'boolean') { value.v = result ? 1 : 0; value.t = 3; }
      else if (result && typeof result === 'object' && 'error' in result) value.v = String(result.error);
      return value;
    }
    if ((raw as { shareType?: string }).shareType) {
      const { result } = raw as { result?: ExcelJS.CellValue };
      return result === undefined ? null : valueFromExcel({ value: result } as ExcelJS.Cell);
    }
    if ('richText' in raw) return { v: toNfc(raw.richText.map((part) => part.text).join('')), t: 1 };
    if ('hyperlink' in raw) return { v: toNfc(String((raw as ExcelJS.CellHyperlinkValue).text ?? raw.hyperlink)), t: 1 };
    if ('error' in raw) return { v: String(raw.error), t: 1 };
  }
  return { v: toNfc(String(raw)), t: 1 };
}

type LinkedSheets = { reconcile?: (model: { worksheets?: { hyperlinks?: unknown[] }[] }, options: unknown) => void };

function keepLinkedValues(reader: unknown) {
  const target = reader as LinkedSheets;
  const reconcile = target.reconcile;
  if (typeof reconcile !== 'function') return;
  target.reconcile = function linked(model, options) {
    for (const sheet of model.worksheets ?? []) if (sheet?.hyperlinks) sheet.hyperlinks = [];
    return reconcile.call(this, model, options);
  };
}

const outlineLevel = (entry: { custom?: Record<string, unknown> } | null | undefined) => {
  const level = Number(entry?.custom?.[OUTLINE_KEY]);
  return Number.isInteger(level) && level > 0 && level <= 7 ? level : 0;
};

const lineStyleOf = (line: unknown) => {
  const { style } = line as { style?: Partial<ExcelJS.Style> };
  return style && Object.keys(style).length ? structuredClone(style) : undefined;
};

type DateCell = { address: string; value: CellValue; offset: number };

const recordTruncation = (data: WorkbookData, entry: ImportTruncation) => {
  if (entry.rows <= entry.keptRows && entry.columns <= entry.keptColumns) return;
  (data.importTruncation ??= []).push(entry);
};

const sheetJsContentExtent = (worksheet: XLSX.WorkSheet) => {
  let rows = 0;
  let columns = 0;
  for (const key of Object.keys(worksheet)) {
    if (key.startsWith('!')) continue;
    const cell = worksheet[key] as XLSX.CellObject | undefined;
    if (!cell || (cell.v === undefined && !cell.f)) continue;
    const address = XLSX.utils.decode_cell(key);
    rows = Math.max(rows, address.r + 1);
    columns = Math.max(columns, address.c + 1);
  }
  return { rows, columns };
};

const MAX_STYLED_COLUMNS = 512;

async function excelJsToWorkbook(buffer: ArrayBuffer, name: string, zip: JSZip): Promise<WorkbookData> {
  const workbook = new ExcelJS.Workbook();
  const data: WorkbookData = { id: uid('wb'), name, appVersion: '0.1.0', locale: 'viVN', styles: {}, sheetOrder: [], sheets: {} };
  nameBuiltInFormats(workbook.xlsx);
  keepLinkedValues(workbook.xlsx);
  const [fonts, , workbookXml] = await Promise.all([readWorkbookFonts(zip, data.locale), workbook.xlsx.load(buffer), zip.file('xl/workbook.xml')?.async('string')]);
  const date1904 = workbook.properties.date1904 || workbookUses1904(workbookXml ?? '');
  const { normal } = fonts;
  const digitWidth = excelDigitWidth(normal);
  data.defaultStyle = { ff: importedFontFamily(normal.name), fs: normal.size, ...(normal.bold && { bl: 1 }), ...(normal.italic && { it: 1 }) };
  const styleIds = new Map<string, string>();
  const styleRef = (style?: CellStyle) => {
    if (!style) return undefined;
    const key = JSON.stringify(style);
    let id = styleIds.get(key);
    if (!id) {
      id = `s${styleIds.size + 1}`;
      styleIds.set(key, id);
      data.styles[id] = style;
    }
    return id;
  };
  const dateCells = new Map<number, DateCell[]>();
  const spillRanges: { sheet: SheetData; spills: string[] }[] = [];
  workbook.eachSheet((worksheet) => {
    const rowLimit = Math.min(Math.max(worksheet.rowCount, 1), MAX_IMPORT_ROWS);
    let styledColumns = 0;
    worksheet.eachRow({ includeEmpty: true }, (row) => { styledColumns = Math.max(styledColumns, row.cellCount); });
    const colLimit = Math.min(Math.max(worksheet.columnCount, Math.min(styledColumns, MAX_STYLED_COLUMNS), 1), MAX_IMPORT_COLS);
    const sheet = emptySheet(worksheet.name, Math.max(rowLimit + 50, 1000), Math.max(colLimit + 5, 26));
    sheet.defaultStyle = data.defaultStyle;
    if (worksheet.properties.defaultRowHeight > 0) sheet.defaultRowHeight = worksheet.properties.defaultRowHeight * 4 / 3;
    sheet.defaultColumnWidth = worksheet.properties.defaultColWidth ? excelColumnPixels(worksheet.properties.defaultColWidth, digitWidth)
      : Math.ceil((8 * digitWidth + 5) / 8) * 8;
    if (worksheet.state && worksheet.state !== 'visible') sheet.hidden = 1;
    if (worksheet.state === 'veryHidden') sheet.custom = { ...sheet.custom, [VERY_HIDDEN_KEY]: 1 };
    const tab = readColor(worksheet.properties?.tabColor as ExcelJS.Color | undefined, fonts.theme);
    if (tab) sheet.tabColor = tab;
    const normalStyle = data.defaultStyle as CellStyle;
    const columnLooks = (worksheet.columns ?? []).slice(0, MAX_IMPORT_COLS).map((column) => { const line = lineStyleOf(column); return line && columnLook(styleFromExcel(line as ExcelJS.Style, fonts), normalStyle); });
    const spills: string[] = [];
    const dates: DateCell[] = [];
    let contentRows = 0;
    let contentColumns = 0;
    const continuous = new Map<number, Set<number>>();
    worksheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
      if (row.hasValues) {
        contentRows = Math.max(contentRows, rowNumber);
        if (row.cellCount > colLimit) {
          row.eachCell((cell, colNumber) => {
            if (cell.value !== null && cell.value !== undefined) contentColumns = Math.max(contentColumns, colNumber);
          });
        }
      }
      if (rowNumber > rowLimit) return;
      const r = rowNumber - 1;
      if (row.height) sheet.rowData[r] = { h: row.height * 4 / 3 };
      if (row.hidden) sheet.rowData[r] = { ...(sheet.rowData[r] ?? {}), hd: 1 };
      const lineStyle = lineStyleOf(row);
      if (lineStyle) sheet.rowData[r] = { ...(sheet.rowData[r] ?? {}), custom: { ...sheet.rowData[r]?.custom, [LINE_STYLE_KEY]: lineStyle } };
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        if (colNumber > colLimit) return;
        if (cell.alignment?.horizontal === 'centerContinuous' && !cell.isMerged) {
          if (!continuous.has(r)) continuous.set(r, new Set());
          continuous.get(r)!.add(colNumber - 1);
        }
        if (cell.isMerged && cell.master.address !== cell.address) {
          const style = styleRef(ownStyle(styleFromExcel(cell, fonts), columnLooks[colNumber - 1], normalStyle));
          if (style) (sheet.cellData[r] ??= {})[colNumber - 1] = { s: style };
          return;
        }
        const value = valueFromExcel(cell);
        if (isArrayFormula(cell.value)) spills.push(cell.value.ref);
        const calendar = calendarFormat(cell.numFmt ?? '');
        if (value && (cell.value instanceof Date || cell.result instanceof Date)) dates.push({ address: cell.address, value, offset: date1904 && calendar ? DATE_1904_OFFSET : 0 });
        if (date1904 && typeof value?.v === 'number' && (cell.value instanceof Date || cell.result instanceof Date)) {
          if (calendar && !workbook.properties.date1904) value.v += DATE_1904_OFFSET;
          if (!calendar && workbook.properties.date1904) value.v -= DATE_1904_OFFSET;
        }
        const look = ownStyle(styleFromExcel(cell, fonts), columnLooks[colNumber - 1], normalStyle);
        const style = styleRef(value?.f && !look?.n ? { ...look, n: FORMULA_GENERAL } : look);
        const unlocked = cell.protection?.locked === false;
        const concealed = cell.protection?.hidden === true;
        if (!value && !style && !unlocked) return;
        const entry: CellValue = value ?? {};
        if (style) entry.s = style;
        if (unlocked || concealed) entry.custom = { [PROTECTION_KEY]: { ...(unlocked && { unlocked: 1 }), ...(concealed && { hidden: 1 }) } };
        if (isArrayFormula(cell.value)) {
          const area = XLSX.utils.decode_range(cell.value.ref);
          const size = [area.e.r - area.s.r + 1, area.e.c - area.s.c + 1];
          if (size.some((length) => length > 1)) entry.custom = { ...entry.custom, [ARRAY_KEY]: size };
        }
        const rich = cell.value && typeof cell.value === 'object' && 'richText' in cell.value ? richTextDocument(cell.value.richText, cell, fonts) : undefined;
        if (rich) entry.p = rich;
        (sheet.cellData[r] ??= {})[colNumber - 1] = entry;
      });
    });
    spillRanges.push({ sheet, spills });
    if (dates.length) dateCells.set(data.sheetOrder.length, dates);
    const columns = worksheet.columns ?? [];
    const last = columns[MAX_SHEET_COLUMN];
    let extent = columns.length;
    if (last) {
      while (extent > 0 && columns[extent - 1].width === last.width && !columns[extent - 1].hidden === !last.hidden && (columns[extent - 1].outlineLevel ?? 0) === (last.outlineLevel ?? 0)) extent -= 1;
      const tail: TailColumns = { ...(last.width && { width: last.width }), ...(last.hidden && { hidden: true }) };
      if (tail.width || tail.hidden) sheet.custom = { ...sheet.custom, [TAIL_COLUMNS_KEY]: tail };
    }
    sheet.columnCount = Math.max(sheet.columnCount, Math.min(extent, MAX_IMPORT_COLS));
    columns.forEach((column, index) => {
      if (index >= sheet.columnCount) return;
      if (column.width) sheet.columnData[index] = { w: excelColumnPixels(column.width, digitWidth) };
      if (column.hidden) sheet.columnData[index] = { ...(sheet.columnData[index] ?? {}), hd: 1 };
      if (column.outlineLevel) sheet.columnData[index] = { ...(sheet.columnData[index] ?? {}), custom: { [OUTLINE_KEY]: column.outlineLevel } };
      if (columnLooks[index]) sheet.columnData[index] = { ...(sheet.columnData[index] ?? {}), s: columnLooks[index] };
      const lineStyle = lineStyleOf(column);
      if (lineStyle) sheet.columnData[index] = { ...(sheet.columnData[index] ?? {}), custom: { ...sheet.columnData[index]?.custom, [LINE_STYLE_KEY]: lineStyle } };
    });
    const merges = (worksheet.model as { merges?: string[] }).merges ?? [];
    for (const range of merges) {
      const decoded = XLSX.utils.decode_range(range);
      sheet.mergeData.push({ startRow: decoded.s.r, endRow: decoded.e.r, startColumn: decoded.s.c, endColumn: decoded.e.c });
    }
    applyCenterAcross(sheet, continuous);
    const view = worksheet.views?.[0] as (ExcelJS.WorksheetView & { xSplit?: number; ySplit?: number; showGridLines?: boolean; zoomScale?: number }) | undefined;
    if (view) {
      if (view.state === 'frozen' && (view.xSplit || view.ySplit)) {
        sheet.freeze = { xSplit: view.xSplit ?? 0, ySplit: view.ySplit ?? 0, startRow: view.ySplit ?? 0, startColumn: view.xSplit ?? 0 };
      }
      if (view.showGridLines === false) sheet.showGridlines = 0;
      if (view.zoomScale) sheet.zoomRatio = view.zoomScale / 100;
    }
    recordTruncation(data, { sheet: worksheet.name, rows: contentRows, columns: contentColumns, keptRows: rowLimit, keptColumns: colLimit });
    data.sheetOrder.push(sheet.id);
    data.sheets[sheet.id] = sheet;
  });
  if (!data.sheetOrder.length) throw new Error('Bảng tính không có trang tính.');
  const sheetPaths = dateCells.size ? await worksheetPaths(zip) : [];
  for (const [index, cells] of dateCells) {
    const numbers = await rawCellNumbers(zip, sheetPaths[index]);
    for (const { address, value, offset } of cells) {
      const raw = numbers.get(address);
      if (raw) { value.v = raw.value + (raw.absolute ? 0 : offset); value.t = 2; }
    }
  }
  if (date1904) rebaseCellFormulas(data);
  for (const { sheet, spills } of spillRanges) for (const ref of spills) releaseSpillRange(sheet, ref);
  return data;
}

function delimitedToWorkbook(buffer: ArrayBuffer, name: string, extension: string): WorkbookData {
  const table = readDelimitedTable(buffer, extension);
  const data: WorkbookData = { id: uid('wb'), name, appVersion: '0.1.0', locale: 'viVN', styles: {}, sheetOrder: [], sheets: {} };
  const rowLimit = Math.min(table.rows.length, MAX_IMPORT_ROWS);
  const colLimit = Math.min(table.columns, MAX_IMPORT_COLS);
  const sheet = emptySheet('Sheet1', Math.max(rowLimit + 50, 1000), Math.max(colLimit + 5, 26));
  recordTruncation(data, { sheet: sheet.name, rows: table.rows.length, columns: table.columns, keptRows: rowLimit, keptColumns: colLimit });
  const formatStyleIds = new Map<string, string>();
  inferDelimitedRows(table.rows.slice(0, rowLimit), colLimit).forEach((row, r) => {
    row.forEach((cell, c) => {
      if (cell.kind === 'text' && cell.value === '') return;
      const { value, format } = delimitedCellValue(cell);
      if (format) {
        let id = formatStyleIds.get(format);
        if (!id) {
          id = `n${formatStyleIds.size + 1}`;
          formatStyleIds.set(format, id);
          data.styles[id] = { n: { pattern: format } };
        }
        value.s = id;
      }
      (sheet.cellData[r] ??= {})[c] = value;
    });
  });
  data.sheetOrder.push(sheet.id);
  data.sheets[sheet.id] = sheet;
  return data;
}

const ODS_REFERENCE = /\[\$?([^[\].]+)\.(\$?[A-Za-z]{1,3}\$?\d+)(?::\$?(?:[^[\].]*\.)?(\$?[A-Za-z]{1,3}\$?\d+))?\]/g;
const MANGLED_ODS_RANGE = /(!\$[A-Z]{1,3})(\d+:\$[A-Z]{1,3}\$\d+)$/i;
const ODS_NAME = /(^|[^\w$.'!])\$([A-Za-z_][\w.]*)(?![\w$(])/g;

export const odsFormulaToExcel = (formula: string) =>
  formula
    .replace(ODS_REFERENCE, (_, sheet: string, from: string, to?: string) => `'${sheet.replaceAll("'", "''")}'!${from}${to ? `:${to}` : ''}`)
    .replace(ODS_NAME, (whole, lead: string, identifier: string) => (/^[A-Za-z]{1,3}\$?\d*$/.test(identifier) ? whole : lead + identifier));

const wholeAxisReferences = (formula: string, biff: boolean) => {
  const rows = biff ? /^(\$?[A-Z]{1,3})\$?1:(\$?[A-Z]{1,3})\$?65536$/i : /^(\$?[A-Z]{1,3})\$?1:(\$?[A-Z]{1,3})\$?1048576$/i;
  const columns = biff ? /^\$?A(\$?\d+):\$?IV(\$?\d+)$/i : /^\$?A(\$?\d+):\$?XFD(\$?\d+)$/i;
  return joinFormula(tokenizeFormula(formula).map((token) => {
    if (token.kind !== 'ref') return token;
    const prefix = token.prefix ?? '';
    return { ...token, text: prefix + token.text.slice(prefix.length).replace(rows, '$1:$2').replace(columns, '$1:$2') };
  }));
};

function applySheetLook(sheet: SheetData, look: SheetLook | undefined, styleId: (style: number) => string) {
  if (!look) return;
  for (const [index, row] of look.rows) {
    if (index >= sheet.rowCount) continue;
    if (row.height || row.hidden) sheet.rowData[index] = { ...(row.height && { h: Math.round(row.height * 4 / 3) }), ...(row.hidden && { hd: 1 as const }) };
    for (const [column, style] of row.cells) if (style && column < sheet.columnCount && !sheet.cellData[index]?.[column]) (sheet.cellData[index] ??= {})[column] = { s: styleId(style) };
  }
  for (const column of look.columns) {
    for (let index = column.first; index <= Math.min(column.last, sheet.columnCount - 1); index += 1) {
      if (column.width || column.hidden) sheet.columnData[index] = { ...(column.width && { w: Math.round(column.width * 7) }), ...(column.hidden && { hd: 1 as const }) };
    }
  }
}

async function attachBinaryVba(data: WorkbookData, workbook: XLSX.WorkBook, buffer: ArrayBuffer, extension: string) {
  try {
    const bytes = extension === 'xlsb' ? await (await openOfficeZip(buffer)).file('xl/vbaProject.bin')?.async('uint8array')
      : isOleFile(buffer) ? extractWorkbookVba(new Uint8Array(buffer)) : null;
    if (!bytes) return;
    const project = readVbaProject(bytes);
    project.workbookCodeName = workbook.Workbook?.WBProps?.CodeName || 'ThisWorkbook';
    project.sheetCodeNames = {};
    workbook.SheetNames.forEach((name, index) => {
      const codeName = workbook.Workbook?.Sheets?.[index]?.CodeName;
      if (codeName) project.sheetCodeNames![name] = codeName;
    });
    data.vba = project;
  } catch (error) {
    console.warn('VBA project could not be read:', error);
    data.vbaError = error instanceof Error ? error.message : String(error);
  }
}

async function sheetJsToWorkbook(buffer: ArrayBuffer, name: string, extension: string): Promise<WorkbookData> {
  const ods = extension === 'ods';
  const workbook = await readWithSheetJs(XLSX, buffer, extension, { cellFormula: true, cellNF: true, cellDates: false, cellStyles: true, raw: false, codepage: 65001 });
  const readFormula = (formula: string, array = true) => formulaFromExcel(wholeAxisReferences(ods ? odsFormulaToExcel(formula) : formula, extension === 'xls'), array);
  const data: WorkbookData = { id: uid('wb'), name, appVersion: '0.1.0', locale: 'viVN', styles: {}, sheetOrder: [], sheets: {} };
  const looks = extension === 'xlsb' ? await openOfficeZip(buffer).then((zip) => readXlsbLooks(zip, data.locale)).catch((error: unknown) => { console.warn('XLSB cell styles could not be read:', error); return null; }) : null;
  const lookStyles = looks?.styles.map(lookCellStyle);
  const styleIds = new Map<string, string>();
  const styleId = (style: CellStyle) => {
    const key = JSON.stringify(style);
    let id = styleIds.get(key);
    if (!id) {
      id = `n${styleIds.size + 1}`;
      styleIds.set(key, id);
      data.styles[id] = style;
    }
    return id;
  };
  const links: { entry: CellValue; target: string; tooltip?: string; id: string; sheetId: string }[] = [];
  for (const [index, sheetName] of workbook.SheetNames.entries()) {
    const worksheet = workbook.Sheets[sheetName];
    const range = worksheet['!ref'] ? XLSX.utils.decode_range(worksheet['!ref']) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
    const rowLimit = Math.min(range.e.r + 1, MAX_IMPORT_ROWS);
    const colLimit = Math.min(range.e.c + 1, MAX_IMPORT_COLS);
    const sheet = emptySheet(sheetName, Math.max(rowLimit + 50, 1000), Math.max(colLimit + 5, 26));
    const visibility = workbook.Workbook?.Sheets?.[index]?.Hidden;
    if (visibility) sheet.hidden = 1;
    if (visibility === 2) sheet.custom = { ...sheet.custom, [VERY_HIDDEN_KEY]: 1 };
    if (range.e.r + 1 > rowLimit || range.e.c + 1 > colLimit) {
      const extent = sheetJsContentExtent(worksheet);
      recordTruncation(data, { sheet: sheetName, rows: extent.rows, columns: extent.columns, keptRows: rowLimit, keptColumns: colLimit });
    }
    const spills = new Set<string>();
    for (let r = range.s.r; r < rowLimit; r++) {
      for (let c = range.s.c; c < colLimit; c++) {
        const cell = worksheet[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
        if (!cell) continue;
        const entry: CellValue = {};
        if (cell.f) entry.f = `=${readFormula(cell.f, ods || !!cell.F)}`;
        if (cell.f && cell.F) spills.add(cell.F);
        if (cell.t === 'n') {
          entry.v = cell.v as number;
          if (workbook.Workbook?.WBProps?.date1904 && typeof entry.v === 'number' && cell.z && calendarFormat(String(cell.z))) entry.v += DATE_1904_OFFSET;
          entry.t = 2;
        }
        else if (cell.t === 'b') { entry.v = cell.v ? 1 : 0; entry.t = 3; }
        else if (cell.t === 'd') { entry.v = dateToSerial(cell.v as Date); entry.t = 2; }
        else if (cell.t === 'e') entry.v = cell.w ?? '#ERROR!';
        else if (cell.v !== undefined) { entry.v = toNfc(String(cell.v)); entry.t = 1; }
        const fill = cell.s as { patternType?: string; fgColor?: { rgb?: string } } | undefined;
        const background = fill?.patternType === 'solid' ? normalizeHexColor(fill.fgColor?.rgb) : undefined;
        const look = lookStyles && looks?.sheets.get(sheetName)?.rows.get(r)?.cells.get(c);
        const style: CellStyle = { ...(look !== undefined && lookStyles?.[look]), ...(background && !look && { bg: { rgb: background } }), ...(cell.z && cell.z !== 'General' ? { n: binaryNumberFormat(String(cell.z)) } : cell.f ? { n: FORMULA_GENERAL } : {}) };
        if (Object.keys(style).length) entry.s = styleId(style);
        if (cell.l?.Target && holdsLinkText(entry)) links.push({ entry, target: cell.l.Target, tooltip: cell.l.Tooltip, id: `xl-link-${index + 1}-${XLSX.utils.encode_cell({ r, c })}`, sheetId: sheet.id });
        (sheet.cellData[r] ??= {})[c] = entry;
      }
    }
    for (const ref of spills) releaseSpillRange(sheet, ref);
    (worksheet['!cols'] ?? []).forEach((column, index) => {
      if (!column) return;
      const width = column.wpx ?? (column.wch ? column.wch * 7 + 5 : column.width ? column.width * 7 : undefined);
      if (width) sheet.columnData[index] = { w: Math.round(width) };
      if (column.hidden) sheet.columnData[index] = { ...(sheet.columnData[index] ?? {}), hd: 1 };
    });
    (worksheet['!rows'] ?? []).forEach((row, index) => {
      if (!row) return;
      const height = row.hpx ?? (row.hpt ? row.hpt * 4 / 3 : undefined);
      if (height) sheet.rowData[index] = { h: Math.round(height) };
      if (row.hidden) sheet.rowData[index] = { ...(sheet.rowData[index] ?? {}), hd: 1 };
    });
    for (const merge of worksheet['!merges'] ?? []) {
      sheet.mergeData.push({ startRow: merge.s.r, endRow: merge.e.r, startColumn: merge.s.c, endColumn: merge.e.c });
    }
    if (looks && lookStyles) applySheetLook(sheet, looks.sheets.get(sheetName), (style) => styleId(lookStyles[style] ?? {}));
    data.sheetOrder.push(sheet.id);
    data.sheets[sheet.id] = sheet;
  }
  if (!data.sheetOrder.length) throw new Error('Bảng tính không có trang tính.');
  for (const { entry, target, tooltip, id, sheetId } of links) {
    const url = target.startsWith('#') ? linkUrl('', target.slice(1), data, sheetId) : linkUrl(target, '', data, sheetId);
    if (url) setCellLink(data, entry, id, url, tooltip);
  }
  if (workbook.Workbook?.WBProps?.date1904) rebaseCellFormulas(data);
  if (extension !== 'ods') await attachBookRules(data, await readFileRules(new Uint8Array(buffer)), !!workbook.Workbook?.WBProps?.date1904).catch((error: unknown) => console.warn('Conditional formats and filters could not be shown:', error));
  if (extension === 'xls' || extension === 'xlsb') await attachBinaryVba(data, workbook, buffer, extension);
  if (['xls', 'xlsb', 'ods'].includes(extension)) attachSheetJsExtras(data, workbook, XLSX, ods ? (formula) => readFormula(formula.replace(MANGLED_ODS_RANGE, '$1$$$2')) : readFormula);
  return data;
}

export const readSpreadsheet = (buffer: ArrayBuffer, fileName: string): Promise<WorkbookData> =>
  parseSpreadsheet(buffer, fileName).catch((error) => { throw spreadsheetReadError(error, fileName.includes('.') ? fileName.split('.').pop()! : ''); });

const TEMPLATE_BASE: Record<string, string> = { xltx: 'xlsx', xltm: 'xlsm', xlt: 'xls' };

const PACKAGE_OR_TABLE = new Set(['xlsx', 'xlsm', 'xlsb', 'xltx', 'xltm', 'ods', 'csv', 'tsv']);
const SHEET_TEXT = new Set(['xls', 'xlt', 'xml', 'fods', 'html', 'slk', 'dif']);

async function parseNonBinaryXls(buffer: ArrayBuffer, name: string): Promise<WorkbookData> {
  const { resolveConversionSource } = await import('./conversionSource');
  const { file } = await resolveConversionSource(new File([buffer], 'workbook.xls'));
  const actual = file.name.split('.').pop()!;
  const content = await file.arrayBuffer();
  if (PACKAGE_OR_TABLE.has(actual)) return parseSpreadsheet(content, `${name}.${actual}`);
  if (!SHEET_TEXT.has(actual)) throw new Error('Nội dung tệp không khớp với định dạng XLS.');
  return sheetJsToWorkbook(content, name, 'xls');
}

async function parseSpreadsheet(buffer: ArrayBuffer, fileName: string): Promise<WorkbookData> {
  const name = fileName.replace(/\.[^.]+$/, '') || 'Bảng tính';
  const suffix = fileName.split('.').pop()?.toLowerCase() ?? '';
  const extension = TEMPLATE_BASE[suffix] ?? suffix;
  if (!buffer.byteLength) throw new Error('Tệp trống, không có dữ liệu để mở.');
  if (extension === 'csv' || extension === 'tsv' || extension === 'txt') return delimitedToWorkbook(buffer, name, extension);
  if (extension === 'xls' && !isOleFile(buffer) && new Uint8Array(buffer, 0, 1)[0] !== 9) return parseNonBinaryXls(buffer, name);
  const zip = await openSpreadsheetPackage(buffer, extension || 'xlsx');
  if (zip && (extension === 'xlsx' || extension === 'xlsm' || extension === '')) {
    let data: WorkbookData;
    try {
      data = await excelJsToWorkbook(buffer, name, zip);
    } catch {
      data = await valuePackage(zip).then((values) => excelJsToWorkbook(values, name, zip)).catch(() => sheetJsToWorkbook(buffer, name, 'xlsx'));
    }
    if (workbookUses1904(await zip.file('xl/workbook.xml')?.async('string') ?? '')) await rebasePackageDates(zip, data, await worksheetPaths(zip)).catch((error: unknown) => console.warn('Date rules of the workbook could not be adjusted:', error));
    const displayed = await attachAutomation(data, zip);
    const links = await worksheetPaths(zip).then((paths) => attachCellLinks(zip, data, paths)).catch((error: unknown) => { console.warn('Links of the workbook could not be shown:', error); return undefined; });
    data.sourcePackage = await captureSourcePackage(zip, data, displayed, links).catch(() => undefined);
    const tables = data.sourcePackage ? await readNamedTables(zip, data.sourcePackage.sheets).catch(() => []) : [];
    if (tables.length) data.tables = tables;
    return data;
  }
  return sheetJsToWorkbook(buffer, name, extension);
}

async function attachAutomation(data: WorkbookData, zip: JSZip): Promise<ShownRules | undefined> {
  let shown: ShownRules | undefined;
  const sheetNames = data.sheetOrder.map((id) => data.sheets[id]?.name ?? '');
  const vbaFile = zip.file('xl/vbaProject.bin');
  if (vbaFile) {
    try {
      const project = readVbaProject(await vbaFile.async('uint8array'));
      const codeNames = await readCodeNames(zip);
      project.workbookCodeName = codeNames.workbook ?? 'ThisWorkbook';
      project.sheetCodeNames = {};
      codeNames.sheets.forEach((codeName, index) => {
        if (codeName && sheetNames[index]) project.sheetCodeNames![sheetNames[index]] = codeName;
      });
      data.vba = project;
    } catch (error) {
      console.warn('VBA project could not be read:', error);
      data.vba = undefined;
      data.vbaError = error instanceof Error ? error.message : String(error);
    }
  }
  try {
    const sheetPaths = await worksheetPaths(zip);
    const { objects, images } = await readSheetObjects(zip, sheetPaths);
    data.sheetOrder.forEach((id, index) => {
      if (objects[index]?.length) (data.formButtons ??= {})[id] = objects[index];
    });
    if (Object.keys(images).length) data.formImages = images;
    await attachWorkbookExtras(data, zip, sheetPaths);
    shown = await attachShownRules(data, zip, sheetPaths);
  } catch (error) {
    console.warn('Workbook objects could not be read:', error);
  }
  const bundle = (await readMinhBundle(zip)) as WorkbookData['automation'] | null;
  if (bundle && typeof bundle === 'object') {
    data.automation = bundle;
    if (data.vba && bundle.macros?.length) data.vba = { ...data.vba, modules: data.vba.modules.filter((module) => module.name !== RECORDED_VBA_MODULE) };
    for (const button of bundle.buttons ?? []) {
      const sheetId = data.sheetOrder.find((id) => data.sheets[id]?.name === button.sheet);
      if (!sheetId || typeof button.row !== 'number' || typeof button.column !== 'number') continue;
      const sheet = data.sheets[sheetId];
      const row = (sheet.cellData[button.row] ??= {});
      const cell = (row[button.column] ??= {});
      cell.custom = { ...(cell.custom ?? {}), minhMacro: button.target };
    }
  }
  return shown;
}

const AUTOMATION_KEY = 'minhMacro';

function collectButtons(data: WorkbookData) {
  const buttons: Array<{ sheet: string; row: number; column: number; target: string }> = [];
  for (const id of data.sheetOrder) {
    const sheet = data.sheets[id];
    if (!sheet) continue;
    for (const [rowKey, row] of Object.entries(sheet.cellData ?? {})) {
      for (const [columnKey, cell] of Object.entries(row ?? {})) {
        const target = cell?.custom?.[AUTOMATION_KEY];
        if (typeof target === 'string' && target) buttons.push({ sheet: sheet.name, row: Number(rowKey), column: Number(columnKey), target });
      }
    }
  }
  return buttons;
}

function sheetCodeNames(data: WorkbookData, reserved: Set<string>): string[] {
  const known = data.vba?.sheetCodeNames ?? {};
  const used = new Set(reserved);
  const names: string[] = [];
  data.sheetOrder.forEach((id, index) => {
    const sheet = data.sheets[id];
    let codeName = sheet ? known[sheet.name] : undefined;
    if (!codeName || used.has(codeName.toLowerCase())) {
      let counter = index + 1;
      do {
        codeName = `Sheet${counter}`;
        counter += 1;
      } while (used.has(codeName.toLowerCase()));
    }
    used.add(codeName.toLowerCase());
    names.push(codeName);
  });
  return names;
}

async function loadWithResources(written: ArrayBuffer, data: WorkbookData, sheetNames: string[]) {
  const { zip: base, moved } = await loadWithSourceParts(written, data, sheetNames);
  const snapshot = await base.generateAsync({ type: 'uint8array', compression: 'STORE' });
  try {
    await writeWorkbookResources(base, data, sheetNames, renameSheets(data, sheetNames), moved);
    return base;
  } catch (error) {
    console.warn('Workbook rules and objects could not be written:', error);
    return JSZip.loadAsync(snapshot);
  }
}

function renameSheets(data: WorkbookData, sheetNames: string[]) {
  const ids = data.sheetOrder.filter((id) => data.sheets[id]);
  if (ids.every((id, index) => data.sheets[id].name === sheetNames[index])) return (formula: string) => formula;
  const still = { rows: readAxis(undefined, 0, MAX_SHEET_ROW), columns: readAxis(undefined, 0, MAX_SHEET_COLUMN) };
  const targets = new Map(ids.map((id, index) => [data.sheets[id].name.toLowerCase(), { ...still, name: sheetNames[index] }]));
  const context = { own: { ...still, name: '' }, find: (name: string) => targets.get(name.toLowerCase()) };
  return (formula: string) => shiftFormula(formula, context);
}

async function loadWithSourceParts(written: ArrayBuffer, data: WorkbookData, sheetNames: string[]): Promise<{ zip: JSZip; moved?: MovedFormulas }> {
  if (!data.sourcePackage) return { zip: await JSZip.loadAsync(written) };
  try {
    const zip = await JSZip.loadAsync(written);
    return { zip, moved: await restoreSourcePackage(zip, data, sheetNames) };
  } catch (error) {
    console.warn('Original workbook parts could not be restored:', error);
    return { zip: await JSZip.loadAsync(written) };
  }
}

async function finishPackage(data: WorkbookData, written: ArrayBuffer, macroEnabled: boolean, normalFont: Pick<ExcelJS.Font, 'name' | 'size' | 'bold' | 'italic'>, sheetNames: string[]): Promise<ArrayBuffer> {
  const buttons = collectButtons(data);
  const hasBundle = !!data.automation?.macros?.length || buttons.length > 0;
  const project = data.vba;
  const zip = await loadWithResources(written, data, sheetNames);
  await writePageSetup(zip, data, sheetNames);
  await writeTableNames(zip, data.tables);
  await writeTableParts(zip, data).catch((error: unknown) => console.warn('Tables could not be written:', error));
  const styles = zip.file('xl/styles.xml')!;
  const styleXml = await styles.async('string');
  const name = normalFont.name.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const font = `<font>${normalFont.bold ? '<b/>' : ''}${normalFont.italic ? '<i/>' : ''}<sz val="${normalFont.size}"/><color theme="1"/><name val="${name}"/></font>`;
  zip.file(styles.name, restoreBuiltInFormats(styleXml).replace(/(<fonts\b[^>]*>)<font>[\s\S]*?<\/font>/, (_, list: string) => list + font));
  await writeQuotedCells(zip, data);
  if (hasBundle) await addMinhBundle(zip, { version: 1, macros: data.automation?.macros ?? [], buttons });
  if (macroEnabled) {
    const modules = project?.modules ?? [];
    const workbookCodeName = project?.workbookCodeName ?? 'ThisWorkbook';
    const reserved = new Set(modules.filter((module) => module.kind !== 'document').map((module) => module.name.toLowerCase()));
    reserved.add(workbookCodeName.toLowerCase());
    const codeNames = { workbookCodeName, sheetCodeNames: sheetCodeNames(data, reserved) };
    const source = project ?? { modules: [], codePage: 1252 };
    const raw = project?.raw ? fromBase64(project.raw) : null;
    const vbaBytes = raw ? updateVbaProject(raw, source, codeNames) : buildVbaProject(source, codeNames);
    await addVbaProject(zip, vbaBytes, { workbook: workbookCodeName, sheets: codeNames.sheetCodeNames });
  }
  await writeRelativeTargets(zip);
  await orderPackage(zip);
  const output = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength) as ArrayBuffer;
}

const resolveStyle = resolveCellStyle;

const exportSheetName = (raw: string, used: Set<string>) => {
  const base = (raw.replace(/[\u0000-\u001f]/g, '').replace(/[\\/?*[\]:]/g, '_').replace(/^'+/, '').slice(0, 31).replace(/[\uD800-\uDBFF]$/, '').replace(/'+$/, '') || 'Sheet');
  let name = base;
  for (let counter = 2; used.has(name.toLowerCase()) || name.toLowerCase() === 'history'; counter += 1) {
    const suffix = ` (${counter})`;
    name = base.slice(0, 31 - suffix.length).replace(/[\uD800-\uDBFF]$/, '') + suffix;
  }
  used.add(name.toLowerCase());
  return name;
};

const ERROR_RESULT = /^#(?:DIV\/0!|N\/A|NAME\?|NULL!|NUM!|REF!|VALUE!)$/;

const formulaResult = (cell: CellValue): ExcelJS.CellFormulaValue['result'] => {
  const value = cell.v;
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? (cell.t === 3 ? Boolean(value) : value) : undefined;
  if (typeof value === 'string' && /^#(?:SPILL|CALC|FIELD|BLOCKED|CONNECT|BUSY|UNKNOWN)!$/.test(value)) return undefined;
  if (typeof value === 'string' && ERROR_RESULT.test(value)) return { error: value as ExcelJS.CellErrorValue['error'] };
  return value;
};

function sharedFormulas(sheet: SheetData) {
  const masters = new Map<string, { row: number; column: number; formula: string }>();
  for (const [row, columns] of Object.entries(sheet.cellData ?? {})) {
    for (const [column, cell] of Object.entries(columns ?? {})) if (cell?.si && cell.f) masters.set(cell.si, { row: Number(row), column: Number(column), formula: cell.f });
  }
  return (cell: CellValue, row: number, column: number) => {
    if (cell.f) return cell.f;
    const master = cell.si ? masters.get(cell.si) : undefined;
    return master && offsetFormula(master.formula, row - master.row, column - master.column);
  };
}

const spillRef = (address: string, size: [number, number] | undefined) => {
  if (!size) return address;
  const start = XLSX.utils.decode_cell(address);
  return `${address}:${XLSX.utils.encode_cell({ r: start.r + size[0] - 1, c: start.c + size[1] - 1 })}`;
};

const toExcelValue = (cell: CellValue, address: string, formula?: string, isRangeName?: (name: string) => boolean, base?: CellStyle, spill?: () => [number, number] | undefined): ExcelJS.CellValue => {
  if (formula) {
    const body = formula.replace(/^=/, '');
    const array = needsArrayEvaluation(body, isRangeName);
    return { formula: formulaToExcel(body, array), result: formulaResult(cell), ...(array && { shareType: 'array', ref: spillRef(address, spill?.()) }) } as ExcelJS.CellFormulaValue;
  }
  if (cell.p?.body?.dataStream) return richTextValue(cell, base);
  if (cell.v === undefined || cell.v === null) return null;
  if (cell.t === 3) return Boolean(cell.v);
  if (cell.t === 2 || (typeof cell.v === 'number' && cell.t !== 1 && cell.t !== 4)) return Number.isFinite(Number(cell.v)) ? Number(cell.v) : null;
  if (typeof cell.v === 'string' && cell.t !== 4 && ERROR_RESULT.test(cell.v)) return { error: cell.v as ExcelJS.CellErrorValue['error'] };
  return String(cell.v);
};

function rangeNames(data: WorkbookData) {
  const names = new Set<string>();
  for (const entry of definedNamesOf(data)) if (entry.formulaOrRefString.includes(':')) names.add(entry.name.toUpperCase());
  return names.size ? (name: string) => names.has(name.toUpperCase()) : undefined;
}

function restoreLineStyles(worksheet: ExcelJS.Worksheet, data: WorkbookData, sheet: SheetData) {
  const styled = (lines: object | undefined) => Object.entries(lines ?? {}).flatMap(([key, line]) => {
    const style = (line as { custom?: Record<string, unknown> } | null)?.custom?.[LINE_STYLE_KEY];
    return style && typeof style === 'object' ? [{ index: Number(key), style: style as Partial<ExcelJS.Style> }] : [];
  });
  const rows = styled(sheet.rowData);
  const columns = styled(sheet.columnData);
  if (!rows.length && !columns.length) return;
  const painted = { rows: new Set<number>(), columns: new Set<number>() };
  for (const [row, cells] of Object.entries(sheet.cellData ?? {})) {
    for (const [column, cell] of Object.entries(cells ?? {})) {
      const style = resolveStyle(data, cell?.s);
      if (!style?.bg?.rgb && !style?.bd) continue;
      painted.rows.add(Number(row));
      painted.columns.add(Number(column));
    }
  }
  const visible = (style: Partial<ExcelJS.Style>) => (style.fill?.type === 'pattern' ? style.fill.pattern !== 'none' : !!style.fill) || Object.values(style.border ?? {}).some((side) => (side as { style?: string } | undefined)?.style);
  const assign = (line: unknown, style: Partial<ExcelJS.Style>) => { (line as { style: Partial<ExcelJS.Style> }).style = style; };
  for (const [column, line] of Object.entries(sheet.columnData ?? {})) {
    const look = resolveStyle(data, line?.s);
    if (look?.bg || look?.bd) painted.columns.add(Number(column));
  }
  for (const { index, style } of columns) if (!visible(style) || painted.columns.has(index)) assign(worksheet.getColumn(index + 1), style);
  for (const { index, style } of rows) if (!visible(style) || painted.rows.has(index)) assign(worksheet.getRow(index + 1), style);
}

export async function writeWorkbookXlsx(source: WorkbookData, options: { macroEnabled?: boolean } = {}): Promise<ArrayBuffer> {
  const data = withOutlineLevels(source, source.outlines);
  const workbook = new ExcelJS.Workbook();
  const normal = resolveStyle(data, data.defaultStyle);
  const normalFont = {
    name: normal?.ff || 'Arial',
    size: normal?.fs && Number.isFinite(normal.fs) && normal.fs > 0 ? normal.fs : 11,
    bold: normal?.bl === 1,
    italic: normal?.it === 1,
  };
  const digitWidth = excelDigitWidth(normalFont);
  const usedSheetNames = new Set<string>();
  const isRangeName = rangeNames(data);
  const sheetNames = data.sheetOrder.filter((id) => data.sheets[id]).map((id) => exportSheetName(data.sheets[id].name, usedSheetNames));
  const rename = renameSheets(data, sheetNames);
  const exported = (formula: string | undefined) => formula && rename(formula);
  workbook.creator = 'Office 23';
  workbook.created = new Date();
  for (const sheetId of data.sheetOrder) {
    const sheet = data.sheets[sheetId];
    if (!sheet) continue;
    const zoom = sheet.zoomRatio && sheet.zoomRatio !== 1 ? { zoomScale: Math.round(sheet.zoomRatio * 100), zoomScaleNormal: Math.round(sheet.zoomRatio * 100) } : {};
    const freeze = sheet.freeze && (sheet.freeze.xSplit > 0 || sheet.freeze.ySplit > 0)
      ? [{ state: 'frozen' as const, xSplit: sheet.freeze.xSplit, ySplit: sheet.freeze.ySplit, showGridLines: sheet.showGridlines !== 0, ...zoom }]
      : [{ showGridLines: sheet.showGridlines !== 0, ...zoom }];
    const worksheet = workbook.addWorksheet(sheetNames[workbook.worksheets.length], {
      views: freeze,
      properties: {
        ...(sheet.defaultRowHeight && { defaultRowHeight: sheet.defaultRowHeight * 0.75 }),
        ...(sheet.defaultColumnWidth && { defaultColWidth: sheet.defaultColumnWidth / digitWidth }),
        ...(sheet.tabColor && { tabColor: { argb: toArgb(sheet.tabColor)! } }),
      },
      state: !sheet.hidden ? 'visible' : sheet.custom?.[VERY_HIDDEN_KEY] ? 'veryHidden' : 'hidden',
    });
    for (const [colKey, column] of Object.entries(sheet.columnData ?? {})) {
      const outline = outlineLevel(column);
      if (!column?.w && !column?.hd && !outline) continue;
      const col = worksheet.getColumn(Number(colKey) + 1);
      if (column?.w) {
        col.width = column.w / digitWidth;
        if (col.width === 9) col.numFmt = 'General';
      }
      if (column?.hd) col.hidden = true;
      if (outline) col.outlineLevel = outline;
    }
    for (const [rowKey, row] of Object.entries(sheet.rowData ?? {})) {
      const outline = outlineLevel(row);
      if (!row?.h && !row?.hd && !outline) continue;
      const excelRow = worksheet.getRow(Number(rowKey) + 1);
      if (row?.h && row.ia !== 1 && (row.ia === 0 || row.ah === undefined)) excelRow.height = row.h * 0.75;
      if (row?.hd) excelRow.hidden = true;
      if (outline) excelRow.outlineLevel = outline;
      if (!excelRow.height && !Object.keys(sheet.cellData?.[Number(rowKey)] ?? {}).length) excelRow.height = (sheet.defaultRowHeight ?? 20) * 0.75;
    }
    if (sheet.custom?.[ZERO_HEIGHT_KEY]) {
      for (let row = 0; row < sheet.rowCount; row += 1) {
        const excelRow = worksheet.getRow(row + 1);
        if (!sheet.rowData?.[row]?.hd && !excelRow.height) excelRow.height = (sheet.defaultRowHeight ?? 20) * 0.75;
      }
    }
    const formulaOf = sharedFormulas(sheet);
    const spillOf = arrayRanges(sheet);
    for (const [rowKey, columns] of Object.entries(sheet.cellData ?? {})) {
      for (const [colKey, cell] of Object.entries(columns ?? {})) {
        if (!cell) continue;
        const target = worksheet.getCell(Number(rowKey) + 1, Number(colKey) + 1);
        const column = resolveStyle(data, sheet.columnData?.[Number(colKey)]?.s);
        const own = resolveStyle(data, cell.s);
        const style = column ? { ...column, ...own } : own;
        const forcedText = style?.n?.pattern === '@' && cell.t === 1 && typeof cell.v === 'string';
        const safeCell = typeof cell.v === 'string' ? { ...cell, v: xmlSafeText(cell.v) } : cell;
        const value = toExcelValue(forcedText ? { ...safeCell, t: 4 } : safeCell, target.address, exported(formulaOf(cell, Number(rowKey), Number(colKey))), isRangeName, style, () => spillOf(Number(rowKey), Number(colKey)));
        const length = typeof value === 'string' ? value.length : value && typeof value === 'object' && 'richText' in value ? value.richText.reduce((total, part) => total + part.text.length, 0) : 0;
        if (length > MAX_CELL_TEXT) throw cellTooLong(sheet.name, target.address);
        if (typeof value === 'string') target.value = escapeCellText(value);
        else if (value && typeof value === 'object' && 'richText' in value) target.value = { richText: value.richText.map((part) => ({ ...part, text: escapeCellText(part.text) })) };
        else if (value !== null) target.value = value;
        const protection = cell.custom?.[PROTECTION_KEY] as { unlocked?: number; hidden?: number } | undefined;
        if (protection) target.protection = { locked: !protection.unlocked, hidden: Boolean(protection.hidden) };
        if (!style) continue;
        const font = excelFont(style);
        if (Object.keys(font).length) target.font = font;
        const background = toArgb(style.bg?.rgb);
        if (background) target.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: background } };
        const alignment: Partial<ExcelJS.Alignment> = {};
        if (style.ht && H_ALIGN_FROM_UNIVER[style.ht]) alignment.horizontal = H_ALIGN_FROM_UNIVER[style.ht];
        if (style.vt && V_ALIGN_FROM_UNIVER[style.vt]) alignment.vertical = V_ALIGN_FROM_UNIVER[style.vt];
        if (style.tb === 3) alignment.wrapText = true;
        if (style.tr?.a) alignment.textRotation = -style.tr.a;
        if (style.tr?.v) alignment.textRotation = 'vertical';
        if (style.stf) alignment.shrinkToFit = true;
        const indent = Math.round(((style.ht === 3 ? style.pd?.r : style.pd?.l) ?? CELL_PADDING) / INDENT_PIXELS - CELL_PADDING / INDENT_PIXELS);
        if (indent > 0) {
          alignment.indent = indent;
          alignment.horizontal ??= 'left';
        }
        if (Object.keys(alignment).length) target.alignment = alignment;
        if (style.bd) {
          const border: Partial<ExcelJS.Borders> = {};
          for (const [key, side] of [['t', 'top'], ['b', 'bottom'], ['l', 'left'], ['r', 'right']] as const) {
            const item = style.bd[key];
            if (item && item.s) border[side] = { style: (BORDER_FROM_UNIVER[item.s] ?? 'thin') as ExcelJS.BorderStyle, color: { argb: toArgb(item.cl?.rgb) ?? 'FF000000' } };
          }
          const diagonal = style.bd.tl_br?.s ? style.bd.tl_br : style.bd.bl_tr;
          if (diagonal?.s) border.diagonal = { style: (BORDER_FROM_UNIVER[diagonal.s] ?? 'thin') as ExcelJS.BorderStyle, color: { argb: toArgb(diagonal.cl?.rgb) ?? 'FF000000' }, up: Boolean(style.bd.bl_tr?.s), down: Boolean(style.bd.tl_br?.s) } as ExcelJS.BorderDiagonal;
          if (Object.keys(border).length) target.border = border;
        }
        if (style.n?.pattern) target.numFmt = exportedNumberFormat(style.n);
      }
    }
    restoreLineStyles(worksheet, data, sheet);
    for (const merge of sheet.mergeData ?? []) {
      if (isCenterAcrossMerge(sheet, merge) && resolveStyle(data, sheet.cellData[merge.startRow]?.[merge.startColumn]?.s)?.ht === 2) {
        for (let column = merge.startColumn; column <= merge.endColumn; column += 1) {
          const target = worksheet.getCell(merge.startRow + 1, column + 1);
          target.alignment = { ...(target.alignment ?? {}), horizontal: 'centerContinuous' };
        }
        continue;
      }
      try {
        worksheet.mergeCellsWithoutStyle(XLSX.utils.encode_range({ s: { r: merge.startRow, c: merge.startColumn }, e: { r: merge.endRow, c: merge.endColumn } }));
      } catch {
        continue;
      }
    }
  }
  workbook.calcProperties.fullCalcOnLoad = true;
  if (!workbook.worksheets.length) workbook.addWorksheet('Sheet1');
  const activeTab = Math.max(0, data.sheetOrder.filter((id) => data.sheets[id]).findIndex((id) => !data.sheets[id].hidden));
  workbook.views = [{ x: 0, y: 0, width: 28800, height: 15000, firstSheet: 0, activeTab, visibility: 'visible' }];
  const written = await workbook.xlsx.writeBuffer() as ArrayBuffer | Uint8Array;
  const buffer = written instanceof ArrayBuffer ? written : (written.buffer.slice(written.byteOffset, written.byteOffset + written.byteLength) as ArrayBuffer);
  return finishPackage(data, buffer, options.macroEnabled === true, normalFont, sheetNames);
}
