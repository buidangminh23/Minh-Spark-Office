import type { CellStyle, CellValue, WorkbookData } from './sheetTypes';
import { inferDelimitedCell, type DelimitedCell } from './delimitedTable';

export const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
export const MAX_CELL_TEXT = 32_767;
export const escapeCellText = (text: string) => text.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_');
export const cellTooLong = (sheet: string, address: string) => new Error(`Ô ${address} của trang “${sheet}” dài hơn 32.767 ký tự, vượt giới hạn của Excel. Hãy chia nhỏ nội dung ô rồi xuất lại.`);
export const MAX_IMPORT_ROWS = 20000;
export const MAX_IMPORT_COLS = 500;

export const normalizeHexColor = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const hex = value.trim().replace(/^#/, '');
  if (/^[0-9a-f]{8}$/i.test(hex)) return `#${hex.slice(2).toUpperCase()}`;
  if (/^[0-9a-f]{6}$/i.test(hex)) return `#${hex.toUpperCase()}`;
  if (/^[0-9a-f]{3}$/i.test(hex)) return `#${hex.split('').map((char) => char + char).join('').toUpperCase()}`;
  return undefined;
};

const RGB_CHANNEL = String.raw`\s*\d{1,3}(?:\.\d+)?%?\s*`;
const RGB_FUNCTION = new RegExp(String.raw`^rgba?\(${RGB_CHANNEL},${RGB_CHANNEL},${RGB_CHANNEL}(?:,\s*(?:0|1|0?\.\d+)\s*)?\)$`, 'i');

export const safeCssColor = (value: unknown): string | undefined => {
  const hex = normalizeHexColor(value);
  if (hex) return hex;
  if (typeof value === 'string' && RGB_FUNCTION.test(value.trim())) return value.trim();
  return undefined;
};

export const DEFAULT_SHEET_FONT_FAMILY = 'Arial';

export const importedFontFamily = (name: string): string =>
  /^segoe ui(?:\s|$)/i.test(name.trim()) ? DEFAULT_SHEET_FONT_FAMILY : name;

export const toNfc = (text: string): string => text.normalize('NFC');

export const delimitedCellValue = (cell: DelimitedCell): { value: CellValue; format?: string } => {
  if (cell.kind === 'boolean') return { value: { v: cell.value ? 1 : 0, t: 3 } };
  if (cell.kind === 'number') return { value: { v: cell.value, t: 2 }, format: cell.format };
  if (cell.kind === 'date') return { value: { v: (cell.value.getTime() - EXCEL_EPOCH) / 86400000, t: 2 }, format: cell.format };
  return { value: { v: cell.value, t: 1 } };
};

export const inferDelimitedValue = (text: string): CellValue => delimitedCellValue(inferDelimitedCell(text)).value;

export const resolveCellStyle = (workbook: WorkbookData, style: CellValue['s']): CellStyle | undefined => {
  if (!style) return undefined;
  if (typeof style === 'string') return workbook.styles[style] ?? undefined;
  return style;
};
