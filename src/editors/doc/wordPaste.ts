type WordItem = { level: number; ordered: boolean; marker: string; html: string };

const LIST_PARAGRAPH = /<p\b([^>]*mso-list\s*:[^>]*?\blevel(\d+)[^>]*)>([\s\S]*?)<\/p>/gi;
const SUPPORT_BLOCK = /<!(?:--)?\[if !supportLists\](?:--)?>([\s\S]*?)<!(?:--)?\[endif\](?:--)?>/i;
const IGNORED_SPAN = /<span\b[^>]*mso-list\s*:\s*Ignore[^>]*>/i;
const ORDERED_MARKER = /^\(?((?:\d+\.)*\d+|[a-z]{1,6})[.)]?$/i;

const textOf = (html: string) => html.replace(/<[^>]*>/g, '').replace(/&nbsp;|&#160;/gi, ' ').replace(/\s+/g, ' ').trim();

const ignoredSpan = (html: string): [number, number] | null => {
  const open = IGNORED_SPAN.exec(html);
  if (!open) return null;
  const tags = /<(\/?)span\b[^>]*>/gi;
  tags.lastIndex = open.index;
  let depth = 0;
  for (let tag = tags.exec(html); tag; tag = tags.exec(html)) {
    depth += tag[1] ? -1 : 1;
    if (depth === 0) return [open.index, tags.lastIndex];
  }
  return null;
};

const splitMarker = (html: string) => {
  const block = SUPPORT_BLOCK.exec(html);
  if (block) return { marker: textOf(block[1]), rest: html.slice(0, block.index) + html.slice(block.index + block[0].length) };
  const span = ignoredSpan(html);
  return span ? { marker: textOf(html.slice(...span)), rest: html.slice(0, span[0]) + html.slice(span[1]) } : { marker: '', rest: html };
};

const itemAttributes = (attributes: string) => attributes
  .replace(/(?:mso-[\w-]+|margin-left|text-indent|tab-stops)\s*:[^;"']*;?/gi, '')
  .replace(/\s*style=(["'])\s*\1/gi, '');

const listTag = (item: WordItem) => {
  if (!item.ordered) return '<ul>';
  const label = item.marker.replace(/[().]+$/, '').replace(/^\(/, '').split('.').pop() ?? '';
  if (/^\d+$/.test(label)) return Number(label) > 1 ? `<ol start="${Number(label)}">` : '<ol>';
  const roman = /^[ivxlcdm]+$/i.test(label) && (label.length > 1 || /^i$/i.test(label));
  const style = `${label === label.toUpperCase() ? 'upper' : 'lower'}-${roman ? 'roman' : 'alpha'}`;
  return `<ol data-list-style="${style}">`;
};

const renderList = (items: WordItem[]) => {
  let html = '';
  const open: { level: number; close: string }[] = [];
  for (const item of items) {
    while (open.length > 1 && open[open.length - 1].level > item.level) html += `</li>${open.pop()!.close}`;
    const current = open[open.length - 1];
    if (!current || current.level < item.level) {
      html += listTag(item);
      open.push({ level: item.level, close: item.ordered ? '</ol>' : '</ul>' });
    } else if (open.length === 1 && current.close !== (item.ordered ? '</ol>' : '</ul>')) {
      html += `</li>${open.pop()!.close}${listTag(item)}`;
      open.push({ level: item.level, close: item.ordered ? '</ol>' : '</ul>' });
    } else html += '</li>';
    html += `<li>${item.html}`;
  }
  while (open.length) html += `</li>${open.pop()!.close}`;
  return html;
};

export function convertWordLists(html: string): string {
  if (!/mso-list\s*:/i.test(html)) return html;
  let out = '';
  let last = 0;
  let items: WordItem[] = [];
  for (const match of html.matchAll(LIST_PARAGRAPH)) {
    const gap = html.slice(last, match.index);
    if (items.length && gap.replace(/<!--[\s\S]*?-->|<!\[[^>]*>/g, '').trim()) {
      out += renderList(items);
      items = [];
    }
    if (!items.length) out += gap;
    const { marker, rest } = splitMarker(match[3]);
    items.push({ level: Number(match[2]) || 1, ordered: ORDERED_MARKER.test(marker) && marker !== 'o', marker, html: `<p${itemAttributes(match[1])}>${rest}</p>` });
    last = match.index + match[0].length;
  }
  return out + (items.length ? renderList(items) : '') + html.slice(last);
}
