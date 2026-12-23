import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { jsonToMarkdown } from '../src/lib/docxConvert.ts';
import { markdownToHtml } from '../src/lib/docxImport.ts';

type Json = { type: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: Json[] };
const t = (text: string, ...marks: (string | { type: string; attrs?: Record<string, unknown> })[]): Json => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((mark) => (typeof mark === 'string' ? { type: mark } : mark)) } : {}) });
const p = (...content: (Json | string)[]): Json => ({ type: 'paragraph', content: content.map((item) => (typeof item === 'string' ? t(item) : item)) });
const li = (...content: Json[]): Json => ({ type: 'listItem', content });
const doc = (...content: Json[]) => ({ type: 'doc', content }) as never;

const TAGS: Record<string, string> = { STRONG: 'bold', B: 'bold', EM: 'italic', I: 'italic', S: 'strike', DEL: 'strike', U: 'underline', SUP: 'superscript', SUB: 'subscript', CODE: 'code' };
const BLOCKS: Record<string, string> = { P: 'paragraph', UL: 'bulletList', OL: 'orderedList', LI: 'listItem', BLOCKQUOTE: 'blockquote', TABLE: 'table', TR: 'tableRow', TH: 'tableHeader', TD: 'tableCell' };

function parse(html: string): Json[] {
  const root = new DOMParser().parseFromString(`<root>${html.replace(/<(br|hr)>/g, '<$1/>').replace(/<img([^>]*)>/g, '<img$1/>')}</root>`, 'text/xml').documentElement!;
  const walk = (node: Node, marks: Json['marks'] = []): Json[] => Array.from(node.childNodes).flatMap((child): Json[] => {
    if (child.nodeType === 3) return child.nodeValue ? [{ type: 'text', text: child.nodeValue, ...(marks.length ? { marks: [...marks].sort((a, b) => a.type.localeCompare(b.type)) } : {}) }] : [];
    const element = child as Element;
    const tag = element.nodeName.toUpperCase();
    if (tag === 'PRE') return [{ type: 'codeBlock', content: [t(element.textContent ?? '')] }];
    if (tag === 'BR') return [{ type: 'hardBreak' }];
    if (tag === 'HR') return [{ type: 'horizontalRule' }];
    if (tag === 'TBODY') return walk(element);
    if (tag === 'IMG') return [{ type: 'image', attrs: { src: element.getAttribute('src'), alt: element.getAttribute('alt') } }];
    if (element.getAttribute('data-footnote') !== null && element.hasAttribute('data-footnote')) return [{ type: 'footnote', attrs: { text: element.getAttribute('data-footnote') } }];
    if (element.hasAttribute('data-latex')) return [{ type: 'equation', attrs: { latex: element.getAttribute('data-latex') } }];
    if (tag === 'A') return walk(element, [...marks, { type: 'link', attrs: { href: element.getAttribute('href') } }]);
    if (TAGS[tag]) return walk(element, [...marks, { type: TAGS[tag] }]);
    const kind = element.getAttribute('data-type') || BLOCKS[tag] || (/^H\d$/.test(tag) ? 'heading' : 'unknown');
    const attrs = kind === 'heading' ? { level: Number(tag[1]) } : element.hasAttribute('start') ? { start: Number(element.getAttribute('start')) } : kind === 'taskItem' ? { checked: element.getAttribute('data-checked') === 'true' } : null;
    return [{ type: kind, ...(attrs ? { attrs } : {}), content: walk(element) }];
  });
  return walk(root as unknown as Node);
}

const merge = (nodes: Json[]): Json[] => nodes.reduce<Json[]>((list, node) => {
  const last = list.at(-1);
  if (node.type === 'text' && last?.type === 'text' && JSON.stringify(last.marks ?? []) === JSON.stringify(node.marks ?? [])) last.text += node.text ?? '';
  else list.push({ ...node, ...(node.content ? { content: merge(node.content) } : {}) });
  return list;
}, []);

const roundTrip = (...content: Json[]) => {
  const md = jsonToMarkdown(doc(...content));
  assert.deepEqual(merge(parse(markdownToHtml(md))), JSON.parse(JSON.stringify(merge(content))), md);
  return md;
};

test('special characters in text keep their literal meaning', () => {
  for (const text of ['a * b * c', '*không nghiêng*', '__init__', 'ma_vat_tu', '[x](y)', '`code`', '# không phải tiêu đề', '1. không phải danh sách', '12) không', '- không', '+ không', '> không', '---', '===', '~~~', '~~a~~', '| a | b |', 'C:\\Users\\*', '<b>đậm</b>', '&lt; &amp;', 'a < b && c > d', '![a](b)', '[ ] việc', '$a_1$ và $b_2$', '100$ hoặc 200$', '[^1]', '#hashtag', '2*3*4', 'x\\', '😀 _a_']) roundTrip(p(text));
});

test('adjacent and nested marks survive', () => {
  const bold = 'bold';
  const italic = 'italic';
  roundTrip(p(t('đậm ', bold), t('vừa', bold, italic), ' ', t('nghiêng', italic)));
  roundTrip(p('từ', t('giữa', bold), 'chữ'));
  roundTrip(p('từ', t('(ngoặc)', bold), 'chữ'));
  roundTrip(p(t('a', bold), t('b', italic), t('c', 'strike'), t('d', 'underline'), 'H', t('2', 'subscript'), 'O', t('2', 'superscript')));
  roundTrip(p(t('cả hai', bold, italic)));
  roundTrip(p(t('a*b', bold), ' ', t('c`d', 'code'), ' ', t('e_f', italic)));
  roundTrip(p('xem ', t('liên [kết]', bold, { type: 'link', attrs: { href: 'https://e.com/a_(b)?x=1&y=2'.replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29')) } }), ' này'));
});

test('spaces inside marks move outside instead of breaking the syntax', () => {
  const md = jsonToMarkdown(doc(p('a', t(' đậm ', 'bold'), 'b')));
  assert.equal(md, 'a **đậm** b');
  assert.equal(markdownToHtml(md), '<p>a <strong>đậm</strong> b</p>');
});

test('ordered lists keep start, nesting and following paragraphs', () => {
  const md = roundTrip({ type: 'orderedList', attrs: { start: 9 }, content: [
    li(p('chín'), { type: 'bulletList', content: [li(p('con')), li(p('con 2'), { type: 'orderedList', attrs: { start: 3 }, content: [li(p('ba'))] })] }),
    li(p('mười'), p('đoạn hai'), { type: 'codeBlock', content: [t('x = 1\n\n  y')] }),
    li(p('mười một')),
  ] });
  assert.match(md, /^9\. chín\n {3}- con/);
  assert.match(md, /- con 2\n\n {5}3\. ba/);
  assert.match(md, /\n10\. mười\n\n {4}đoạn hai/);
});

test('neighbouring lists stay separate and task lists nest', () => {
  roundTrip({ type: 'bulletList', content: [li(p('a'))] }, { type: 'bulletList', content: [li(p('b'))] }, { type: 'orderedList', content: [li(p('c'))] }, { type: 'orderedList', content: [li(p('d'))] });
  roundTrip({ type: 'taskList', content: [
    { type: 'taskItem', attrs: { checked: true }, content: [p('xong'), { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [p('con')] }] }] },
    { type: 'taskItem', attrs: { checked: false }, content: [p('chưa')] },
  ] });
});

test('quotes, code fences, breaks, rules and headings survive', () => {
  roundTrip({ type: 'heading', attrs: { level: 3 }, content: [t('C# và #')] }, { type: 'blockquote', content: [p('một'), p('hai'), { type: 'bulletList', content: [li(p('ba'))] }] }, { type: 'codeBlock', content: [t('```\n*a*\n```')] }, p('dòng 1', { type: 'hardBreak' }, '- dòng 2'), { type: 'horizontalRule' }, p('hết'));
});

test('tables keep pipes, backslashes and line breaks', () => {
  const cell = (type: string, ...content: (Json | string)[]): Json => ({ type, content: [p(...content)] });
  roundTrip({ type: 'table', content: [
    { type: 'tableRow', content: [cell('tableHeader', 'Tên'), cell('tableHeader', 'a|b')] },
    { type: 'tableRow', content: [cell('tableCell', 'c\\|d'), cell('tableCell', 'x', { type: 'hardBreak' }, t('y', 'bold'))] },
    { type: 'tableRow', content: [cell('tableCell'), cell('tableCell', '- 5')] },
  ] });
});

test('footnotes, equations and images are written', () => {
  const md = roundTrip(p('chú', { type: 'footnote', attrs: { text: 'nội *dung*' } }, ' ', { type: 'equation', attrs: { latex: '\\frac{a}{b}' } }), p({ type: 'image', attrs: { src: 'data:image/png;base64,aGk=', alt: 'Ảnh [1]' } }));
  assert.match(md, /\[\^1\]: nội \\\*dung\\\*/);
});

test('markdown written elsewhere is read with its structure', () => {
  assert.equal(markdownToHtml('Tiêu đề\n===\n\n* a\n  * b\n\n* c'), '<h1>Tiêu đề</h1><ul><li><p>a</p><ul><li><p>b</p></li></ul></li><li><p>c</p></li></ul>');
  assert.equal(markdownToHtml('***x*** và ___y___'), '<p><em><strong>x</strong></em> và <em><strong>y</strong></em></p>');
  assert.equal(markdownToHtml('a\\\nb<br>c'), '<p>a<br>b<br>c</p>');
  assert.equal(markdownToHtml('[x](javascript:alert(1)) <img src=x onerror=alert(1)> <script>'), '<p>x &lt;img src=x onerror=alert(1)&gt; &lt;script&gt;</p>');
  assert.equal(markdownToHtml('| a | b |\n|:-:|--:|\n| 1 |'), '<table><tbody><tr><th><p style="text-align: center">a</p></th><th><p style="text-align: right">b</p></th></tr><tr><td><p style="text-align: center">1</p></td><td><p style="text-align: right"></p></td></tr></tbody></table>');
  assert.equal(markdownToHtml('[a](u "tựa") ![i](<v w>)'), '<p><a href="u">a</a> <img src="v w" alt="i"></p>');
  assert.equal(markdownToHtml(''), '<p></p>');
});

test('hostile markdown is read in bounded time', () => {
  const started = Date.now();
  for (const text of ['['.repeat(20_000), '*a '.repeat(10_000), '> '.repeat(5_000), '`'.repeat(9_999) + 'x', '<!--'.repeat(5_000), '- '.repeat(2_000), '$a'.repeat(10_000), '\n'.repeat(20_000) + '- a\n'.repeat(5_000)]) markdownToHtml(text);
  assert.ok(Date.now() - started < 20_000);
});
