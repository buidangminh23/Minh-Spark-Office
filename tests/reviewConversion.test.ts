import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import type { JSONContent } from '@tiptap/core';
import JSZip from 'jszip';
import { exportEpub, exportOdt, exportRtf } from '../src/lib/docExports.ts';
import { jsonToMarkdown } from '../src/lib/docMarkdown.ts';
import { exportPptx, jsonToText } from '../src/lib/docOtherFormats.ts';
import { exportDocx } from '../src/lib/docxConvert.ts';
import { markNumberedParagraphs } from '../src/lib/docxConversionNumbers.ts';
import { inferDelimitedRows } from '../src/lib/delimitedTable.ts';
import { conversionHtmlFragment } from '../src/lib/officeConversionDocument.ts';
import { basePage } from '../src/lib/storage.ts';
import { exportDocumentSpreadsheet } from '../src/lib/documentSpreadsheet.ts';
import * as XLSX from 'xlsx';
import { CONTENT_HEIGHT, PAGE_HEIGHT, layoutConversionPages, type LayoutOp } from '../src/lib/officeConversionLayout.ts';

Object.assign(globalThis, { DOMParser, XMLSerializer });
const elementPrototype = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
const getAttribute = elementPrototype.getAttribute;
Object.assign(elementPrototype, {
  querySelectorAll: () => [],
  getAttribute(this: Element, name: string) { return this.hasAttribute(name) ? getAttribute.call(this, name) : null; },
});

const text = (value: string, ...marks: string[]): JSONContent => ({ type: 'text', text: value, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });
const ordered = (attrs: Record<string, unknown>, ...items: string[]): JSONContent => ({ type: 'orderedList', attrs, content: items.map((item) => ({ type: 'listItem', content: [paragraph(text(item))] })) });
const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content });
const fromHtml = (markup: string) => conversionHtmlFragment(new DOMParser().parseFromString(`<root>${markup}</root>`, 'application/xml').documentElement as unknown as DocumentFragment).json;
const part = async (blob: Blob, name: string) => (await JSZip.loadAsync(await blob.arrayBuffer())).file(name)!.async('string');
const slideLines = async (json: JSONContent) => [...(await part(await exportPptx(json, basePage(), 'Deck'), 'ppt/slides/slide2.xml')).matchAll(/<a:p>.*?<\/a:p>/gs)]
  .map(([xml]) => [...xml.matchAll(/<a:t>([^<]*)/g)].map(([, value]) => value).join(''));

test('a number written with two different separators stays text', () => {
  for (const value of ['01-02/2024', '12-5/2024', '1.5/2024', '1/2.2024']) assert.deepEqual(inferDelimitedRows([[value]], 1)[0][0], { kind: 'text', value });
  for (const value of ['01/02/2024', '01-02-2024', '1.2.2024', '1/2/2024 5:07']) assert.equal(inferDelimitedRows([[value]], 1)[0][0].kind, 'date', value);
});

test('tracked deletions do not come back on slides', async () => {
  const lines = await slideLines(doc(paragraph(text('Price 100'), text(' old 90', 'deletion'))));
  assert.ok(lines.includes('Price 100'));
  assert.ok(!lines.join('|').includes('old 90'));
});

test('numbered lists keep their numbers on slides', async () => {
  const lines = await slideLines(doc(ordered({ start: 3 }, 'three', 'four'), ordered({ listStyle: 'lower-alpha' }, 'first')));
  assert.deepEqual(lines.slice(1, 4), ['3. three', '4. four', 'a. first']);
});

test('a numbered text box stored twice counts once', async () => {
  const names = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="urn:wps"';
  const numbered = (value: string) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>${value}</w:t></w:r></w:p>`;
  const box = `<w:txbxContent>${numbered('box')}</w:txbxContent>`;
  const body = (fallback: string) => {
    const zip = new JSZip();
    zip.file('word/numbering.xml', `<w:numbering ${names}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`);
    zip.file('word/document.xml', `<w:document ${names}><w:body>${numbered('a')}<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><wps:txbx>${box}</wps:txbx></mc:Choice>${fallback}</mc:AlternateContent></w:r></w:p>${numbered('c')}</w:body></w:document>`);
    return markNumberedParagraphs(zip);
  };
  for (const fallback of [`<mc:Fallback>${box}</mc:Fallback>`, '<mc:Fallback/>', '']) assert.deepEqual((await body(fallback))?.numbers.map(({ label }) => label), ['1.', '2.', '3.'], fallback);
});

test('a lone equals sign after a line break does not make a Markdown heading', () => {
  assert.equal(jsonToMarkdown(doc(paragraph(text('Total'), { type: 'hardBreak' }, text('=')))).trim(), 'Total  \n\\=');
});

test('HTML list values and types set the numbers', () => {
  const lines = (markup: string) => jsonToText(fromHtml(markup)).trim().split(/\n+/);
  assert.deepEqual(lines('<ol><li>one</li><li value="5">five</li><li>six</li></ol>'), ['1. one', '5. five', '6. six']);
  assert.deepEqual(lines('<ol type="a"><li>x</li><li>y</li></ol>'), ['a. x', 'b. y']);
  assert.deepEqual(lines('<ol style="list-style-type: upper-roman" start="4"><li>x</li></ol>'), ['IV. x']);
});

test('text hidden by an HTML page stays out of the result', () => {
  assert.equal(jsonToText(fromHtml('<p>shown<span style="display:none">secret</span></p><div style="color:red;display: none !important">more</div>')).trim(), 'shown');
});

test('a list that starts at zero keeps zero in every document format', async () => {
  const json = doc(ordered({ start: 0 }, 'zero', 'one'));
  assert.match(await exportRtf(json, basePage()).text(), / 0\.\\tab[\s\S]*zero[\s\S]* 1\.\\tab[\s\S]*one/);
  assert.match(await part(await exportOdt(json, basePage(), 'List'), 'content.xml'), /text:start-value="0"/);
  const epub = await JSZip.loadAsync(await (await exportEpub(json, basePage(), 'List')).arrayBuffer());
  const pages = await Promise.all(epub.file(/\.xhtml$/).map((file) => file.async('string')));
  assert.ok(pages.some((page) => page.includes('<ol start="0">')));
  const docx = await JSZip.loadAsync(await (await exportDocx(json, basePage(), 'List')).arrayBuffer());
  const id = /<w:numId w:val="(\d+)"/.exec(await docx.file('word/document.xml')!.async('string'))![1];
  const numbering = await docx.file('word/numbering.xml')!.async('string');
  const instance = new RegExp(`<w:num w:numId="${id}"[\\s\\S]*?</w:num>`).exec(numbering)![0];
  const abstract = new RegExp(`<w:abstractNum w:abstractNumId="${/<w:abstractNumId w:val="(\d+)"/.exec(instance)![1]}"[\\s\\S]*?</w:abstractNum>`).exec(numbering)![0];
  assert.equal((/<w:startOverride w:val="(\d+)"/.exec(instance) ?? /<w:start w:val="(\d+)"/.exec(abstract))![1], '0');
});

test('text that looks like an Excel escape code reaches the workbook unchanged', async () => {
  const { files } = await exportDocumentSpreadsheet(doc(paragraph(text('A_x0041_B')), paragraph(text('A_B'))), 'notes', 'xlsx', [], {});
  const sheet = Object.values(XLSX.read(await files[0].blob.arrayBuffer()).Sheets)[0];
  assert.deepEqual(['A2', 'A3'].map((address) => sheet[address].v), ['A_x0041_B', 'A_B']);
});

test('a table row taller than a page starts on the first page when its columns are out of step', () => {
  const words = (count: number) => Array.from({ length: count }, (_, index) => `word${index}`);
  const cell = (...content: JSONContent[]): JSONContent => ({ type: 'tableCell', attrs: { colspan: 1, rowspan: 1 }, content });
  const heading: JSONContent = { type: 'heading', attrs: { level: 2 }, content: [text('Title')] };
  const row: JSONContent = { type: 'tableRow', content: [cell(heading, paragraph(text(words(900).join(' ')))), cell(paragraph(text(words(700).join(' '))))] };
  const pages = [...layoutConversionPages(doc({ type: 'table', content: [row] }), { measure: (value, style) => value.length * style.size * 0.5, imageSize: () => ({ width: 1, height: 1 }), pageHeight: CONTENT_HEIGHT })];
  const texts = pages.map((ops) => ops.filter((op): op is Extract<LayoutOp, { kind: 'text' }> => op.kind === 'text'));
  assert.ok(texts[0].length > 80, `${texts[0].length} pieces of text on the first page`);
  assert.ok(texts.flat().every((op) => op.y < PAGE_HEIGHT - 32));
  assert.deepEqual(texts.flat().flatMap((op) => op.text.split(' ')).filter(Boolean).sort(), ['Title', ...words(900), ...words(700)].sort());
});
