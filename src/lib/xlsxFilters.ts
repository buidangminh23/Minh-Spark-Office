import { localName, parseXml, type XmlNode } from './miniXml';
import type { CellValue, SheetData, WorkbookData } from './sheetTypes';
import { cellName, type SheetAxes } from './sheetShift';
import { differentialLook, readRanges, type FormatStyles } from './xlsxConditionalImport';
import type { GridRange } from './xlsxExtras';
import { escapeXml, readAttribute, writeAttribute } from './xlsxRewrite';
import { resolveCellStyle } from './xlsxShared';

export type FilterColumn = {
  colId: number;
  filters?: { blank?: boolean; filters?: string[] };
  customFilters?: { and?: number; customFilters: { val: string | number; operator?: string }[] };
  colorFilters?: { cellFillColors?: (string | null)[]; cellTextColors?: (string | null)[] };
};
export type AppFilter = { ref: GridRange; filterColumns?: FilterColumn[]; cachedFilteredOut?: number[] };
export type ShownFilter = { model: AppFilter; table?: string };

const FILTER = /<autoFilter\b[^>]*?(?:\/>|>[\s\S]*?<\/autoFilter>)/;
const COLUMN = /<filterColumn\b[^>]*?(?:\/>|>[\s\S]*?<\/filterColumn>)/g;
const CRITERIA = /<(?:filters|customFilters|top10|dynamicFilter|colorFilter|iconFilter)\b/;

const childrenOf = (node: XmlNode | undefined, name: string) => node?.children.filter((item) => localName(item.name) === name) ?? [];

export type NumberText = (pattern: string, value: number) => string;

export const shownText = (data: WorkbookData, cell: CellValue | undefined, numberText: NumberText): string => {
  if (!cell) return '';
  if (cell.p?.body?.dataStream) return cell.p.body.dataStream.replace(/\r\n$/, '').replace(/\r/g, '');
  if (cell.v === undefined || cell.v === null) return '';
  if (cell.t === 3) return cell.v ? 'TRUE' : 'FALSE';
  if (typeof cell.v !== 'number') return String(cell.v);
  const pattern = resolveCellStyle(data, cell.s)?.n?.pattern;
  return numberText(pattern && pattern !== '@' ? pattern : 'General', cell.v);
};

function readColumn(node: XmlNode, colId: number, texts: () => string[], styles: FormatStyles): FilterColumn | null {
  const body = node.children.find((item) => CRITERIA.test(`<${localName(item.name)} `));
  if (!body) return null;
  switch (localName(body.name)) {
    case 'filters': {
      const stored = childrenOf(body, 'filter').map((item) => item.attrs.val ?? '');
      const blank = body.attrs.blank === '1' || body.attrs.blank === 'true';
      return { colId, filters: { ...(blank && { blank }), filters: [...new Set([...stored, ...texts()])] } };
    }
    case 'customFilters': {
      const customFilters = childrenOf(body, 'customFilter').map((item) => {
        const text = item.attrs.val ?? '';
        const operator = item.attrs.operator;
        return { val: operator && text.trim() && Number.isFinite(Number(text)) ? Number(text) : text, ...(operator && operator !== 'equal' && { operator }) };
      });
      return { colId, customFilters: { ...((body.attrs.and === '1' || body.attrs.and === 'true') && { and: 1 }), customFilters } };
    }
    case 'colorFilter': {
      const look = differentialLook(styles.differentials[Number(body.attrs.dxfId ?? -1)], styles.theme);
      const cellColor = !['0', 'false'].includes(body.attrs.cellColor ?? '1');
      return { colId, colorFilters: cellColor ? { cellFillColors: [look.bg?.rgb ?? null] } : { cellTextColors: [look.cl?.rgb ?? null] } };
    }
    default: return { colId, filters: { filters: texts() } };
  }
}

function readFilter(xml: string, data: WorkbookData, sheet: SheetData, styles: FormatStyles, numberText: NumberText): AppFilter | null {
  const node = parseXml(xml).children[0];
  const ref = readRanges(node?.attrs.ref ?? '', sheet.rowCount, sheet.columnCount)[0];
  if (!node || !ref) return null;
  const visible: number[] = [];
  const hidden: number[] = [];
  for (let row = ref.startRow + 1; row <= ref.endRow; row += 1) (sheet.rowData[row]?.hd ? hidden : visible).push(row);
  const filterColumns: FilterColumn[] = [];
  for (const entry of childrenOf(node, 'filterColumn')) {
    const colId = ref.startColumn + Number(entry.attrs.colId ?? 0);
    if (colId > ref.endColumn) continue;
    const texts = () => [...new Set(visible.map((row) => shownText(data, sheet.cellData[row]?.[colId], numberText)).filter(Boolean))];
    const column = readColumn(entry, colId, texts, styles);
    if (column) filterColumns.push(column);
  }
  return { ref, filterColumns, ...(filterColumns.length && { cachedFilteredOut: hidden }) };
}

export async function readShownFilter(sheetXml: string, tables: string[], data: WorkbookData, sheet: SheetData, styles: FormatStyles): Promise<ShownFilter | null> {
  const { numfmt } = await import('@univerjs/core');
  const numberText: NumberText = (pattern, value) => numfmt.format(pattern, value, { locale: 'vi', throws: false });
  const own = FILTER.exec(sheetXml.replace(/<customSheetViews\b[\s\S]*?<\/customSheetViews>/, ''))?.[0];
  if (own) {
    const model = readFilter(own, data, sheet, styles, numberText);
    return model && { model };
  }
  const filtered = tables.filter((table) => FILTER.test(table));
  const table = filtered.find((item) => CRITERIA.test(FILTER.exec(item)![0])) ?? (filtered.length === 1 ? filtered[0] : undefined);
  const model = table && readFilter(FILTER.exec(table)![0], data, sheet, styles, numberText);
  return model ? { model, table: tableName(table) } : null;
}

export const tableName = (xml: string) => {
  const root = /<table\b[^>]*>/.exec(xml)?.[0] ?? '';
  return readAttribute(root, 'displayName') ?? readAttribute(root, 'name') ?? '';
};

const plain = (value: string) => (/^-?\d+,\d+$/.test(value) ? value.replace(',', '.') : value);
const columnSignature = (column: FilterColumn) => JSON.stringify([
  column.filters ? [!!column.filters.blank, [...new Set((column.filters.filters ?? []).map(plain))].sort()] : null,
  column.customFilters ? [!!column.customFilters.and, column.customFilters.customFilters.map((item) => [item.operator ?? '', String(item.val)])] : null,
  column.colorFilters ? [column.colorFilters.cellFillColors ?? [], column.colorFilters.cellTextColors ?? []] : null,
]);

function columnXml(column: FilterColumn, addStyle: (xml: string) => number) {
  if (column.filters) return `<filters${column.filters.blank ? ' blank="1"' : ''}>${(column.filters.filters ?? []).map((value) => `<filter val="${escapeXml(String(value))}"/>`).join('')}</filters>`;
  if (column.customFilters) return `<customFilters${column.customFilters.and ? ' and="1"' : ''}>${column.customFilters.customFilters.slice(0, 2).map((item) => `<customFilter${item.operator && item.operator !== 'equal' ? ` operator="${escapeXml(item.operator)}"` : ''} val="${escapeXml(String(item.val))}"/>`).join('')}</customFilters>`;
  const fill = column.colorFilters?.cellFillColors?.[0];
  const text = column.colorFilters?.cellTextColors?.[0];
  const hex = (color: string) => `FF${color.replace('#', '').toUpperCase()}`;
  if (column.colorFilters?.cellFillColors?.length) return `<colorFilter dxfId="${addStyle(fill ? `<dxf><fill><patternFill patternType="solid"><fgColor rgb="${hex(fill)}"/><bgColor rgb="${hex(fill)}"/></patternFill></fill></dxf>` : '<dxf><fill><patternFill patternType="none"/></fill></dxf>')}"/>`;
  if (column.colorFilters?.cellTextColors?.length) return `<colorFilter dxfId="${addStyle(text ? `<dxf><font><color rgb="${hex(text)}"/></font></dxf>` : '<dxf><font><color auto="1"/></font></dxf>')}" cellColor="0"/>`;
  return '';
}

export const filterArea = ({ ref }: AppFilter) => `${cellName(ref.startRow, ref.startColumn)}:${cellName(ref.endRow, ref.endColumn)}`;
export const filterElement = (xml: string) => FILTER.exec(xml)?.[0];

export function filterXml(filter: AppFilter, source: string | undefined, shown: AppFilter | undefined, axes: SheetAxes, addStyle: (xml: string) => number, fixedArea?: string) {
  const area = fixedArea ?? filterArea(filter);
  const [start, end = start] = area.split(':');
  const bounds = readRanges(`${start}:${end}`, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)[0];
  const open = source ? /^<autoFilter\b[^>]*>/.exec(source)![0].replace(/\/>$/, '>') : '<autoFilter>';
  const from = source ? readRanges(readAttribute(open, 'ref') ?? '', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)[0]?.startColumn ?? 0 : 0;
  const existing = new Map((source?.match(COLUMN) ?? []).map((item) => [from + Number(readAttribute(item, 'colId') ?? 0), item]));
  const known = new Map((shown?.filterColumns ?? []).map((column) => [axes.columns.exact(column.colId), columnSignature(column)]));
  const columns = new Map<number, string>();
  for (const [at, item] of existing) if (!CRITERIA.test(item)) columns.set(at, item);
  for (const column of filter.filterColumns ?? []) {
    const kept = existing.get(column.colId);
    if (kept && known.get(column.colId) === columnSignature(column)) { columns.set(column.colId, kept); continue; }
    const body = columnXml(column, addStyle);
    if (body) columns.set(column.colId, `<filterColumn colId="0">${body}</filterColumn>`);
  }
  const body = [...columns].filter(([at]) => at >= bounds.startColumn && at <= bounds.endColumn).sort(([a], [b]) => a - b).map(([at, item]) => writeAttribute(item, 'colId', String(at - bounds.startColumn))).join('');
  const sort = source && readAttribute(open, 'ref') === area ? /<sortState\b[^>]*?(?:\/>|>[\s\S]*?<\/sortState>)/.exec(source)?.[0] ?? '' : '';
  return `${writeAttribute(open, 'ref', area)}${body}${sort}</autoFilter>`;
}
