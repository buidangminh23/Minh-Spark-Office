import type JSZip from 'jszip';
import type { WorkbookData } from './sheetTypes';
import type { ConditionalFormat } from './xlsxConditionalFormat';
import { readConditionalFormats, readDifferentials, shownFormats, uniquePriorities, type FormatStyles } from './xlsxConditionalImport';
import { readWorkbookFonts } from './xlsxExtras';
import { filterElement, readShownFilter, type AppFilter, type ShownFilter } from './xlsxFilters';
import { readSheetNotes, type AppNote } from './xlsxNotes';
import { readRelationships, relsPathOf, resolveTarget } from './xlsxPreserve';

type Resource = { name: string; data: string };
export type ShownRules = { filters: Record<string, ShownFilter>; theme?: string[] };

export const FORMAT_RESOURCE = 'SHEET_CONDITIONAL_FORMATTING_PLUGIN';
export const FILTER_RESOURCE = 'SHEET_FILTER_PLUGIN';
export const NOTE_RESOURCE = 'SHEET_NOTE_PLUGIN';

export const formatPrefix = (sheetIndex: number) => `xl-cf-${sheetIndex + 1}`;
export const notePrefix = (sheetIndex: number) => `xl-note-${sheetIndex + 1}`;

export async function readFormatStyles(zip: JSZip, locale: string): Promise<FormatStyles> {
  const [styles, { theme }] = await Promise.all([zip.file('xl/styles.xml')?.async('string'), readWorkbookFonts(zip, locale)]);
  return { differentials: readDifferentials(styles ?? ''), theme };
}

export function replaceResources(data: WorkbookData, entries: [string, Record<string, unknown>][]) {
  const resources: Resource[] = entries.flatMap(([name, value]) => (Object.keys(value).length ? [{ name, data: JSON.stringify(value) }] : []));
  if (!resources.length) return;
  const replaced = new Set(resources.map((resource) => resource.name));
  data.resources = [...((data.resources ?? []) as Resource[]).filter((resource) => !replaced.has(resource.name)), ...resources];
}

export async function attachShownRules(data: WorkbookData, zip: JSZip, sheetPaths: string[]): Promise<ShownRules> {
  const formats: Record<string, ConditionalFormat[]> = {};
  const filters: Record<string, AppFilter> = {};
  const notes: Record<string, Record<number, Record<number, AppNote>>> = {};
  const shown: ShownRules = { filters: {} };
  let styles: FormatStyles | undefined;
  for (const [index, id] of data.sheetOrder.entries()) {
    const sheet = data.sheets[id];
    const path = sheetPaths[index];
    const xml = sheet && path ? await zip.file(path)?.async('string') : undefined;
    if (!xml) continue;
    const tail = xml.replace(/<sheetData\b[^>]*>[\s\S]*<\/sheetData>/, '');
    const relationships = readRelationships(await zip.file(relsPathOf(path))?.async('string'));
    const tables: string[] = [];
    for (const item of relationships) if (item.type.endsWith('/table') && !item.external) tables.push(await zip.file(resolveTarget(path, item.target))?.async('string') ?? '');
    if (/<(?:x14:)?cfRule\b/.test(tail)) {
      styles ??= await readFormatStyles(zip, data.locale);
      const rules = shownFormats(readConditionalFormats(uniquePriorities(tail), styles, sheet.rowCount, sheet.columnCount, formatPrefix(index)), sheet);
      if (rules.length) formats[id] = rules;
    }
    if (filterElement(tail) || tables.some((table) => filterElement(table))) {
      styles ??= await readFormatStyles(zip, data.locale);
      const filter = await readShownFilter(tail, tables, data, sheet, styles);
      if (filter) {
        shown.filters[id] = filter;
        filters[id] = filter.model;
      }
    }
    for (const note of (await readSheetNotes(zip, path, sheet, notePrefix(index), relationships)).values()) ((notes[id] ??= {})[note.row] ??= {})[note.col] = note;
  }
  if (styles) shown.theme = [...styles.theme];
  replaceResources(data, [[FORMAT_RESOURCE, formats], [FILTER_RESOURCE, filters], [NOTE_RESOURCE, notes]]);
  return shown;
}
