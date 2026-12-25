import { parseDelimited } from '../../lib/delimitedTable';
import { escapeHtml } from '../../lib/slideChartSvg';
import type { SlideElement } from '../../lib/slideTypes';

const MARKER_TYPE = 'application/x-minh-slide-objects';
const STORED_KEY = 'copied';
type StoredCopy = { id: string; elements: SlideElement[] };

let latest: StoredCopy | null = null;

const objectStore = async () => {
  const { createStore, get, set } = await import('idb-keyval');
  const store = createStore('minh-office-slide-clipboard', 'objects');
  return { read: () => get<StoredCopy>(STORED_KEY, store), write: (copy: StoredCopy) => set(STORED_KEY, copy, store) };
};

export function putCopiedObjects(data: DataTransfer, elements: SlideElement[]) {
  const copy = { id: crypto.randomUUID(), elements: structuredClone(elements) };
  latest = copy;
  data.setData(MARKER_TYPE, copy.id);
  data.setData('text/plain', elements.flatMap((element) => (element.text ? [element.text] : [])).join('\n'));
  void objectStore().then((store) => store.write(copy)).catch(() => undefined);
}

const quotedCell = (text: string) => (/[\t\r\n"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

export function putCopiedCells(data: DataTransfer, texts: string[][]) {
  data.setData('text/plain', texts.map((line) => line.map(quotedCell).join('\t')).join('\n'));
  data.setData('text/html', `<table>${texts.map((line) => `<tr>${line.map((text) => `<td>${escapeHtml(text).replaceAll('\n', '<br>')}</td>`).join('')}</tr>`).join('')}</table>`);
}

export function pastedCells(data: DataTransfer | null): string[][] | null {
  const text = data?.getData('text/plain') ?? '';
  if (!text) return null;
  if (!text.includes('\t') && !/<table\b/i.test(data!.getData('text/html'))) return [[text]];
  return parseDelimited(text.replace(/\r?\n$/, ''), '\t');
}

export const copiedObjectsId = (data: DataTransfer | null) => data?.getData(MARKER_TYPE) || null;

export async function copiedObjects(id: string): Promise<SlideElement[] | null> {
  if (latest?.id === id) return latest.elements;
  const stored = await objectStore().then((store) => store.read()).catch(() => undefined);
  return stored?.id === id ? stored.elements : null;
}
