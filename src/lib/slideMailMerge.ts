import { duplicateComments } from './slideComments';
import type { SlideData, SlideElement } from './slideTypes';
import { detectDelimiter, parseDelimited } from './delimitedTable';
import { remapAnimationTriggers } from './slideEffects';
import { updateTextLinks } from './slideTextLinks';

export type MergeRecord = Record<string, string>;
export interface MergeTable {
  headers: string[];
  records: MergeRecord[];
}

const TAG = /\{\{([^{}]+)\}\}/g;
const tagKey = (value: string) => value.normalize('NFC').trim();

export function parseMergeTable(source: string): MergeTable {
  const text = source.replace(/^\uFEFF/, '').trim();
  const rows = parseDelimited(text, detectDelimiter(text, 'csv'))
    .map((row) => row.map((cell) => cell.trim()))
    .filter((row) => row.some(Boolean));
  const headers = (rows[0] ?? []).map(tagKey);
  const records = rows.slice(1).map((row) => {
    const record: MergeRecord = Object.create(null);
    headers.forEach((header, index) => {
      if (header && !(header in record)) record[header] = row[index] ?? '';
    });
    return record;
  });
  return { headers: headers.filter(Boolean), records };
}

export function fillMergeTags(text: string, record: MergeRecord): string {
  return text.replace(TAG, (match, name: string) => {
    const key = tagKey(name);
    return key in record ? record[key] : match;
  });
}

export function mergeTagsOf(slide: SlideData): string[] {
  const texts = slide.elements.flatMap((el) => [el.text ?? '', ...(el.tableData ?? []).flat()]);
  return Array.from(new Set(texts.flatMap((text) => Array.from(text.matchAll(TAG), (match) => tagKey(match[1]))).filter(Boolean)));
}

function mergeElement(el: SlideElement, id: string, record: MergeRecord): SlideElement {
  const next: SlideElement = { ...el, id };
  if (el.text) {
    next.text = fillMergeTags(el.text, record);
    if (el.textLinks?.length && next.text !== el.text) next.textLinks = updateTextLinks(el.text, next.text, el.textLinks);
  }
  if (el.tableData) next.tableData = el.tableData.map((row) => row.map((cell) => fillMergeTags(cell, record)));
  return next;
}

export function buildMergedSlides(template: SlideData, table: MergeTable, stamp: string): SlideData[] {
  return table.records.map((record, index) => {
    const ids = new Map(template.elements.map((el) => [el.id, `merge_${stamp}_${index}_${el.id}`]));
    const groups = new Map<string, string>();
    for (const el of template.elements) if (el.groupId) groups.set(el.groupId, `merge_${stamp}_${index}_${el.groupId}`);
    const elements = template.elements.map((el) => {
      const merged = mergeElement(el, ids.get(el.id)!, record);
      return el.groupId ? { ...merged, groupId: groups.get(el.groupId) } : merged;
    });
    const label = record[table.headers[0]] || `Mục #${index + 1}`;
    return {
      ...template,
      id: `slide_merge_${stamp}_${index}`,
      elements: remapAnimationTriggers(elements, ids),
      ...(template.comments ? { comments: duplicateComments(template.comments, ids) } : {}),
      notes: template.notes?.trim() ? fillMergeTags(template.notes, record) : `Tạo tự động từ Trộn Thư (Mail Merge) cho: ${label}`,
    };
  });
}
