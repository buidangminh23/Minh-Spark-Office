import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { buildVbaProject, fromBase64, readVbaProject, updateVbaProject } from './vbaProject';
import { RECORDED_VBA_MODULE, addMinhBundle, addVbaProject, readCodeNames, readMinhBundle, worksheetPaths } from './xlsmPackage';
import { readSheetObjects } from './formButtons';
import { applyCenterAcross, isCenterAcrossMerge } from './centerAcross';
import { captureSourcePackage, restoreSourcePackage } from './xlsxPreserve';
import { attachWorkbookExtras, excelColumnPixels, excelDigitWidth, excelFontName, readWorkbookFonts, type WorkbookFonts } from './xlsxExtras';
import type { CellStyle, CellValue, ImportTruncation, WorkbookData } from './sheetTypes';
import { emptySheet, uid } from './workbookBasics';
import { EXCEL_EPOCH, MAX_IMPORT_COLS, MAX_IMPORT_ROWS, delimitedCellValue, importedFontFamily, normalizeHexColor, resolveCellStyle, toNfc } from './xlsxShared';
import { inferDelimitedRows, readDelimitedTable } from './delimitedTable';
import { openSpreadsheetPackage } from './openOfficeZip';

const THEME_COLORS = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72'];
const INDEXED_PALETTE = [
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080',
  '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF',
  '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF',
  '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99',
  '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696',
  '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333',
];
const SYSTEM_FOREGROUND_INDEX = 64;
const SYSTEM_BACKGROUND_INDEX = 65;
const INDEXED_COLORS: Record<number, string> = { ...INDEXED_PALETTE, [SYSTEM_FOREGROUND_INDEX]: '000000', [SYSTEM_BACKGROUND_INDEX]: 'FFFFFF' };

const BORDER_TO_UNIVER: Record<string, number> = {
  thin: 1, hair: 2, dotted: 3, dashed: 4, dashDot: 5, dashDotDot: 6, double: 7, medium: 8,
  mediumDashed: 9, mediumDashDot: 10, mediumDashDotDot: 11, slantDashDot: 12, thick: 13,
};
const BORDER_FROM_UNIVER = Object.fromEntries(Object.entries(BORDER_TO_UNIVER).map(([key, value]) => [value, key])) as Record<number, ExcelJS.BorderStyle>;

const H_ALIGN_TO_UNIVER: Record<string, number> = { left: 1, center: 2, right: 3, justify: 4, fill: 1, centerContinuous: 2, distributed: 6 };
const H_ALIGN_FROM_UNIVER: Record<number, ExcelJS.Alignment['horizontal']> = { 1: 'left', 2: 'center', 3: 'right', 4: 'justify', 5: 'justify', 6: 'distributed' };
const V_ALIGN_TO_UNIVER: Record<string, number> = { top: 1, middle: 2, bottom: 3, justify: 2, distributed: 2 };
const V_ALIGN_FROM_UNIVER: Record<number, ExcelJS.Alignment['vertical']> = { 1: 'top', 2: 'middle', 3: 'bottom' };

const applyTint = (hex: string, tint = 0) => {
  if (!tint) return hex;
  const channels = [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
  const tinted = channels.map((channel) => Math.round(tint < 0 ? channel * (1 + tint) : channel + (255 - channel) * tint));
  return tinted.map((channel) => Math.max(0, Math.min(255, channel)).toString(16).padStart(2, '0')).join('').toUpperCase();
};

const readColor = (color?: Partial<ExcelJS.Color> & { indexed?: number; tint?: number }) => {
  if (!color) return undefined;
  if (color.argb) return normalizeHexColor(color.argb);
  if (color.theme !== undefined) return `#${applyTint(THEME_COLORS[color.theme] ?? '000000', color.tint)}`;
  if (color.indexed !== undefined && INDEXED_COLORS[color.indexed]) return `#${INDEXED_COLORS[color.indexed]}`;
  return undefined;
};

const readFillColor = (color?: Partial<ExcelJS.Color> & { indexed?: number; tint?: number }) =>
  color?.indexed === SYSTEM_FOREGROUND_INDEX || color?.indexed === SYSTEM_BACKGROUND_INDEX ? undefined : readColor(color);

const toArgb = (rgb?: string) => {
  if (!rgb) return undefined;
  const value = rgb.replace('#', '').trim();
  if (/^[0-9a-f]{6}$/i.test(value)) return `FF${value.toUpperCase()}`;
  if (/^[0-9a-f]{3}$/i.test(value)) return `FF${value.split('').map((char) => char + char).join('').toUpperCase()}`;
  const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/i.exec(rgb);
  if (match) return `FF${match.slice(1, 4).map((part) => Number(part).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  return undefined;
};

const dateToSerial = (date: Date) => (date.getTime() - EXCEL_EPOCH) / 86400000;
const DATE_1904_OFFSET = (Date.UTC(1904, 0, 1) - EXCEL_EPOCH) / 86400000;
const calendarFormat = (pattern: string) => {
  const format = pattern.replace(/"[^"]*"|\\.|\[(?![hms]+\])[^\]]*\]/gi, '');
  if (/\[[hms]+\]/i.test(format)) return false;
  return XLSX.SSF.is_date(pattern) && (/[yd]/i.test(format) || /m/i.test(format) && !/[hs]/i.test(format));
};

function styleFromExcel(cell: ExcelJS.Cell, { families, normal }: WorkbookFonts): CellStyle | undefined {
  const style: CellStyle = {};
  const font = cell.font;
  if (font) {
    const family = excelFontName(font, families);
    if (family) style.ff = importedFontFamily(family);
    if (font.size) style.fs = font.size;
    if (font.bold || normal.bold) style.bl = font.bold ? 1 : 0;
    if (font.italic || normal.italic) style.it = font.italic ? 1 : 0;
    if (font.underline) style.ul = { s: 1 };
    if (font.strike) style.st = { s: 1 };
    if (font.vertAlign === 'superscript') style.va = 3;
    if (font.vertAlign === 'subscript') style.va = 2;
    const color = readColor(font.color);
    if (color && color.toUpperCase() !== '#000000') style.cl = { rgb: color };
  }
  const fill = cell.fill as ExcelJS.FillPattern | undefined;
  if (fill && fill.type === 'pattern' && fill.pattern !== 'none') {
    const color = readFillColor(fill.fgColor) ?? (fill.pattern === 'solid' ? undefined : readFillColor(fill.bgColor));
    if (color) style.bg = { rgb: color };
  }
  const alignment = cell.alignment;
  if (alignment) {
    if (alignment.horizontal && H_ALIGN_TO_UNIVER[alignment.horizontal]) style.ht = H_ALIGN_TO_UNIVER[alignment.horizontal];
    if (alignment.vertical && V_ALIGN_TO_UNIVER[alignment.vertical]) style.vt = V_ALIGN_TO_UNIVER[alignment.vertical];
    if (alignment.wrapText) style.tb = 3;
    if (typeof alignment.textRotation === 'number' && alignment.textRotation) style.tr = { a: alignment.textRotation };
  }
  const border = cell.border;
  if (border) {
    const bd: NonNullable<CellStyle['bd']> = {};
    for (const [side, key] of [['top', 't'], ['bottom', 'b'], ['left', 'l'], ['right', 'r']] as const) {
      const item = border[side];
      if (item?.style) bd[key] = { s: BORDER_TO_UNIVER[item.style] ?? 1, cl: { rgb: readColor(item.color) ?? '#000000' } };
    }
    if (Object.keys(bd).length) style.bd = bd;
  }
  if (cell.numFmt && cell.numFmt !== 'General') style.n = { pattern: cell.numFmt };
  return Object.keys(style).length ? style : undefined;
}

function valueFromExcel(cell: ExcelJS.Cell): CellValue | null {
  const raw = cell.value;
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return { v: raw, t: 2 };
  if (typeof raw === 'string') return { v: toNfc(raw), t: 1 };
  if (typeof raw === 'boolean') return { v: raw ? 1 : 0, t: 3 };
  if (raw instanceof Date) return { v: dateToSerial(raw), t: 2 };
  if (typeof raw === 'object') {
    if ('formula' in raw || 'sharedFormula' in raw) {
      const formula = cell.formula;
      const result = (raw as ExcelJS.CellFormulaValue).result;
      const value: CellValue = formula ? { f: `=${formula}` } : {};
      if (result instanceof Date) value.v = dateToSerial(result);
      else if (typeof result === 'number') { value.v = result; value.t = 2; }
      else if (typeof result === 'string') { value.v = toNfc(result); value.t = 1; }
      else if (typeof result === 'boolean') { value.v = result ? 1 : 0; value.t = 3; }
      else if (result && typeof result === 'object' && 'error' in result) value.v = String(result.error);
      return value;
    }
    if ('richText' in raw) return { v: toNfc(raw.richText.map((part) => part.text).join('')), t: 1 };
    if ('hyperlink' in raw) return { v: toNfc(String((raw as ExcelJS.CellHyperlinkValue).text ?? raw.hyperlink)), t: 1 };
    if ('error' in raw) return { v: String(raw.error), t: 1 };
  }
  return { v: toNfc(String(raw)), t: 1 };
}

const recordTruncation = (data: WorkbookData, entry: ImportTruncation) => {
  if (entry.rows <= entry.keptRows && entry.columns <= entry.keptColumns) return;
  (data.importTruncation ??= []).push(entry);
};

const sheetJsContentExtent =(worksheet: XLSX.WorkSheet) => {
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

async function excelJsToWorkbook(buffer: ArrayBuffer, name: string, zip: JSZip): Promise<WorkbookData> {
  const workbook = new ExcelJS.Workbook();
  const data: WorkbookData = { id: uid('wb'), name, appVersion: '0.1.0', locale: 'viVN', styles: {}, sheetOrder: [], sheets: {} };
  const [fonts, , workbookXml] = await Promise.all([readWorkbookFonts(zip, data.locale), workbook.xlsx.load(buffer), zip.file('xl/workbook.xml')?.async('string')]);
  const date1904 = workbook.properties.date1904 || /<workbookPr\b[^>]*\bdate1904\s*=\s*["']true["']/.test(workbookXml ?? '');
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
  workbook.eachSheet((worksheet) => {
    const rowLimit = Math.min(Math.max(worksheet.rowCount, 1), MAX_IMPORT_ROWS);
    const colLimit = Math.min(Math.max(worksheet.columnCount, 1), MAX_IMPORT_COLS);
    const sheet = emptySheet(worksheet.name, Math.max(rowLimit + 50, 1000), Math.max(colLimit + 5, 26));
    sheet.defaultStyle = data.defaultStyle;
    if (worksheet.properties.defaultRowHeight > 0) sheet.defaultRowHeight = worksheet.properties.defaultRowHeight * 4 / 3;
    sheet.defaultColumnWidth = worksheet.properties.defaultColWidth ? excelColumnPixels(worksheet.properties.defaultColWidth, digitWidth)
      : Math.ceil((8 * digitWidth + 5) / 8) * 8;
    if (worksheet.state && worksheet.state !== 'visible') sheet.hidden = 1;
    const tab = readColor(worksheet.properties?.tabColor as ExcelJS.Color | undefined);
    if (tab) sheet.tabColor = tab;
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
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        if (colNumber > colLimit) return;
        if (cell.alignment?.horizontal === 'centerContinuous' && !cell.isMerged) {
          if (!continuous.has(r)) continuous.set(r, new Set());
          continuous.get(r)!.add(colNumber - 1);
        }
        if (cell.isMerged && cell.master.address !== cell.address) {
          const style = styleRef(styleFromExcel(cell, fonts));
          if (style) (sheet.cellData[r] ??= {})[colNumber - 1] = { s: style };
          return;
        }
        const value = valueFromExcel(cell);
        if (date1904 && typeof value?.v === 'number' && (cell.value instanceof Date || cell.result instanceof Date)) {
          const calendar = calendarFormat(cell.numFmt ?? '');
          if (calendar && !workbook.properties.date1904) value.v += DATE_1904_OFFSET;
          if (!calendar && workbook.properties.date1904) value.v -= DATE_1904_OFFSET;
        }
        const style = styleRef(styleFromExcel(cell, fonts));
        if (!value && !style) return;
        const entry: CellValue = { ...(value ?? {}) };
        if (style) entry.s = style;
        (sheet.cellData[r] ??= {})[colNumber - 1] = entry;
      });
    });
    worksheet.columns?.forEach((column, index) => {
      if (index >= colLimit) return;
      if (column.width) sheet.columnData[index] = { w: excelColumnPixels(column.width, digitWidth) };
      if (column.hidden) sheet.columnData[index] = { ...(sheet.columnData[index] ?? {}), hd: 1 };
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
  inferDelimitedRows(table.rows.slice(0, rowLimit), colLimit, table.delimiter).forEach((row, r) => {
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

function sheetJsToWorkbook(buffer: ArrayBuffer, name: string): WorkbookData {
  const workbook = XLSX.read(buffer, { type: 'array', cellFormula: true, cellNF: true, cellDates: false, cellStyles: true, raw: false, codepage: 65001 });
  const data: WorkbookData = { id: uid('wb'), name, appVersion: '0.1.0', locale: 'viVN', styles: {}, sheetOrder: [], sheets: {} };
  const formatStyleIds = new Map<string, string>();
  for (const [index, sheetName] of workbook.SheetNames.entries()) {
    const worksheet = workbook.Sheets[sheetName];
    const range = worksheet['!ref'] ? XLSX.utils.decode_range(worksheet['!ref']) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
    const rowLimit = Math.min(range.e.r + 1, MAX_IMPORT_ROWS);
    const colLimit = Math.min(range.e.c + 1, MAX_IMPORT_COLS);
    const sheet = emptySheet(sheetName, Math.max(rowLimit + 50, 1000), Math.max(colLimit + 5, 26));
    if (workbook.Workbook?.Sheets?.[index]?.Hidden) sheet.hidden = 1;
    if (range.e.r + 1 > rowLimit || range.e.c + 1 > colLimit) {
      const extent = sheetJsContentExtent(worksheet);
      recordTruncation(data, { sheet: sheetName, rows: extent.rows, columns: extent.columns, keptRows: rowLimit, keptColumns: colLimit });
    }
    for (let r = range.s.r; r < rowLimit; r++) {
      for (let c = range.s.c; c < colLimit; c++) {
        const cell = worksheet[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
        if (!cell) continue;
        const entry: CellValue = {};
        if (cell.f) entry.f = `=${cell.f}`;
        if (cell.t === 'n') {
          entry.v = cell.v as number;
          if (workbook.Workbook?.WBProps?.date1904 && typeof entry.v === 'number' && cell.z && calendarFormat(String(cell.z))) entry.v += DATE_1904_OFFSET;
          entry.t = 2;
        }
        else if (cell.t === 'b') { entry.v = cell.v ? 1 : 0; entry.t = 3; }
        else if (cell.t === 'd') { entry.v = dateToSerial(cell.v as Date); entry.t = 2; }
        else if (cell.t === 'e') entry.v = cell.w ?? '#ERROR!';
        else if (cell.v !== undefined) { entry.v = toNfc(String(cell.v)); entry.t = 1; }
        if (cell.z && cell.z !== 'General') {
          const pattern = String(cell.z);
          let id = formatStyleIds.get(pattern);
          if (!id) {
            id = `n${formatStyleIds.size + 1}`;
            formatStyleIds.set(pattern, id);
            data.styles[id] = { n: { pattern } };
          }
          entry.s = id;
        }
        (sheet.cellData[r] ??= {})[c] = entry;
      }
    }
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
    data.sheetOrder.push(sheet.id);
    data.sheets[sheet.id] = sheet;
  }
  if (!data.sheetOrder.length) throw new Error('Bảng tính không có trang tính.');
  return data;
}

export async function readSpreadsheet(buffer: ArrayBuffer, fileName: string): Promise<WorkbookData> {
  const name = fileName.replace(/\.[^.]+$/, '') || 'Bảng tính';
  const extension = fileName.split('.').pop()?.toLowerCase() ?? '';
  if (!buffer.byteLength) throw new Error('Tệp trống, không có dữ liệu để mở.');
  if (extension === 'csv' || extension === 'tsv' || extension === 'txt') return delimitedToWorkbook(buffer, name, extension);
  const zip = await openSpreadsheetPackage(buffer, extension || 'xlsx');
  if (zip && (extension === 'xlsx' || extension === 'xlsm' || extension === '')) {
    let data: WorkbookData;
    try {
      data = await excelJsToWorkbook(buffer, name, zip);
    } catch {
      data = sheetJsToWorkbook(buffer, name);
    }
    await attachAutomation(data, zip);
    data.sourcePackage = await captureSourcePackage(zip, data).catch(() => undefined);
    return data;
  }
  return sheetJsToWorkbook(buffer, name);
}

async function attachAutomation(data: WorkbookData, zip: JSZip) {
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

async function loadWithSourceParts(written: ArrayBuffer, data: WorkbookData) {
  if (!data.sourcePackage) return JSZip.loadAsync(written);
  try {
    const zip = await JSZip.loadAsync(written);
    await restoreSourcePackage(zip, data);
    return zip;
  } catch (error) {
    console.warn('Original workbook parts could not be restored:', error);
    return JSZip.loadAsync(written);
  }
}

async function finishPackage(data: WorkbookData, written: ArrayBuffer, macroEnabled: boolean, normalFont: Pick<ExcelJS.Font, 'name' | 'size' | 'bold' | 'italic'>): Promise<ArrayBuffer> {
  const buttons = collectButtons(data);
  const hasBundle = !!data.automation?.macros?.length || buttons.length > 0;
  const project = data.vba;
  const zip = await loadWithSourceParts(written, data);
  const styles = zip.file('xl/styles.xml')!;
  const styleXml = await styles.async('string');
  const name = normalFont.name.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const font = `<font>${normalFont.bold ? '<b/>' : ''}${normalFont.italic ? '<i/>' : ''}<sz val="${normalFont.size}"/><color theme="1"/><name val="${name}"/></font>`;
  zip.file(styles.name, styleXml.replace(/(<fonts\b[^>]*>)<font>[\s\S]*?<\/font>/, (_, list: string) => list + font));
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
  const output = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength) as ArrayBuffer;
}

const resolveStyle = resolveCellStyle;

const toExcelValue = (cell: CellValue): ExcelJS.CellValue => {
  if (cell.f) {
    const formula = cell.f.replace(/^=/, '');
    const result = cell.v === undefined || cell.v === null ? undefined : cell.v;
    return { formula, result: result as ExcelJS.CellFormulaValue['result'] } as ExcelJS.CellFormulaValue;
  }
  if (cell.p?.body?.dataStream) return cell.p.body.dataStream.replace(/\r\n$/, '').replace(/\r/g, '\n');
  if (cell.v === undefined || cell.v === null) return null;
  if (cell.t === 3) return Boolean(cell.v);
  if (cell.t === 2 || (typeof cell.v === 'number' && cell.t !== 1 && cell.t !== 4)) return Number(cell.v);
  return String(cell.v);
};

export async function writeWorkbookXlsx(data: WorkbookData, options: { macroEnabled?: boolean } = {}): Promise<ArrayBuffer> {
  const workbook = new ExcelJS.Workbook();
  const normal = resolveStyle(data, data.defaultStyle);
  const normalFont = {
    name: normal?.ff || 'Arial',
    size: normal?.fs && Number.isFinite(normal.fs) && normal.fs > 0 ? normal.fs : 11,
    bold: normal?.bl === 1,
    italic: normal?.it === 1,
  };
  const digitWidth = excelDigitWidth(normalFont);
  workbook.creator = 'Office 23';
  workbook.created = new Date();
  for (const sheetId of data.sheetOrder) {
    const sheet = data.sheets[sheetId];
    if (!sheet) continue;
    const zoom = sheet.zoomRatio && sheet.zoomRatio !== 1 ? { zoomScale: Math.round(sheet.zoomRatio * 100), zoomScaleNormal: Math.round(sheet.zoomRatio * 100) } : {};
    const freeze = sheet.freeze && (sheet.freeze.xSplit > 0 || sheet.freeze.ySplit > 0)
      ? [{ state: 'frozen' as const, xSplit: sheet.freeze.xSplit, ySplit: sheet.freeze.ySplit, showGridLines: sheet.showGridlines !== 0, ...zoom }]
      : [{ showGridLines: sheet.showGridlines !== 0, ...zoom }];
    const worksheet = workbook.addWorksheet(sheet.name.slice(0, 31) || 'Sheet', {
      views: freeze,
      properties: {
        ...(sheet.defaultRowHeight && { defaultRowHeight: sheet.defaultRowHeight * 0.75 }),
        ...(sheet.defaultColumnWidth && { defaultColWidth: sheet.defaultColumnWidth / digitWidth }),
        ...(sheet.tabColor && { tabColor: { argb: toArgb(sheet.tabColor)! } }),
      },
      state: sheet.hidden ? 'hidden' : 'visible',
    });
    for (const [colKey, column] of Object.entries(sheet.columnData ?? {})) {
      const col = worksheet.getColumn(Number(colKey) + 1);
      if (column?.w) {
        col.width = column.w / digitWidth;
        if (col.width === 9) col.numFmt = 'General';
      }
      if (column?.hd) col.hidden = true;
    }
    for (const [rowKey, row] of Object.entries(sheet.rowData ?? {})) {
      const excelRow = worksheet.getRow(Number(rowKey) + 1);
      if (row?.h && row.ia !== 1 && (row.ia === 0 || row.ah === undefined)) excelRow.height = row.h * 0.75;
      if (row?.hd) excelRow.hidden = true;
    }
    for (const [rowKey, columns] of Object.entries(sheet.cellData ?? {})) {
      for (const [colKey, cell] of Object.entries(columns ?? {})) {
        if (!cell) continue;
        const target = worksheet.getCell(Number(rowKey) + 1, Number(colKey) + 1);
        const value = toExcelValue(cell);
        if (value !== null) target.value = value;
        const style = resolveStyle(data, cell.s);
        if (!style) continue;
        const font: Partial<ExcelJS.Font> = {};
        if (style.ff) font.name = style.ff;
        if (style.fs) font.size = style.fs;
        if (style.bl) font.bold = true;
        if (style.it) font.italic = true;
        if (style.ul?.s) font.underline = true;
        if (style.st?.s) font.strike = true;
        if (style.va === 3) font.vertAlign = 'superscript';
        if (style.va === 2) font.vertAlign = 'subscript';
        const color = toArgb(style.cl?.rgb);
        if (color) font.color = { argb: color };
        if (Object.keys(font).length) target.font = font;
        const background = toArgb(style.bg?.rgb);
        if (background) target.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: background } };
        const alignment: Partial<ExcelJS.Alignment> = {};
        if (style.ht && H_ALIGN_FROM_UNIVER[style.ht]) alignment.horizontal = H_ALIGN_FROM_UNIVER[style.ht];
        if (style.vt && V_ALIGN_FROM_UNIVER[style.vt]) alignment.vertical = V_ALIGN_FROM_UNIVER[style.vt];
        if (style.tb === 3) alignment.wrapText = true;
        if (style.tr?.a) alignment.textRotation = style.tr.a;
        if (Object.keys(alignment).length) target.alignment = alignment;
        if (style.bd) {
          const border: Partial<ExcelJS.Borders> = {};
          for (const [key, side] of [['t', 'top'], ['b', 'bottom'], ['l', 'left'], ['r', 'right']] as const) {
            const item = style.bd[key];
            if (item && item.s) border[side] = { style: BORDER_FROM_UNIVER[item.s] ?? 'thin', color: { argb: toArgb(item.cl?.rgb) ?? 'FF000000' } };
          }
          if (Object.keys(border).length) target.border = border;
        }
        if (style.n?.pattern) target.numFmt = style.n.pattern;
      }
    }
    for (const merge of sheet.mergeData ?? []) {
      if (isCenterAcrossMerge(sheet, merge) && resolveStyle(data, sheet.cellData[merge.startRow]?.[merge.startColumn]?.s)?.ht === 2) {
        for (let column = merge.startColumn; column <= merge.endColumn; column += 1) {
          const target = worksheet.getCell(merge.startRow + 1, column + 1);
          target.alignment = { ...(target.alignment ?? {}), horizontal: 'centerContinuous' };
        }
        continue;
      }
      try {
        worksheet.mergeCells(merge.startRow + 1, merge.startColumn + 1, merge.endRow + 1, merge.endColumn + 1);
      } catch {
        continue;
      }
    }
  }
  if (!workbook.worksheets.length) workbook.addWorksheet('Sheet1');
  const written = await workbook.xlsx.writeBuffer() as ArrayBuffer | Uint8Array;
  const buffer = written instanceof ArrayBuffer ? written : (written.buffer.slice(written.byteOffset, written.byteOffset + written.byteLength) as ArrayBuffer);
  return finishPackage(data, buffer, options.macroEnabled === true, normalFont);
}
