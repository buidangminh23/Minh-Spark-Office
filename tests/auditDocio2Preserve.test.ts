import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import JSZip from 'jszip';
import { mergeDocument, stampDocBlocks, withSectionBreak, xmlText, type DocNode } from '../src/lib/docxPreserve.ts';
import { splitRoot } from '../src/lib/xlsxPreserve.ts';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const TYPES = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>';
const paragraph = (value: string, properties = '') => `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}<w:r><w:t>${value}</w:t></w:r></w:p>`;
const node = (value: string): DocNode => ({ type: 'paragraph', content: value ? [{ type: 'text', text: value }] : [] });
const portrait = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>';
const landscape = '<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/></w:sectPr>';

async function docx(body: string, last = landscape) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', TYPES);
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${W}><w:body>${body}${last}</w:body></w:document>`);
  zip.file('word/_rels/document.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>');
  return zip.generateAsync({ type: 'uint8array' });
}

const documentXml = async (bytes: Uint8Array) => (await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string'));

test('editing the last paragraph of a section keeps the section break and its orientation', async () => {
  const original = await docx(`${paragraph('One')}${paragraph('Two', portrait)}${paragraph('Three')}`);
  const blocks = await stampDocBlocks(original, [node('One'), node('Two'), node('Three')]);
  assert.ok(blocks);
  const generated = await docx(`${paragraph('One')}${paragraph('Two!')}${paragraph('Three')}`);
  const xml = await documentXml(await mergeDocument(original, generated, blocks, [node('One'), node('Two!'), node('Three')]));
  assert.equal((xml.match(/<w:sectPr/g) ?? []).length, 2);
  assert.match(xml, /Two!<\/w:t><\/w:r><\/w:p><w:p>/);
  assert.match(xml, /<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"\/><\/w:sectPr><\/w:pPr><w:r><w:t>Two!/);
  assert.match(xml, /w:orient="landscape"\/><\/w:sectPr><\/w:body>/);
});

test('deleting the paragraph that carried a section break keeps an empty section break', async () => {
  const original = await docx(`${paragraph('One')}${paragraph('Two', portrait)}${paragraph('Three')}`);
  const blocks = await stampDocBlocks(original, [node('One'), node('Two'), node('Three')]);
  const generated = await docx(`${paragraph('One')}${paragraph('Three')}`);
  const xml = await documentXml(await mergeDocument(original, generated, blocks!, [node('One'), node('Three')]));
  assert.equal((xml.match(/<w:sectPr/g) ?? []).length, 2);
  assert.match(xml, /One[\s\S]*<w:pPr><w:sectPr>[\s\S]*Three/);
});

test('withSectionBreak places the section break inside paragraph properties', () => {
  const section = '<w:sectPr/>';
  assert.equal(withSectionBreak('<w:p><w:r><w:t>a</w:t></w:r></w:p>', section), '<w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:t>a</w:t></w:r></w:p>');
  assert.equal(withSectionBreak('<w:p><w:pPr><w:jc w:val="left"/><w:rPr/></w:pPr><w:r/></w:p>', section), '<w:p><w:pPr><w:jc w:val="left"/><w:rPr/><w:sectPr/></w:pPr><w:r/></w:p>');
  assert.equal(withSectionBreak('<w:p><w:pPr><w:jc w:val="left"/><w:pPrChange w:id="1"/></w:pPr></w:p>', section), '<w:p><w:pPr><w:jc w:val="left"/><w:sectPr/><w:pPrChange w:id="1"/></w:pPr></w:p>');
  assert.equal(withSectionBreak('<w:p/>', section), '<w:p><w:pPr><w:sectPr/></w:pPr></w:p>');
});

test('real Word file with portrait and landscape sections survives a text edit', async () => {
  const original = new Uint8Array(readFileSync(new URL('./fixtures/audit-docio-wfull.docx', import.meta.url)));
  const source = await JSZip.loadAsync(original);
  const sourceXml = await source.file('word/document.xml')!.async('string');
  const body = splitRoot(sourceXml, 'w:body')!;
  const children = body.children.slice(0, -1);
  const nodes = children.map((child): DocNode => (/<w:drawing\b/.test(child.xml) && !xmlText(child.xml) ? { type: 'image' } : node(xmlText(child.xml))));
  const blocks = await stampDocBlocks(original, nodes);
  assert.ok(blocks);
  const index = children.findIndex((child) => xmlText(child.xml) === 'Tranghai');
  assert.ok(index > 0);
  const edited = children.map((child, at) => (at === index ? '<w:p><w:r><w:t>Trang hai sửa</w:t></w:r></w:p>' : child.xml));
  const freshZip = await JSZip.loadAsync(original);
  freshZip.file('word/document.xml', sourceXml.replace(body.children.map((child) => child.xml).join(''), `${edited.join('')}${body.children[body.children.length - 1].xml}`));
  const generated = await freshZip.generateAsync({ type: 'uint8array' });
  const current = nodes.map((item, at) => (at === index ? node('Trang hai sửa') : item));
  const xml = await documentXml(await mergeDocument(original, generated, blocks, current));
  const sections = [...xml.matchAll(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/g)].map((match) => match[0]);
  assert.equal(sections.length, 2);
  assert.match(sections[0], /w:w="11906" w:h="16838"/);
  assert.match(sections[0], /headerReference/);
  assert.match(sections[1], /w:orient="landscape"/);
  assert.ok(xml.indexOf(sections[0]) < xml.indexOf('Trang ngang'));
  assert.ok(xml.indexOf(sections[0]) > xml.lastIndexOf('<w:p>', xml.indexOf('Trang hai sửa')) - 1);
  assert.ok(xml.indexOf(sections[0]) < xml.indexOf('Trang hai sửa'));
});
