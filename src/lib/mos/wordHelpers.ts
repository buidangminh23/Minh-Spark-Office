import { equationText } from './equationText';
export { equationText } from './equationText';
import type { JSONContent } from '@tiptap/react';
import type { DocContent } from '../storage';

export function collectNodes(node: JSONContent | null | undefined, out: JSONContent[] = []): JSONContent[] {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  if (Array.isArray(node.content)) {
    for (const child of node.content) collectNodes(child, out);
  }
  return out;
}

export function nodeText(node: JSONContent | null | undefined): string {
  if (!node) return '';
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.content)) return '';
  return node.content.map(nodeText).join('');
}

export function fullDocText(content: DocContent): string {
  const raw: unknown = content.json;
  if (typeof raw === 'string') return raw.replace(/<[^>]+>/g, ' ');
  return collectNodes(content.json)
    .filter((item) => item.type === 'paragraph' || item.type === 'heading' || item.type === 'tableCell' || item.type === 'tableHeader')
    .map(nodeText)
    .join('\n');
}

export function foldText(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim();
}

export function para(text: string, attrs?: Record<string, unknown>, marks?: Array<{ type: string; attrs?: Record<string, unknown> }>): JSONContent {
  const content = text ? [{ type: 'text', text, ...(marks ? { marks } : {}) }] : [];
  return { type: 'paragraph', ...(attrs ? { attrs } : {}), ...(content.length ? { content } : {}) };
}

export function heading(level: 1 | 2 | 3, text: string, attrs?: Record<string, unknown>): JSONContent {
  return {
    type: 'heading',
    attrs: { level, ...(attrs ?? {}) },
    content: [{ type: 'text', text }],
  };
}

function plain(value: string): string {
  return foldText(value).replace(/^[\s.,;:!?"'“”()]+|[\s.,;:!?"'“”()]+$/g, '').replace(/\s+/g, ' ');
}

type MarkTest = (attrs: Record<string, unknown>) => boolean;

export function markedRuns(content: DocContent, markType: string, accepts: MarkTest = () => true): Array<{ text: string; before: string }> {
  const runs: Array<{ text: string; before: string }> = [];
  for (const block of collectNodes(content.json)) {
    const children = block.content ?? [];
    if (!children.some((child) => typeof child.text === 'string')) continue;
    let before = '';
    let run = '';
    const flush = () => {
      if (run) runs.push({ text: run, before });
      before += run;
      run = '';
    };
    for (const child of children) {
      const marked = child.marks?.some((mark) => mark.type === markType && accepts(mark.attrs ?? {}));
      if (marked) {
        run += child.text ?? '';
      } else {
        flush();
        before += nodeText(child);
      }
    }
    flush();
  }
  return runs;
}

export function hasMarkOnText(content: DocContent, markType: string, needle: string, accepts?: MarkTest): boolean {
  const target = plain(needle);
  return markedRuns(content, markType, accepts).some((run) => plain(run.text) === target);
}

export function isYellow(attrs: Record<string, unknown>): boolean {
  const color = String(attrs.color ?? '').trim().toLowerCase();
  if (!color || color === 'yellow') return true;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(color)?.[1];
  if (!hex) return false;
  const [r, g, b] = (hex.length === 3 ? [...hex].map((c) => c + c) : hex.match(/../g) ?? []).map((part) => Number.parseInt(part, 16));
  return r >= 200 && g >= 190 && b <= 205 && g - b >= 30;
}

export function sameUrl(actual: unknown, wanted: string): boolean {
  const key = (value: string) => {
    const raw = value.trim();
    try {
      const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`);
      return `${url.host}${url.pathname.replace(/\/+$/, '')}${url.search}${url.hash}`;
    } catch {
      return raw;
    }
  };
  return key(String(actual ?? '')) === key(wanted);
}

export function hasColumns(content: DocContent, count: number): boolean {
  return (content.page.columns ?? 1) === count
    || collectNodes(content.json).some((node) => node.type === 'columnSection' && Number(node.attrs?.count ?? node.attrs?.columns) === count);
}

function flatBlocks(content: DocContent): JSONContent[] {
  const wrappers = new Set(['doc', 'columnSection', 'section']);
  const out: JSONContent[] = [];
  const walk = (node: JSONContent) => {
    for (const child of node.content ?? []) {
      if (wrappers.has(child.type ?? '')) walk(child);
      else out.push(child);
    }
  };
  if (content.json && typeof content.json === 'object') walk(content.json);
  return out;
}

const isTextBlock = (node: JSONContent) => node.type === 'paragraph' || node.type === 'heading';

function headingIndex(blocks: JSONContent[], title: string): number {
  const wanted = foldText(title);
  const matches = (node: JSONContent) => foldText(nodeText(node)).includes(wanted);
  const styled = blocks.findIndex((node) => node.type === 'heading' && matches(node));
  return styled >= 0 ? styled : blocks.findIndex((node) => isTextBlock(node) && matches(node));
}

export function hasPageBreakBefore(content: DocContent, title: string): boolean {
  const blocks = flatBlocks(content);
  let index = headingIndex(blocks, title) - 1;
  while (index >= 0 && isTextBlock(blocks[index]) && !(blocks[index].content?.length)) index -= 1;
  return index >= 0 && blocks[index].type === 'pageBreak' && (blocks[index].attrs?.kind ?? 'page') === 'page';
}

export function appearsAfter(content: DocContent, title: string, matches: (node: JSONContent) => boolean): boolean {
  const blocks = flatBlocks(content);
  return blocks.slice(headingIndex(blocks, title) + 1).some((block) => collectNodes(block).some(matches));
}

export function appearsBefore(content: DocContent, title: string, matches: (node: JSONContent) => boolean): boolean {
  const blocks = flatBlocks(content);
  const index = headingIndex(blocks, title);
  return (index < 0 ? blocks : blocks.slice(0, index)).some((block) => collectNodes(block).some(matches));
}

export function blockWithText(content: DocContent, needle: string): JSONContent | undefined {
  const wanted = foldText(needle);
  return collectNodes(content.json).find((node) => isTextBlock(node) && foldText(nodeText(node)).includes(wanted));
}

export function hasBookmarkAt(content: DocContent, title: string): boolean {
  const blocks = flatBlocks(content);
  const start = headingIndex(blocks, title);
  if (start < 0) return false;
  const next = blocks.findIndex((node, index) => index > start && node.type === 'heading');
  return blocks.slice(start, next < 0 ? undefined : next).some((block) => collectNodes(block).some((node) => node.type === 'bookmark'));
}

export function wordTableSize(table: JSONContent): { rows: number; cols: number } {
  const rows = (table.content ?? []).filter((row) => row.type === 'tableRow');
  const width = (row: JSONContent) => (row.content ?? []).reduce((sum, cell) => sum + Math.max(1, Number(cell.attrs?.colspan ?? 1)), 0);
  return { rows: rows.length, cols: Math.max(0, ...rows.map(width)) };
}

export function hasEquation(content: DocContent, latex?: string): boolean {
  return collectNodes(content.json).some((node) => node.type === 'equation' && (latex ? equationText(node.attrs?.latex) === equationText(latex) : equationText(node.attrs?.latex).length > 0));
}

export function showsPageNumbers(content: DocContent): boolean {
  const { page } = content;
  return Boolean(page.pageNumbers) || [page.header, page.footer].some((value) => (value ?? '').includes('{page}'));
}

export const hiddenPageNumbers = {
  passed: false,
  detail: 'Cài đặt đã đúng nhưng số trang chưa hiện trong tài liệu. Hãy bật Số trang.',
  detailEn: 'The setting is correct, but page numbers are not shown in the document. Turn on Page Numbers.',
};

export const hasContinuousLineNumbers = ({ page }: DocContent) => Boolean(page.lineNumbers) && (page.lineNumberMode ?? 'continuous') === 'continuous';
