import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { exportPptx } from '../src/lib/docOtherFormats.ts';
import { conversionHtmlFragment, conversionNodeText, textConversionDocument } from '../src/lib/officeConversionDocument.ts';
import { expandHeaderFooter } from '../src/lib/print/headerFooter.ts';

const documentPrototype = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
documentPrototype.querySelectorAll = () => [];
const originalAttribute = documentPrototype.getAttribute;
documentPrototype.getAttribute = function (attribute: string) { return this.hasAttribute(attribute) ? originalAttribute.call(this, attribute) : null; };
const convert = (markup: string) => conversionHtmlFragment(new DOMParser().parseFromString(`<root>${markup}</root>`, 'application/xml').documentElement as unknown as DocumentFragment).json.content!;
const blocks = (markup: string) => convert(markup).map((node) => [node.type, conversionNodeText(node)]);

const page: any = { size: 'A4', orientation: 'portrait', margins: { top: 96, right: 96, bottom: 96, left: 96 }, header: '', footer: '', pageNumbers: false };
const ILLEGAL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;

test('HTML block elements stay on separate lines', () => {
  assert.deepEqual(blocks('<dl><dt>Term</dt><dd>Meaning</dd></dl>'), [['paragraph', 'Term'], ['paragraph', 'Meaning']]);
  for (const tag of ['main', 'aside', 'nav', 'figure', 'figcaption', 'center', 'address', 'fieldset', 'legend', 'form', 'details', 'summary']) {
    assert.deepEqual(blocks(`<${tag}>A</${tag}><${tag}>B</${tag}>`), [['paragraph', 'A'], ['paragraph', 'B']], tag);
  }
});

test('an HTML table caption is kept above its table', () => {
  assert.deepEqual(convert('<table> <caption>Sales</caption> <tbody><tr><td>1</td></tr></tbody> </table>').map((node) => node.type), ['paragraph', 'table']);
  assert.deepEqual(blocks('<table><caption>Sales</caption><tr><td>1</td></tr></table>')[0], ['paragraph', 'Sales']);
  assert.deepEqual(convert('<table> <tr><td>1</td></tr> </table>').map((node) => node.type), ['table']);
});

test('line breaks inside preformatted HTML are kept', () => {
  assert.deepEqual(blocks('<pre>one<br/>two <b>bold</b></pre>'), [['codeBlock', 'one\ntwo bold']]);
});

test('control characters in plain text are removed while page and line breaks are kept', () => {
  const json = textConversionDocument('a\u0000b\u0007\ufffe\uffff\tc\r\nd\fe');
  assert.deepEqual(json.content!.map((node) => [node.type, conversionNodeText(node)]), [['paragraph', 'ab\tc'], ['paragraph', 'd'], ['pageBreak', ''], ['paragraph', 'e']]);
});

test('PowerPoint export never writes characters that XML forbids', async () => {
  const text = (value: string) => [{ type: 'text', text: value }];
  const paragraph = (value: string) => ({ type: 'paragraph', content: text(value) });
  const dirty = 'x\u0001\u0008\u001b\ufffey';
  const blob = await exportPptx({ type: 'doc', content: [
    { type: 'heading', attrs: { level: 1 }, content: text(dirty) },
    paragraph(dirty),
    { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph(dirty)] }] },
    { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [paragraph(dirty)] }] }] },
  ] }, page, 'Deck');
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const slides = Object.keys(zip.files).filter((path) => /^ppt\/slides\/slide\d+\.xml$/.test(path));
  const xml = (await Promise.all(slides.map((path) => zip.file(path)!.async('string')))).join('');
  assert.doesNotMatch(xml, ILLEGAL);
  assert.ok(xml.split('<a:t>xy</a:t>').length > 4);
});

test('header tokens are replaced once and inserted names are kept literally', () => {
  const ctx = { page: 2, pages: 9, sheet: 'Q1 &[Page]', file: "A$&B$'C&[Date].xlsx", now: new Date(2026, 11, 5, 7, 3) };
  assert.equal(expandHeaderFooter('&[File]|&[Sheet]|&[page]/&[PAGES]|&[Date] &[Time]|&[Other]', ctx), "A$&B$'C&[Date].xlsx|Q1 &[Page]|2/9|05/12/2026 07:03|&[Other]");
});
