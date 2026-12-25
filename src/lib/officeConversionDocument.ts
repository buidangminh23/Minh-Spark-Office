import type { JSONContent } from '@tiptap/react';
import { cleanPdfText } from './conversionTypes';
import { safeCssColor } from './xlsxShared';
import { withListMarkers } from './listFrames';

const HTML_LIST_TYPES: Record<string, string> = { a: 'lower-alpha', A: 'upper-alpha', i: 'lower-roman', I: 'upper-roman' };
const BLOCK_TAGS = new Set(['div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'dl', 'dt', 'dd', 'figure', 'figcaption', 'center', 'address', 'fieldset', 'legend', 'form', 'details', 'summary', 'caption']);

export function escapeConversionHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

export function textConversionDocument(text: string): JSONContent {
  const content: JSONContent[] = [];
  const clean = text.split('\f').map((part) => cleanPdfText(part.replace(/\r\n?/g, '\n'))).join('\f');
  for (const line of clean.split('\n')) {
    if (!line) content.push({ type: 'paragraph', content: [] });
    for (const [index, part] of line.split('\f').entries()) {
      if (index) content.push({ type: 'pageBreak' });
      if (part) content.push({ type: 'paragraph', content: [{ type: 'text', text: part }] });
    }
  }
  return { type: 'doc', content };
}

export function conversionNodeText(node: JSONContent): string {
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'equation') return String(node.attrs?.latex ?? '');
  if (node.type === 'mergeField') return `«${String(node.attrs?.name ?? '')}»`;
  const separator = node.type === 'tableRow' ? '\t' : ['doc', 'table', 'tableCell', 'tableHeader', 'listItem', 'blockquote'].includes(node.type ?? '') ? '\n' : '';
  return node.text ?? (node.content ?? []).filter(child => child.type !== 'image').map(conversionNodeText).join(separator);
}

function inlineStyle(element: HTMLElement, property: string): string | undefined {
  return new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'i').exec(element.getAttribute('style') ?? '')?.[1].replace(/\s*!important\s*$/i, '').trim();
}

function styledMarks(element: HTMLElement, tag: string, marks: NonNullable<JSONContent['marks']>): NonNullable<JSONContent['marks']> {
  const color = safeCssColor(inlineStyle(element, 'color') ?? (tag === 'font' ? element.getAttribute('color') : undefined));
  const family = (inlineStyle(element, 'font-family') ?? (tag === 'font' ? element.getAttribute('face') : undefined))?.split(',')[0].replace(/["']/g, '').trim();
  const size = /^\d+(?:\.\d+)?(?:pt|px)$/i.exec(inlineStyle(element, 'font-size') ?? '')?.[0].toLowerCase();
  const attrs = { ...(color ? { color } : {}), ...(family && /^[\p{L}\d ._-]{1,100}$/u.test(family) ? { fontFamily: family } : {}), ...(size ? { fontSize: size } : {}) };
  let result = marks;
  const add = (type: string, markAttrs?: Record<string, unknown>) => { result = [...result.filter((mark) => mark.type !== type), { type, ...(markAttrs ? { attrs: markAttrs } : {}) }]; };
  if (Object.keys(attrs).length) add('textStyle', { ...marks.find((mark) => mark.type === 'textStyle')?.attrs, ...attrs });
  if (tag !== 'span' && tag !== 'font' && tag !== 'mark') return result;
  if (/^(?:bold|bolder|[6-9]00)$/i.test(inlineStyle(element, 'font-weight') ?? '')) add('bold');
  if (/^(?:italic|oblique)/i.test(inlineStyle(element, 'font-style') ?? '')) add('italic');
  const decoration = inlineStyle(element, 'text-decoration(?:-line)?') ?? '';
  if (/underline/i.test(decoration)) add('underline');
  if (/line-through/i.test(decoration)) add('strike');
  const background = safeCssColor(inlineStyle(element, 'background(?:-color)?'));
  if (background || tag === 'mark') add('highlight', { color: background ?? '#fff3a3' });
  return result;
}

export function htmlConversionDocument(html: string): { json: JSONContent; warnings: string[] } {
  const template = document.createElement('template');
  template.innerHTML = html;
  return conversionHtmlFragment(template.content);
}

export function conversionHtmlFragment(parsed: DocumentFragment): { json: JSONContent; warnings: string[] } {
  parsed.querySelectorAll('title,script,style,noscript,template,iframe,object,embed,link,meta,button,svg,math').forEach((element) => element.remove());
  const warnings = new Set<string>();
  let visited = 0;
  const parse = (node: Node, marks: NonNullable<JSONContent['marks']> = [], depth = 0): JSONContent[] => {
    visited += 1;
    if (visited > 100_000 || depth > 100) throw new Error('Tài liệu quá phức tạp để chuyển đổi trong trình duyệt.');
    if (node.nodeType === 3) {
      const collapsed = (node.textContent ?? '').replace(/[ \t\r\n\f]+/g, (space) => /[\r\n\f]/.test(space) ? ' ' : space.replace(/ *\t */g, '\t').replace(/ +/g, ' '));
      return collapsed ? [{ type: 'text', text: collapsed, ...(marks.length ? { marks } : {}) }] : [];
    }
    if (node.nodeType !== 1) return [];
    const element = node as HTMLElement;
    const tag = element.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      const type = (element.getAttribute('type') || 'text').toLowerCase();
      if (tag === 'input' && ['hidden', 'password', 'file', 'button', 'reset', 'submit', 'image'].includes(type)) return [];
      let value: string;
      if (tag === 'select') {
        const options = [...element.querySelectorAll('option')];
        const selected = options.filter((option) => option.hasAttribute('selected'));
        const displayed = selected.length || element.hasAttribute('multiple') ? selected : options.slice(0, 1);
        value = displayed.map((option) => option.textContent?.trim() || option.getAttribute('value') || '').join(', ');
      } else if (tag === 'textarea') value = element.textContent ?? '';
      else if (type === 'checkbox' || type === 'radio') value = element.hasAttribute('checked') ? '☑' : '☐';
      else value = element.getAttribute('value') ?? '';
      warnings.add('Các trường biểu mẫu được chuyển thành chữ với giá trị và trạng thái đang hiển thị.');
      return [{ type: 'text', text: value || element.getAttribute('placeholder') || '________', ...(marks.length ? { marks } : {}) }];
    }
    const markTypes: Record<string, string> = { strong: 'bold', b: 'bold', em: 'italic', i: 'italic', u: 'underline', s: 'strike', del: 'strike', sub: 'subscript', sup: 'superscript', code: 'code' };
    const nextMarks = [...styledMarks(element, tag, marks)];
    if (markTypes[tag]) nextMarks.push({ type: markTypes[tag] });
    if (tag === 'a') {
      const href = element.getAttribute('href') ?? '';
      if (/^(https?:|mailto:|#)/i.test(href)) nextMarks.push({ type: 'link', attrs: { href } });
    }
    if (/^none$/i.test(inlineStyle(element, 'display') ?? '')) return [];
    if (tag === 'img') {
      const src = element.getAttribute('src') ?? '';
      if (!/^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(src)) {
        warnings.add('Ảnh ngoài tệp hoặc định dạng ảnh chưa hỗ trợ được thay bằng mô tả; không tải tài nguyên từ liên kết ngoài.');
        const alt = element.getAttribute('alt');
        return [{ type: 'text', text: alt ? `[Ảnh: ${alt}]` : '[Ảnh chưa được chuyển đổi]' }];
      }
      const width = parseFloat(element.getAttribute('width') ?? '');
      const height = parseFloat(element.getAttribute('height') ?? '');
      return [{ type: 'image', attrs: { src, alt: element.getAttribute('alt') ?? '', ...(width > 0 && width <= 16384 ? { width } : {}), ...(height > 0 && height <= 16384 ? { height } : {}) } }];
    }
    if (tag === 'br') return [{ type: 'hardBreak' }];
    if ((tag === 'div' || tag === 'hr') && element.hasAttribute('data-page-break')) return [{ type: 'pageBreak' }];
    if (tag === 'hr') return [{ type: 'horizontalRule' }];
    if (tag === 'span' && element.getAttribute('data-latex')) return [{ type: 'equation', attrs: { latex: element.getAttribute('data-latex')!, display: element.getAttribute('data-display') === 'true' } }];
    if (tag === 'sup' && element.hasAttribute('data-footnote')) return [{ type: 'footnote', attrs: { text: element.getAttribute('data-footnote') ?? '', kind: element.getAttribute('data-kind') === 'end' ? 'end' : 'foot' } }];
    const content = Array.from(element.childNodes).flatMap((child) => parse(child, nextMarks, depth + 1));
    const alignment = /(?:^|;)\s*text-align\s*:\s*(left|center|right|justify)\b/i.exec(element.getAttribute('style') ?? '')?.[1] ?? /^(?:left|center|right|justify)$/i.exec(element.getAttribute('align') ?? '')?.[0];
    const align = alignment ? { textAlign: alignment.toLowerCase() } : {};
    if (/^h[1-6]$/.test(tag)) return [{ type: 'heading', attrs: { level: Number(tag[1]), ...align }, content: trimInline(content) }];
    if (tag === 'p') return [{ type: 'paragraph', ...(alignment ? { attrs: align } : {}), content: trimInline(content) }];
    if (tag === 'pre') return [{ type: 'codeBlock', content: [{ type: 'text', text: preformattedText(element) }] }];
    if (tag === 'blockquote') return [{ type: 'blockquote', content: blockify(content) }];
    if (tag === 'ul' || tag === 'ol') {
      const items = listItems(content);
      if (!items.length) return [];
      const start = parseInt(element.getAttribute('start') ?? '', 10);
      if (tag === 'ul' && items.every((item) => item.type === 'taskItem')) return [{ type: 'taskList', content: items }];
      const plain = items.map((item) => (item.type === 'taskItem' ? { type: 'listItem', content: item.content } : item));
      return tag === 'ul' ? [{ type: 'bulletList', content: plain }] : numberedLists(plain, start >= 0 ? start : 1, orderedListStyle(element));
    }
    if (tag === 'li') return [{ ...(element.getAttribute('data-type') === 'taskItem' ? { type: 'taskItem', attrs: { checked: element.getAttribute('data-checked') === 'true' } } : { type: 'listItem', ...listItemAttributes(element) }), content: blockify(content) }];
    if (tag === 'table') return [...blockify(content.filter((item) => item.type !== 'tableRow')), { type: 'table', content: content.filter((item) => item.type === 'tableRow') }];
    if (tag === 'tr') return [{ type: 'tableRow', content: content.filter((item) => item.type === 'tableCell' || item.type === 'tableHeader') }];
    if (tag === 'td' || tag === 'th') return [{ type: tag === 'td' ? 'tableCell' : 'tableHeader', attrs: { colspan: Math.min(100, Math.max(1, Number(element.getAttribute('colspan')) || 1)), rowspan: Math.min(1000, Math.max(1, Number(element.getAttribute('rowspan')) || 1)), ...cellLook(element) }, content: blockify(content) }];
    if (BLOCK_TAGS.has(tag)) return blockify(content);
    return content;
  };
  return { json: { type: 'doc', content: blockify(Array.from(parsed.childNodes).flatMap((node) => parse(node))) }, warnings: [...warnings] };
}

function cellLook(element: HTMLElement) {
  const backgroundColor = safeCssColor(inlineStyle(element, 'background(?:-color)?') ?? element.getAttribute('bgcolor'));
  const vAlign = /^(?:middle|bottom)$/i.exec(inlineStyle(element, 'vertical-align') ?? element.getAttribute('valign') ?? '')?.[0].toLowerCase();
  return { ...(backgroundColor ? { backgroundColor } : {}), ...(vAlign ? { vAlign } : {}) };
}

function preformattedText(node: Node): string {
  if (node.nodeType === 1 && (node as Element).tagName.toLowerCase() === 'br') return '\n';
  return node.nodeType === 3 ? node.textContent ?? '' : Array.from(node.childNodes).map(preformattedText).join('');
}

function orderedListStyle(element: HTMLElement): string | null {
  const type = element.getAttribute('type') ?? '';
  const declared = /(?:^|\s)(decimal-leading-zero|(?:lower|upper)-(?:alpha|latin|roman))(?:\s|$)/i.exec(inlineStyle(element, 'list-style(?:-type)?') ?? '')?.[1].toLowerCase().replace('latin', 'alpha');
  return element.getAttribute('data-list-style') ?? declared ?? HTML_LIST_TYPES[type] ?? null;
}

function listItemAttributes(element: HTMLElement): Pick<JSONContent, 'attrs'> {
  const marker = element.getAttribute('data-marker');
  const value = /^\s*\d+/.exec(element.getAttribute('value') ?? '');
  return marker === null && !value ? {} : { attrs: { ...(marker === null ? {} : { marker }), ...(value ? { value: Number(value[0]) } : {}) } };
}

function numberedLists(items: JSONContent[], first: number, listStyle: string | null): JSONContent[] {
  const lists: JSONContent[] = [];
  let next = first;
  for (const { attrs, ...item } of items) {
    const { value = next, ...kept } = attrs ?? {};
    if (!lists.length || value !== next) {
      const own = { ...(value === 1 ? {} : { start: value }), ...(listStyle ? { listStyle } : {}) };
      lists.push({ type: 'orderedList', ...(Object.keys(own).length ? { attrs: own } : {}), content: [] });
    }
    lists[lists.length - 1].content!.push({ ...item, ...(Object.keys(kept).length ? { attrs: kept } : {}) });
    next = value + 1;
  }
  return lists;
}

function listItems(content: JSONContent[]): JSONContent[] {
  const items: JSONContent[] = [];
  for (const node of blockify(content)) {
    if (node.type === 'listItem' || node.type === 'taskItem') items.push(node);
    else if (items.length) items[items.length - 1] = { ...items[items.length - 1], content: [...(items[items.length - 1].content ?? []), node] };
    else items.push({ type: 'listItem', content: [node] });
  }
  return items;
}

function trimInline(nodes: JSONContent[]): JSONContent[] {
  const result = nodes.map((node) => ({ ...node }));
  const first = result[0];
  if (first?.type === 'text') first.text = (first.text ?? '').replace(/^ +/, '');
  const last = result[result.length - 1];
  if (last?.type === 'text') last.text = (last.text ?? '').replace(/ +$/, '');
  return result.filter((node) => node.type !== 'text' || node.text);
}

function blockify(content: JSONContent[]): JSONContent[] {
  const result: JSONContent[] = [];
  let inline: JSONContent[] = [];
  const flush = () => {
    if (inline.some((node) => node.type !== 'text' || node.text?.trim())) result.push({ type: 'paragraph', content: trimInline(inline) });
    inline = [];
  };
  for (const node of content) {
    if (['text', 'hardBreak', 'equation', 'footnote', 'mergeField'].includes(node.type ?? '')) inline.push(node);
    else { flush(); result.push(node); }
  }
  flush();
  return result;
}

export const listMarker = (list: JSONContent, index: number): string => {
  const start = Math.floor(Number(list.attrs?.start ?? 1));
  return String(list.content?.[index]?.attrs?.marker ?? `${(Number.isFinite(start) ? start : 1) + index}.`);
};

const markerStyle = (marker: string) => `list-style-type:${marker ? `'${`${marker} `.replace(/['\\;:\r\n]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `)}'` : 'none'}`;

export const listMarkerAttributes = (item: JSONContent): string => {
  if (item.attrs?.marker === undefined) return '';
  const marker = String(item.attrs.marker);
  return ` data-marker="${escapeConversionHtml(marker)}" style="${escapeConversionHtml(markerStyle(marker))}"`;
};

export function conversionDocumentHtml(json: JSONContent, title: string): string {
  const notes: string[] = [];
  const render = (node: JSONContent): string => {
    const content = () => (node.content ?? []).map(render).join('');
    if (node.type === 'text') {
      let text = escapeConversionHtml(node.text ?? '').replace(/\t+/g, (tabs) => `<span style="white-space:pre">${tabs}</span>`);
      const tags: Record<string, string> = { bold: 'strong', italic: 'em', underline: 'u', strike: 's', subscript: 'sub', superscript: 'sup', code: 'code' };
      for (const mark of node.marks ?? []) {
        const tag = tags[mark.type];
        if (tag) text = `<${tag}>${text}</${tag}>`;
        else if (mark.type === 'highlight') text = `<mark style="background-color:${safeCssColor(mark.attrs?.color) ?? '#fff3a3'}">${text}</mark>`;
        else if (mark.type === 'link' && /^(https?:|mailto:|#)/i.test(String(mark.attrs?.href ?? ''))) text = `<a href="${escapeConversionHtml(String(mark.attrs!.href))}">${text}</a>`;
        else if (mark.type === 'textStyle') {
          const color = safeCssColor(mark.attrs?.color);
          const font = String(mark.attrs?.fontFamily ?? '');
          const size = String(mark.attrs?.fontSize ?? '');
          const style = [color && `color:${color}`, /^[\p{L}\d ._-]{1,100}$/u.test(font) && `font-family:${font}`, /^\d+(?:\.\d+)?(?:pt|px)$/.test(size) && `font-size:${size}`].filter(Boolean).join(';');
          if (style) text = `<span style="${escapeConversionHtml(style)}">${text}</span>`;
        }
      }
      return text;
    }
    if (node.type === 'image') {
      const width = Number(node.attrs?.width);
      const height = Number(node.attrs?.height);
      const href = String(node.marks?.find((mark) => mark.type === 'link')?.attrs?.href ?? '');
      const image = `<img src="${escapeConversionHtml(String(node.attrs?.src ?? ''))}" alt="${escapeConversionHtml(String(node.attrs?.alt ?? ''))}"${width > 0 && Number.isFinite(width) ? ` width="${Math.round(width)}"` : ''}${height > 0 && Number.isFinite(height) ? ` height="${Math.round(height)}"` : ''}>`;
      return /^(https?:|mailto:|#)/i.test(href) ? `<a href="${escapeConversionHtml(href)}">${image}</a>` : image;
    }
    if (node.type === 'hardBreak') return '<br>';
    if (node.type === 'bookmark') return node.attrs?.name ? `<a id="bm-${escapeConversionHtml(String(node.attrs.name))}"></a>` : '';
    if (node.type === 'equation' || node.type === 'mergeField') return escapeConversionHtml(conversionNodeText(node));
    if (node.type === 'footnote') {
      notes.push(String(node.attrs?.text ?? ''));
      return `<sup id="ref-${notes.length}"><a href="#note-${notes.length}">${notes.length}</a></sup>`;
    }
    const alignment = ['left', 'center', 'right', 'justify'].includes(String(node.attrs?.textAlign)) ? ` style="text-align:${node.attrs!.textAlign}"` : '';
    if (node.type === 'horizontalRule' || node.type === 'pageBreak') return '<hr>';
    if (node.type === 'heading') { const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1)); return `<h${level}${alignment}>${content()}</h${level}>`; }
    if (node.type === 'tableCell' || node.type === 'tableHeader') {
      const tag = node.type === 'tableCell' ? 'td' : 'th';
      const widths = node.attrs?.colwidth as number[] | undefined;
      const width = widths?.reduce((sum, value) => sum + value, 0);
      const color = safeCssColor(node.attrs?.backgroundColor);
      const style = [width && Number.isFinite(width) && `width:${Math.round(width)}px`, color && `background-color:${color}`].filter(Boolean).join(';');
      return `<${tag} colspan="${Number(node.attrs?.colspan) || 1}" rowspan="${Number(node.attrs?.rowspan) || 1}"${style ? ` style="${style}"` : ''}>${content()}</${tag}>`;
    }
    if (node.type === 'paragraph') return `<p${alignment}>${content()}</p>`;
    if (node.type === 'orderedList') {
      const start = Math.floor(Number(node.attrs?.start ?? 1));
      return `<ol${Number.isFinite(start) && start !== 1 ? ` start="${start}"` : ''}${node.attrs?.listStyle ? ` data-list-style="${escapeConversionHtml(String(node.attrs.listStyle))}"` : ''}>${content()}</ol>`;
    }
    if (node.type === 'listItem') return `<li${listMarkerAttributes(node)}>${content()}</li>`;
    if (node.type === 'taskList') return `<ul style="list-style:none;padding-left:0">${content()}</ul>`;
    if (node.type === 'taskItem') return `<li><input type="checkbox" disabled${node.attrs?.checked ? ' checked' : ''}> ${content()}</li>`;
    const tags: Record<string, string> = { bulletList: 'ul', table: 'table', tableRow: 'tr', codeBlock: 'pre', blockquote: 'blockquote' };
    const tag = tags[node.type ?? ''];
    return tag ? `<${tag}>${content()}</${tag}>` : content();
  };
  const body = render(withListMarkers(json));
  const noteList = notes.length ? `<hr><ol>${notes.map((text, index) => `<li id="note-${index + 1}">${escapeConversionHtml(text)} <a href="#ref-${index + 1}">↩</a></li>`).join('')}</ol>` : '';
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeConversionHtml(title)}</title><style>body{font:16px/1.6 Arial,sans-serif;max-width:1000px;margin:40px auto;padding:0 24px;color:#172033}img{max-width:100%;height:auto}table{border-collapse:collapse;max-width:100%}td,th{border:1px solid #ccd2dc;padding:6px;vertical-align:top}pre{white-space:pre-wrap;overflow-wrap:anywhere}@media print{body{margin:0}}</style></head><body>${body}${noteList}</body></html>`;
}
