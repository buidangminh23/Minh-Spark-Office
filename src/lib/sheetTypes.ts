import type { VbaProjectData } from './vbaProject';
import type { FormButtonMap, FormImageMap } from './formButtons';
import type { ShownRules } from './xlsxShownRules';
import type { SourceDataTable } from './xlsxCellParts';
import type { Outlines, SheetPageSetup } from './xlsxPageSetup';

export type ColorStyle = { rgb?: string };
export type BorderSide = { s: number; cl?: ColorStyle };

export type CellStyle = {
  ff?: string;
  fs?: number;
  it?: number;
  bl?: number;
  ul?: { s?: number; t?: number };
  st?: { s?: number };
  va?: number;
  cl?: ColorStyle;
  bg?: ColorStyle;
  ht?: number;
  vt?: number;
  tb?: number;
  tr?: { a?: number; v?: number };
  pd?: { t?: number; b?: number; l?: number; r?: number };
  stf?: number;
  bd?: { t?: BorderSide | null; b?: BorderSide | null; l?: BorderSide | null; r?: BorderSide | null; tl_br?: BorderSide | null; bl_tr?: BorderSide | null };
  n?: { pattern: string; excel?: number | string } | null;
};

export type CellValue = {
  v?: string | number | boolean | null;
  f?: string;
  t?: number;
  si?: string;
  s?: string | CellStyle | null;
  p?: { id?: string; documentStyle?: Record<string, unknown>; body?: { dataStream?: string; textRuns?: { st: number; ed: number; ts?: CellStyle }[]; paragraphs?: { startIndex: number }[] } };
  custom?: Record<string, unknown>;
};

export type SheetData = {
  id: string;
  name: string;
  defaultStyle?: CellStyle | string;
  rowCount: number;
  columnCount: number;
  defaultColumnWidth?: number;
  defaultRowHeight?: number;
  tabColor?: string;
  hidden?: number;
  cellData: Record<number, Record<number, CellValue>>;
  rowData: Record<number, { h?: number; hd?: number; ia?: number; ah?: number; custom?: Record<string, unknown> }>;
  columnData: Record<number, { w?: number; hd?: number; s?: CellStyle | string | null; custom?: Record<string, unknown> }>;
  mergeData: { startRow: number; endRow: number; startColumn: number; endColumn: number }[];
  freeze?: { xSplit: number; ySplit: number; startRow: number; startColumn: number };
  showGridlines?: number;
  zoomRatio?: number;
  custom?: Record<string, unknown>;
};

export type SourcePackage = { archive: string; sheets: Record<string, string>; order: string[]; tagged?: Record<string, [number, number]>; displayed?: ShownRules; dataTables?: Record<string, SourceDataTable[]> };

export type ImportTruncation = { sheet: string; rows: number; columns: number; keptRows: number; keptColumns: number };

export type SheetNamedTable = { name: string; source?: string; sheetId: string; range: string; color?: string; totals?: boolean; resized?: boolean; columns?: Record<string, string> };

export type WorkbookData = {
  id: string;
  name: string;
  appVersion: string;
  locale: string;
  defaultStyle?: CellStyle | string;
  styles: Record<string, CellStyle>;
  sheetOrder: string[];
  sheets: Record<string, SheetData>;
  resources?: unknown[];
  importTruncation?: ImportTruncation[];
  vba?: VbaProjectData;
  vbaError?: string;
  automation?: AutomationBundle;
  formButtons?: FormButtonMap;
  formImages?: FormImageMap;
  sourcePackage?: SourcePackage;
  tables?: SheetNamedTable[];
  pageSetup?: SheetPageSetup;
  outlines?: Outlines;
};

export type AutomationButton = { sheet: string; row: number; column: number; target: string };

export type AutomationBundle = {
  version: number;
  macros?: unknown[];
  buttons?: AutomationButton[];
};
