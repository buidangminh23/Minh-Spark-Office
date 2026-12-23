import type { PageSettings } from '../../lib/storage';
import { regionZones } from './pageFormat';
import { pageNumberParity } from './pagination';
import { formatNote } from './extensionsExtra';

export type ColumnPaper = { paper: HTMLElement; pages: number; dispose: () => void };
type Size = { width: number; height: number };

const PAGE_KINDS = new Set(['', 'page', 'next', 'even', 'odd']);
const DEFAULT_GAP = 32;

export const columnPageCount = (scrollWidth: number, contentWidth: number, gap: number) => Math.max(1, Math.round((scrollWidth + gap) / (contentWidth + gap)));

export function fillerColumns(column: number, columns: number, start: number | undefined, kind: string): number {
  const rest = columns - 1 - (column % columns);
  const next = Math.floor(column / columns) + 1;
  const parity = kind === 'even' ? 0 : kind === 'odd' ? 1 : null;
  return rest + (parity !== null && pageNumberParity(start, next) !== parity ? columns : 0);
}

export const noteLabel = (page: PageSettings, number: number, indexOnPage: number) => formatNote(page.footnoteRestart === 'page' ? indexOnPage + 1 : number + (page.footnoteStart ?? 1) - 1, page.footnoteFormat ?? 'decimal');

const box = (className: string, css: string) => {
  const element = document.createElement('div');
  element.className = className;
  element.style.cssText = css;
  return element;
};

const cleanFlow = (source: HTMLElement) => {
  const flow = source.cloneNode(true) as HTMLElement;
  flow.classList.remove('ProseMirror-focused');
  flow.removeAttribute('contenteditable');
  flow.querySelectorAll('.ProseMirror-gapcursor, .column-resize-handle, [data-resize-handle], .fm-break').forEach((node) => node.remove());
  return flow;
};

function placeBreaks(flow: HTMLElement, page: PageSettings, columns: number, step: number) {
  for (const node of Array.from(flow.querySelectorAll<HTMLElement>('.page-break'))) {
    const kind = node.dataset.breakKind ?? '';
    if (kind === 'column') node.style.breakAfter = 'column';
    if (!PAGE_KINDS.has(kind)) continue;
    const column = Math.max(0, Math.floor((node.getBoundingClientRect().left - flow.getBoundingClientRect().left + 1) / step));
    node.style.breakAfter = 'column';
    let anchor: Element = node;
    for (let count = fillerColumns(column, columns, page.pageNumberStart, kind); count > 0; count -= 1) {
      const filler = box('column-filler', 'height:1px;margin:0;break-after:column');
      anchor.after(filler);
      anchor = filler;
    }
  }
}

function appendNotes(flow: HTMLElement, page: PageSettings) {
  const notes = Array.from(flow.querySelectorAll<HTMLElement>('[data-footnote]')).filter((node) => node.dataset.kind !== 'end');
  if (!notes.length) return;
  const list = box('footnote-list', 'position:static;margin-top:16px');
  notes.forEach((note, index) => {
    const item = box('footnote-item', '');
    const mark = document.createElement('sup');
    mark.textContent = noteLabel(page, index + 1, index);
    item.append(mark, ` ${note.dataset.footnote ?? ''}`);
    list.append(item);
  });
  flow.append(list);
}

function region(page: PageSettings, kind: 'header' | 'footer', index: number, pages: number, title: string, css: string) {
  const element = box(`${kind}-region`, css);
  for (const text of regionZones(page, kind, index, pages, title)) {
    const span = document.createElement('span');
    span.textContent = text;
    element.append(span);
  }
  return element;
}

export function buildColumnPaper(live: HTMLElement, page: PageSettings, title: string, size: Size): ColumnPaper {
  const columns = page.columns ?? 1;
  const gap = page.columnGap ?? DEFAULT_GAP;
  const { top, right, bottom, left } = page.margins;
  const width = Math.max(1, size.width - left - right);
  const height = Math.max(1, size.height - top - bottom);
  const span = width + gap;

  const host = box('doc-editor', `display:block;position:fixed;left:-100000px;top:0;width:${size.width}px;height:auto;min-height:0;overflow:visible;padding:0;margin:0;pointer-events:none`);
  host.setAttribute('aria-hidden', 'true');
  const paper = live.cloneNode(false) as HTMLElement;
  paper.classList.remove('flowing', 'show-marks', 'show-grid', 'inking');
  paper.classList.add('paged');
  Object.assign(paper.style, { width: `${size.width}px`, minHeight: '0', margin: '0', background: 'transparent' });
  paper.style.setProperty('--page-gap', '0px');
  host.append(paper);
  document.body.append(host);

  const source = live.querySelector<HTMLElement>('.paper-flow > * .tiptap, .paper-flow > .tiptap');
  const flow = source ? cleanFlow(source) : box('tiptap', '');
  Object.assign(flow.style, { width: `${width}px`, height: `${height}px`, minHeight: '0', columnFill: 'auto', overflow: 'visible', margin: '0' });
  const clip = (index: number) => {
    const inner = page.mirrorMargins && index % 2 === 1 ? right : left;
    const element = box('paper-flow', `position:absolute;box-sizing:border-box;top:${index * size.height + top}px;left:${inner}px;width:${width}px;height:${height}px;padding:0;overflow:hidden`);
    element.dataset.pageClip = String(index);
    return element;
  };
  const probe = clip(0);
  probe.append(flow);
  paper.append(probe);
  appendNotes(flow, page);
  placeBreaks(flow, page, columns, (width + gap) / columns);
  const pages = columnPageCount(flow.scrollWidth, width, gap);
  probe.remove();

  paper.style.height = `${pages * size.height}px`;
  const mark = live.querySelector<HTMLElement>(':scope > .doc-watermark');
  const headerTop = Math.max(12, top / 2 - 10);
  const footerBottom = Math.max(12, bottom / 2 - 10);
  for (let index = 0; index < pages; index += 1) {
    const place = `top:${index * size.height}px;height:${size.height}px`;
    const sides = page.mirrorMargins && index % 2 === 1 ? `left:${right}px;right:${left}px` : `left:${left}px;right:${right}px`;
    const sheet = box('page-sheet', place);
    if (mark) {
      const copy = mark.cloneNode(true) as HTMLElement;
      copy.classList.remove('flowing');
      sheet.append(copy);
    }
    const chrome = box('page-chrome', place);
    chrome.append(region(page, 'header', index, pages, title, `top:${headerTop}px;${sides}`), region(page, 'footer', index, pages, title, `bottom:${footerBottom}px;${sides}`));
    const holder = clip(index);
    const copy = flow.cloneNode(true) as HTMLElement;
    copy.style.marginLeft = `${-index * span}px`;
    holder.append(copy);
    paper.append(sheet, chrome, holder);
  }
  const ink = live.querySelector(':scope > .ink-layer');
  if (ink) paper.append(ink.cloneNode(true));
  return { paper, pages, dispose: () => host.remove() };
}

export function singleColumnPage(paper: HTMLElement, index: number): HTMLElement {
  const page = paper.cloneNode(false) as HTMLElement;
  for (const selector of ['.page-sheet', '.page-chrome', '.paper-flow']) {
    const part = paper.querySelectorAll(`:scope > ${selector}`)[index];
    if (part) page.append(part.cloneNode(true));
  }
  const ink = paper.querySelector(':scope > .ink-layer');
  if (ink) page.append(ink.cloneNode(true));
  return page;
}
