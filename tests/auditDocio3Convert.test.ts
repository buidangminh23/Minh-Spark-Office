import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { ceToLatex } from '../src/lib/chemLatex.ts';
import { exportLatex, jsonToText } from '../src/lib/docOtherFormats.ts';
import { docxToFlatOpc } from '../src/lib/docWordFormats.ts';
import { mergeDocument, stampDocBlocks } from '../src/lib/docxPreserve.ts';
import { conversionDocumentHtml, conversionHtmlFragment } from '../src/lib/officeConversionDocument.ts';
import { parseTextWatermark } from '../src/lib/watermarkDocx.ts';
import { splitWordFile } from '../src/lib/wordFileParts.ts';
import { convertXhtml } from '../src/lib/xhtmlConversion.ts';
import { exportDocx, jsonToMarkdown } from '../src/lib/docxConvert.ts';
import { exportEpub, exportOdt, exportRtf } from '../src/lib/docExports.ts';

const proto: any = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
proto.querySelectorAll = function (selector: string) { return Array.from(this.getElementsByTagName('*')).filter((node: any) => selector.split(',').includes(node.nodeName)); };
Object.defineProperty(Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml')), 'querySelectorAll', { value: proto.querySelectorAll, configurable: true });
Object.defineProperty(proto, 'children', { get() { return Array.from(this.childNodes).filter((n: any) => n.nodeType === 1); }, configurable: true });
proto.remove = function () { this.parentNode.removeChild(this); };
const originalAttr = proto.getAttribute;
proto.getAttribute = function (name: string) { return this.hasAttribute(name) ? originalAttr.call(this, name) : null; };
Object.assign(globalThis, { DOMParser, XMLSerializer });

const page: any = { size: 'A4', orientation: 'portrait', margins: { top: 96, right: 96, bottom: 96, left: 96 }, header: '', footer: '', pageNumbers: false };
const t = (text: string) => ({ type: 'text', text });
const p = (...content: any[]) => ({ type: 'paragraph', content: content.map((item) => (typeof item === 'string' ? t(item) : item)) });
const li = (...content: any[]) => ({ type: 'listItem', content });
const cell = (content: any[], attrs = {}) => ({ type: 'tableCell', attrs, content });
const table = (...rows: any[][]) => ({ type: 'table', content: rows.map((content) => ({ type: 'tableRow', content })) });
const doc = (...content: any[]): any => ({ type: 'doc', content });
const fragment = (markup: string) => new DOMParser().parseFromString(`<root>${markup}</root>`, 'application/xml').documentElement as unknown as DocumentFragment;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS5sAAAAASUVORK5CYII=';
const odtContent = async (json: any) => (await JSZip.loadAsync(await (await exportOdt(json, page, 'T')).arrayBuffer())).file('content.xml')!.async('string');

test('every ODT column has a width so Word accepts tables with merged cells', async () => {
  const xml = await odtContent(doc(table([cell([p('a')], { colspan: 2, colwidth: [100, 200] }), cell([p('b')], { colwidth: [150] })], [cell([p('c')]), cell([p('d')]), cell([p('e')])])));
  const styles = new Map([...xml.matchAll(/<style:style style:name="([^"]+)" style:family="table-column"[^>]*>\s*<style:table-column-properties[^>]*style:column-width="([\d.]+)(\w+)"/g)].map((match) => [match[1], Number(match[2])]));
  const columns = [...xml.matchAll(/<table:table-column\b([^>]*)\/>/g)].map((match) => ({ style: /table:style-name="([^"]+)"/.exec(match[1])?.[1] ?? '', repeat: Number(/number-columns-repeated="(\d+)"/.exec(match[1])?.[1] ?? 1) }));
  assert.equal(columns.reduce((sum, column) => sum + column.repeat, 0), 3);
  assert.ok(columns.every((column) => styles.get(column.style)! > 0), xml.slice(0, 1500));
  const widths = columns.flatMap((column) => Array(column.repeat).fill(styles.get(column.style)));
  assert.ok(widths[1] > widths[2] && widths[2] > widths[0]);
});

test('block pictures, task notes and list starts survive in ODT and RTF', async () => {
  const json = doc({ type: 'image', attrs: { src: PNG, alt: 'khối' } }, { type: 'orderedList', attrs: { start: 4 }, content: [li(p('bốn'))] }, { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [p('xong'), p('ghi chú')] }] });
  const xml = await odtContent(json);
  assert.match(xml, /<draw:image/);
  assert.match(xml, /text:start-value="4"/);
  assert.match(xml, /ghi chú/);
  const rtf = await exportRtf(json, page).text();
  assert.match(rtf, /\\pict/);
  assert.match(rtf, /4\./);
  assert.match(rtf, /ghi ch/);
});

test('RTF table cells keep every paragraph and list item', async () => {
  const rtf = await exportRtf(doc(table([cell([p('một'), { type: 'bulletList', content: [li(p('hai')), li(p('ba'))] }]), cell([p('bốn')])])), page).text();
  const first = rtf.slice(rtf.indexOf('\\intbl'), rtf.indexOf('\\cell}'));
  assert.equal(first.match(/\\par\b/g)?.length, 2);
  assert.match(first, /hai[\s\S]*ba/);
});

test('second paragraphs of DOCX list items line up with the first', async () => {
  const xml = await (await JSZip.loadAsync(await (await exportDocx(doc({ type: 'bulletList', content: [li(p('một'), p('tiếp'))] }), page, 'T')).arrayBuffer())).file('word/document.xml')!.async('string');
  const paragraph = xml.split('</w:p>').find((part) => part.includes('tiếp'))!;
  assert.ok(Number(/w:left="(\d+)"/.exec(paragraph)?.[1] ?? 0) >= 720, paragraph);
});

test('HTML lists read without phantom items and keep start, alignment, tasks, notes and equations', () => {
  const { json } = conversionHtmlFragment(fragment('<ol start="3">\n  <li>a</li>\n  <li>b</li>\n</ol><p style="text-align: center">c</p><ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>d</p></li></ul><p>e<sup data-footnote="ghi" data-kind="foot"></sup><span data-latex="x^2">x^2</span></p>'));
  assert.deepEqual(json.content, [
    { type: 'orderedList', attrs: { start: 3 }, content: [li(p('a')), li(p('b'))] },
    { type: 'paragraph', attrs: { textAlign: 'center' }, content: [t('c')] },
    { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [p('d')] }] },
    p('e', { type: 'footnote', attrs: { text: 'ghi', kind: 'foot' } }, { type: 'equation', attrs: { latex: 'x^2', display: false } }),
  ]);
  assert.match(jsonToMarkdown(json), /^3\. a\n4\. b\n/);
  const html = conversionDocumentHtml(json, 'T');
  assert.match(html, /<ol start="3"><li><p>a<\/p><\/li>/);
  assert.match(html, /type="checkbox" disabled checked/);
  assert.match(html, /x\^2/);
  assert.match(html, /<li id="note-1">ghi /);
});

test('plain text keeps block pictures, equations, merge fields and code inside lists', () => {
  const text = jsonToText(doc({ type: 'image', attrs: { src: PNG, alt: 'sơ đồ' } }, { type: 'equation', attrs: { latex: 'x^2' } }, p('Kính gửi ', { type: 'mergeField', attrs: { name: 'Tên' } }), { type: 'orderedList', attrs: { start: 2 }, content: [li({ type: 'codeBlock', content: [t('ab = 1')] })] }, table([cell([p('n', { type: 'footnote', attrs: { text: 'ghi' } })]), cell([p({ type: 'equation', attrs: { latex: 'y' } })])])));
  assert.equal(text, '[Ảnh: sơ đồ]\nx^2\nKính gửi «Tên»\n2. ab = 1\nn[1]\ty\n\n----------\n[1] ghi\n');
});

test('LaTeX keeps list numbers, block nodes and brackets and stays valid inside cells', async () => {
  const { blob } = await exportLatex(doc({ type: 'orderedList', attrs: { start: 3 }, content: [li(p('[x] ba'), { type: 'orderedList', attrs: { start: 2 }, content: [li(p('hai'))] })] }, { type: 'equation', attrs: { latex: 'x^2', display: true } }, p({ type: 'text', text: 'l', marks: [{ type: 'link', attrs: { href: 'https://e.com/~a?b=1&c=%20' } }] }), table([cell([p('a', { type: 'hardBreak' }, 'b'), { type: 'codeBlock', content: [t('x_1\ny')] }])])), page, 'T');
  const tex = await blob.text();
  assert.match(tex, /\\begin\{enumerate\}\n\\setcounter\{enumi\}\{2\}\n\\item \{\[\}x\{\]\} ba/);
  assert.match(tex, /\\setcounter\{enumii\}\{1\}/);
  assert.match(tex, /\\\[x\^2\\\]/);
  assert.match(tex, /\\href\{https:\/\/e\.com\/~a\?b=1\\&c=\\%20\}/);
  const body = /\\begin\{tabularx\}([\s\S]*)\\end\{tabularx\}/.exec(tex)![1];
  assert.match(body, /a\\newline\nb/);
  assert.match(body, /\\texttt\{x\\_1\}\\newline/);
  assert.doesNotMatch(body, /verbatim/);
});

test('chemistry arrows accept labels with spaces and missing spaces', () => {
  assert.equal(ceToLatex('A ->[t^o, xt] B'), '\\mathrm{A} \\overset{\\mathrm{t}^{\\mathrm{o}},\\ \\mathrm{xt}}{\\rightarrow} \\mathrm{B}');
  assert.equal(ceToLatex('2H2+O2->2H2O').includes('\\rightarrow'), true);
  assert.equal(ceToLatex('N2 + 3H2<=>2NH3'), '\\mathrm{N}_{2} + 3\\mathrm{H}_{2} \\rightleftharpoons 2\\mathrm{NH}_{3}');
});

test('watermark colours and opacity written by Word are understood', () => {
  const read = (fill: string, inner = '') => parseTextWatermark(`<v:shape id="PowerPlusWaterMarkObject1" style="height:48pt" fillcolor="${fill}">${inner}<v:textpath string="MẬT"/></v:shape>`)!.watermarkOptions;
  assert.equal(read('#d8d8d8 [2732]').color, '#d8d8d8');
  assert.equal(read('red').color, '#ff0000');
  assert.equal(read('#f00').color, '#ff0000');
  assert.equal(read('silver', '<v:fill opacity="19661f"/>').opacity!.toFixed(2), '0.30');
  assert.equal(read('silver', '<v:fill opacity=".5"/>').opacity, 0.5);
});

test('HTML in a legacy charset converts to XHTML', async () => {
  const bytes = new Uint8Array([...new TextEncoder().encode('<html xmlns="http://www.w3.org/1999/xhtml"><head><meta charset="windows-1252"/></head><body><p>'), 0xe9, ...new TextEncoder().encode('</p></body></html>')]);
  const result = await convertXhtml(new File([bytes], 'a.html'), 'xhtml');
  assert.match(await result.text(), /<p>é<\/p>/);
});

test('flat OPC escapes special characters in part names', async () => {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types/>');
  zip.file('word/media/a&b.png', 'x');
  const xml = await (await docxToFlatOpc(await zip.generateAsync({ type: 'blob' }))).text();
  assert.match(xml, /pkg:name="\/word\/media\/a&amp;b\.png"/);
});

test('splitting refuses to drop a link target whose bookmark sits between paragraphs', async () => {
  const zip = new JSZip();
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<w:document ${W}><w:body><w:p><w:hyperlink w:anchor="dich"><w:r><w:t>đi</w:t></w:r></w:hyperlink></w:p><w:bookmarkStart w:id="1" w:name="dich"/><w:p><w:bookmarkEnd w:id="1"/><w:r><w:t>đích</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`);
  const file = new File([await zip.generateAsync({ type: 'uint8array' }) as BlobPart], 'a.docx');
  await assert.rejects(splitWordFile(file, [[0]]), /dấu trang đích/);
  assert.equal((await splitWordFile(file, [[0, 1, 2]])).length, 1);
});

test('page titles stay out of the text and exported page breaks come back', () => {
  const { json } = conversionHtmlFragment(fragment('<title>Tên tệp</title><p>a</p><div data-page-break="true"/><p>b</p>'));
  assert.deepEqual(json.content, [p('a'), { type: 'pageBreak' }, p('b')]);
});

test('editing a paragraph with a footnote keeps the source document and its original note', async () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const build = async (body: string, notes: string) => {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
    zip.file('word/document.xml', `<w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`);
    zip.file('word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>');
    zip.file('word/footnotes.xml', `<w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p/></w:footnote>${notes}</w:footnotes>`);
    return zip.generateAsync({ type: 'uint8array' });
  };
  const para = (text: string, ...ids: number[]) => `<w:p><w:r><w:t>${text}</w:t></w:r>${ids.map((id) => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`).join('')}</w:p>`;
  const note = (id: number, text: string, extra = '') => `<w:footnote w:id="${id}"><w:p><w:r>${extra}<w:t>${text}</w:t></w:r></w:p></w:footnote>`;
  const original = await build(`${para('Một', 7)}${para('Hai', 8)}`, note(7, 'chung') + note(8, 'cũ', '<w:rPr><w:b/></w:rPr>'));
  const blocks = await stampDocBlocks(original, [p('Một'), p('Hai')]);
  const generated = await build(`${para('Một', 1)}${para('Hai sửa', 2, 3)}`, note(1, 'chung') + note(2, 'cũ') + note(3, 'chung'));
  const merged = await JSZip.loadAsync(await mergeDocument(original, generated, blocks!, [p('Một'), p('Hai sửa')]));
  const xml = await merged.file('word/document.xml')!.async('string');
  assert.deepEqual([...xml.matchAll(/footnoteReference w:id="(\d+)"/g)].map((match) => match[1]), ['7', '8', '9']);
  const story = await merged.file('word/footnotes.xml')!.async('string');
  assert.match(story, /w:id="8"><w:p><w:r><w:rPr><w:b\/><\/w:rPr><w:t>cũ/);
  assert.match(story, /w:id="9"><w:p><w:r><w:t>chung/);
  assert.equal(story.match(/<w:footnote /g)?.length, 4);
});

test('EPUB keeps web links and drops links to anchors the book does not contain', async () => {
  const link = (text: string, href: string) => ({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] });
  const blob = await exportEpub({ type: 'doc', content: [p(link('mục', '#muc-1'), link('web', 'https://example.com/a'))] } as any, page, 'T');
  const xhtml = await (await JSZip.loadAsync(await blob.arrayBuffer())).file('OEBPS/c1.xhtml')!.async('string');
  assert.match(xhtml, /<p>mục<a href="https:\/\/example\.com\/a">web<\/a><\/p>/);
});
