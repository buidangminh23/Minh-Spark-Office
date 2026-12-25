import type JSZip from 'jszip';
import { MARGIN_PRESETS, type MarginPresetDef, type MarginPresetId } from './print/printLayout';
import { OUTLINE_KEY } from './xlsxExtras';
import { insertSheetChild, joinRoot, splitRoot, type SplitXml } from './xlsxPreserve';
import { escapeXml, readAttribute, writeAttribute } from './xlsxRewrite';
import { worksheetPaths } from './xlsmPackage';
import type { SheetData, WorkbookData } from './sheetTypes';
import type { SheetHeaderFooter, SheetOutlineGroup, SheetPrintSettings } from './storage';

export type SheetPageSetup = { settings: SheetPrintSettings; defaults: SheetPrintSettings; activeSheetId?: string };
export type Outlines = Record<string, { rows: SheetOutlineGroup[]; cols: SheetOutlineGroup[] }>;

const MM_PER_INCH = 25.4;
const MAX_EXCEL_OUTLINE = 7;
const MAX_ROW = 1_048_576;
const MAX_COLUMN = 16_384;
const PAPER_CODES: Record<string, number> = {
  Letter: 1, Tabloid: 3, Legal: 5, Statement: 6, Executive: 7, A3: 8, A4: 9, A5: 11, JISB4: 12, JISB5: 13, Folio: 14, Quarto: 15,
  Env10: 20, DL: 27, C5: 28, C4: 30, C6: 31, B4: 33, B5: 34, B6: 35, Monarch: 37, Hagaki: 43, A2: 66, A6: 70, JISB6: 88,
};
const LEGACY_MARGINS: Record<string, MarginPresetId> = { narrow: 'excelNarrow', wide: 'excelWide' };
const HEADER_CODES: Record<string, string> = { page: '&P', pages: '&N', sheet: '&A', file: '&F', date: '&D', time: '&T' };

const outlineDepth = (groups: SheetOutlineGroup[], limit: number) => {
  const levels = new Map<number, number>();
  for (const group of groups) for (let index = Math.max(0, group.start); index <= Math.min(group.end, limit - 1); index += 1) levels.set(index, (levels.get(index) ?? 0) + 1);
  return levels;
};

function withLevels<T extends { custom?: Record<string, unknown> }>(entries: Record<number, T>, levels: Map<number, number>): Record<number, T> {
  if (!levels.size) return entries;
  const next = { ...entries };
  for (const [index, level] of levels) {
    const kept = Number(next[index]?.custom?.[OUTLINE_KEY]) || 0;
    next[index] = { ...next[index], custom: { ...next[index]?.custom, [OUTLINE_KEY]: Math.min(MAX_EXCEL_OUTLINE, kept + level) } };
  }
  return next;
}

export function withOutlineLevels(data: WorkbookData, outlines: Outlines | undefined): WorkbookData {
  if (!outlines) return data;
  const sheets: Record<string, SheetData> = { ...data.sheets };
  for (const [id, outline] of Object.entries(outlines)) {
    const sheet = sheets[id];
    if (!sheet || (!outline.rows.length && !outline.cols.length)) continue;
    sheets[id] = {
      ...sheet,
      rowData: withLevels(sheet.rowData ?? {}, outlineDepth(outline.rows, sheet.rowCount)),
      columnData: withLevels(sheet.columnData ?? {}, outlineDepth(outline.cols, sheet.columnCount)),
    };
  }
  return { ...data, sheets };
}

const inches = (mm: number) => String(Math.round(mm / MM_PER_INCH * 1000) / 1000);

function pageMargins(settings: SheetPrintSettings): MarginPresetDef | undefined {
  if (settings.marginPreset === 'custom') return settings.customMargins && { name: '', family: 'none', ...settings.customMargins };
  return MARGIN_PRESETS[settings.marginPreset as MarginPresetId] ?? MARGIN_PRESETS[LEGACY_MARGINS[settings.margins]];
}

function headerText(band: SheetHeaderFooter) {
  const part = (code: string, value: string) => {
    if (!value) return '';
    const text = value.replace(/&\[(Page|Pages|Sheet|File|Date|Time)\]|&/gi, (whole, token?: string) => (token ? HEADER_CODES[token.toLowerCase()] : `${whole}&`));
    return code + text.replace(/\r\n?/g, '\n');
  };
  return part('&L', band.left) + part('&C', band.center) + part('&R', band.right);
}

const printRange = (area: string | undefined) => {
  const match = /^\$?([A-Z]{1,3})\$?([1-9]\d*)(?::\$?([A-Z]{1,3})\$?([1-9]\d*))?$/i.exec((area ?? '').split('!').pop()!.trim());
  if (!match) return undefined;
  const [, column, row, endColumn = column, endRow = row] = match;
  return `$${column.toUpperCase()}$${row}:$${endColumn.toUpperCase()}$${endRow}`;
};

const childXml = (sheet: SplitXml, name: string) => sheet.children.find((child) => child.name === name)?.xml;

function putChild(sheet: SplitXml, name: string, xml: string) {
  sheet.children = sheet.children.filter((child) => child.name !== name);
  insertSheetChild(sheet, name, xml);
}

function putAttributes(sheet: SplitXml, name: string, attributes: Record<string, string | undefined>) {
  let xml = childXml(sheet, name) ?? `<${name}/>`;
  for (const [key, value] of Object.entries(attributes)) xml = writeAttribute(xml, key, value);
  putChild(sheet, name, xml);
}

function setFitToPage(sheet: SplitXml, fit: boolean) {
  const current = childXml(sheet, 'sheetPr') ?? '<sheetPr/>';
  const open = current.endsWith('/>') ? `${current.slice(0, -2)}></sheetPr>` : current;
  const property = /<pageSetUpPr\b[^>]*\/>/.exec(open)?.[0];
  const next = writeAttribute(property ?? '<pageSetUpPr/>', 'fitToPage', fit ? '1' : undefined);
  putChild(sheet, 'sheetPr', property ? open.replace(property, next) : open.replace('</sheetPr>', `${next}</sheetPr>`));
}

function writeScale(sheet: SplitXml, settings: SheetPrintSettings) {
  const mode = settings.scaleMode && settings.scaleMode !== 'auto' ? settings.scaleMode : settings.fitToPage ? 'fit-width' : 'actual';
  const fit = mode === 'fit-width' || mode === 'fit-page';
  const percent = mode === 'custom' ? Math.min(400, Math.max(10, Math.round((settings.customScale ?? 1) * 100))) : 100;
  setFitToPage(sheet, fit);
  putAttributes(sheet, 'pageSetup', { scale: fit || percent === 100 ? undefined : String(percent), fitToWidth: undefined, fitToHeight: mode === 'fit-width' ? '0' : undefined });
}

function writeBand(sheet: SplitXml, element: 'oddHeader' | 'oddFooter', band: SheetHeaderFooter) {
  const current = childXml(sheet, 'headerFooter') ?? '<headerFooter/>';
  const open = current.endsWith('/>') ? `${current.slice(0, -2)}></headerFooter>` : current;
  const head = /^<headerFooter\b[^>]*>/.exec(open)![0];
  const parts = ['oddHeader', 'oddFooter', 'evenHeader', 'evenFooter', 'firstHeader', 'firstFooter'].map((name) => {
    if (name === element) return `<${name}>${escapeXml(headerText(band))}</${name}>`;
    return new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`).exec(open)?.[0] ?? '';
  });
  putChild(sheet, 'headerFooter', `${head}${parts.join('')}</headerFooter>`);
}

function writeRowBreaks(sheet: SplitXml, rows: number[]) {
  const breaks = new Map<number, string>();
  for (const [tag] of (childXml(sheet, 'rowBreaks') ?? '').matchAll(/<brk\b[^>]*\/>/g)) breaks.set(Number(readAttribute(tag, 'id')), tag);
  for (const row of rows) if (Number.isInteger(row) && row > 0 && row < MAX_ROW) breaks.set(row, `<brk id="${row}" max="${MAX_COLUMN - 1}" man="1"/>`);
  if (!breaks.size) return;
  const tags = [...breaks].sort(([a], [b]) => a - b).map(([, tag]) => tag);
  const manual = tags.filter((tag) => /\bman="(?:1|true)"/.test(tag)).length;
  putChild(sheet, 'rowBreaks', `<rowBreaks count="${tags.length}" manualBreakCount="${manual}">${tags.join('')}</rowBreaks>`);
}

function writePrintNames(workbook: string, names: { name: string; index: number; body: string }[]) {
  if (!names.length) return workbook;
  const replaced = new Set(names.map((entry) => `${entry.name}|${entry.index}`));
  const added = names.filter((entry) => entry.body).map((entry) => `<definedName name="${entry.name}" localSheetId="${entry.index}">${escapeXml(entry.body)}</definedName>`).join('');
  const kept = workbook.replace(/<definedName\b[^>]*>[^<]*<\/definedName>/g, (whole) => (replaced.has(`${readAttribute(whole, 'name')}|${readAttribute(whole, 'localSheetId')}`) ? '' : whole));
  if (!added) return kept.replace(/<definedNames>\s*<\/definedNames>/, '');
  if (kept.includes('</definedNames>')) return kept.replace('</definedNames>', () => `${added}</definedNames>`);
  const anchor = /<\/externalReferences>/.exec(kept)?.[0] ?? '</sheets>';
  return kept.replace(anchor, () => `${anchor}<definedNames>${added}</definedNames>`);
}

export async function writePageSetup(zip: JSZip, data: WorkbookData, sheetNames: string[]) {
  const setup = data.pageSetup;
  if (!setup) return;
  const { settings, defaults, activeSheetId } = setup;
  const changed = (...keys: (keyof SheetPrintSettings)[]) => !data.sourcePackage || keys.some((key) => JSON.stringify(settings[key]) !== JSON.stringify(defaults[key]));
  const paths = await worksheetPaths(zip);
  const names: { name: string; index: number; body: string }[] = [];
  for (const [index, id] of data.sheetOrder.filter((sheetId) => data.sheets[sheetId]).entries()) {
    const file = paths[index] ? zip.file(paths[index]) : null;
    const sheet = file && splitRoot(await file.async('string'), 'worksheet');
    if (!file || !sheet) continue;
    const quoted = `'${sheetNames[index].replaceAll("'", "''")}'`;
    if (changed('showGridlines', 'printHeadings')) putAttributes(sheet, 'printOptions', { headings: settings.printHeadings ? '1' : undefined, gridLines: settings.showGridlines ? '1' : undefined });
    if (changed('marginPreset', 'customMargins', 'margins')) {
      const margins = pageMargins(settings);
      if (margins) putChild(sheet, 'pageMargins', `<pageMargins left="${inches(margins.left)}" right="${inches(margins.right)}" top="${inches(margins.top)}" bottom="${inches(margins.bottom)}" header="${inches(margins.header ?? Math.min(7.62, margins.top))}" footer="${inches(margins.footer ?? Math.min(7.62, margins.bottom))}"/>`);
    }
    const paper = PAPER_CODES[settings.paper ?? settings.paperSize];
    if (paper && changed('paper', 'paperSize')) putAttributes(sheet, 'pageSetup', { paperSize: String(paper), paperWidth: undefined, paperHeight: undefined, 'r:id': undefined });
    if (changed('orientation')) putAttributes(sheet, 'pageSetup', { orientation: settings.orientation, 'r:id': undefined });
    if (changed('scaleMode', 'customScale', 'fitToPage')) writeScale(sheet, settings);
    if (settings.header) writeBand(sheet, 'oddHeader', settings.header);
    if (settings.footer) writeBand(sheet, 'oddFooter', settings.footer);
    writeRowBreaks(sheet, settings.pageBreaks?.[id] ?? []);
    const chosenArea = settings.printAreas?.[id] ?? (id === activeSheetId ? settings.printArea : undefined);
    const area = printRange(chosenArea);
    if (area) names.push({ name: '_xlnm.Print_Area', index, body: `${quoted}!${area}` });
    else if (settings.printAreas?.[id] === '') names.push({ name: '_xlnm.Print_Area', index, body: '' });
    const titles = Math.min(MAX_ROW, Math.trunc(settings.printTitleRows ?? 0));
    if (titles > 0) names.push({ name: '_xlnm.Print_Titles', index, body: `${quoted}!$1:$${titles}` });
    zip.file(file.name, joinRoot(sheet));
  }
  const workbook = zip.file('xl/workbook.xml');
  if (workbook) zip.file(workbook.name, writePrintNames(await workbook.async('string'), names));
}
