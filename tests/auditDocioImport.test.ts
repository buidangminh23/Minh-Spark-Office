import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';

const proto: any = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
Object.defineProperty(proto, 'children', { get() { return Array.from(this.childNodes).filter((n: any) => n.nodeType === 1); }, configurable: true });
Object.defineProperty(proto, 'parentElement', { get() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }, configurable: true });
const originalNS = proto.getAttributeNS;
proto.getAttributeNS = function (ns: string, name: string) { return this.hasAttributeNS(ns, name) ? originalNS.call(this, ns, name) : null; };
const originalAttr = proto.getAttribute;
proto.getAttribute = function (name: string) { return this.hasAttribute(name) ? originalAttr.call(this, name) : null; };
Object.assign(globalThis, { DOMParser });
const { importDocxFull } = await import('../src/lib/docxImport.ts');

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml"';
const SECT = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';

async function build(body: string, extra: Record<string, string> = {}, sect = SECT) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document ${NS}><w:body>${body}${sect}</w:body></w:document>`);
  for (const [name, content] of Object.entries(extra)) zip.file(name, content);
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  return importDocxFull(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}

const numbering = '<?xml version="1.0"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
const item = (text: string) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const para = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

test('numbered list continues after an interrupting paragraph', async () => {
  const { html } = await build(item('a') + para('mid') + item('b'), { 'word/numbering.xml': numbering });
  assert.match(html, /<p>mid<\/p><ol start="2">/);
});

test('moveTo runs are imported', async () => {
  const { html } = await build('<w:p><w:moveTo w:id="1" w:author="x"><w:r><w:t>moved</w:t></w:r></w:moveTo></w:p>');
  assert.equal(html, '<p>moved</p>');
});

test('page break inside a paragraph keeps text order', async () => {
  const { html } = await build('<w:p><w:r><w:t>before</w:t><w:br w:type="page"/><w:t>after</w:t></w:r></w:p>');
  assert.equal(html, '<p>before</p><div data-page-break="true"></div><p>after</p>');
});

test('w:cr becomes a line break', async () => {
  const { html } = await build('<w:p><w:r><w:t>a</w:t><w:cr/><w:t>b</w:t></w:r></w:p>');
  assert.equal(html, '<p>a<br>b</p>');
});

test('endnotes are imported', async () => {
  const endnotes = '<?xml version="1.0"?><w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:t>sep</w:t></w:r></w:p></w:endnote><w:endnote w:id="2"><w:p><w:r><w:t>Note text</w:t></w:r></w:p></w:endnote></w:endnotes>';
  const { html } = await build('<w:p><w:r><w:t>x</w:t></w:r><w:r><w:endnoteReference w:id="2"/></w:r></w:p>', { 'word/endnotes.xml': endnotes });
  assert.equal(html, '<p>x<sup data-footnote="Note text" data-kind="end"></sup></p>');
});

test('text boxes are imported as text box blocks', async () => {
  const box = '<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>Inside box</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>Inside box</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>';
  const { html } = await build(box);
  assert.equal(html.split('Inside box').length, 2);
  assert.match(html, /<div data-text-box="true" data-fill="transparent" data-stroke="transparent"><p>Inside box<\/p><\/div>/);
});

const refs = '<w:headerReference w:type="default" r:id="rId1"/><w:footerReference w:type="default" r:id="rId2"/>';
const rels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>';
const region = (tag: string, text: string) => `<?xml version="1.0"?><w:${tag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:${tag}>`;

test('header and footer references on an earlier section are inherited by the final section', async () => {
  const first = `<w:p><w:pPr><w:sectPr>${refs}<w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr></w:p>`;
  const { page } = await build(first + para('body'), { 'word/_rels/document.xml.rels': rels, 'word/header1.xml': region('hdr', 'Head'), 'word/footer1.xml': region('ftr', 'Foot') });
  assert.equal(page.header, 'Head');
  assert.equal(page.footer, 'Foot');
});

test('real Word file with two sections keeps header and first section page setup', async () => {
  const bytes = readFileSync(new URL('./fixtures/audit-docio-wfull.docx', import.meta.url));
  const { page } = await importDocxFull(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  assert.equal(page.header, 'Đầu trang mẫu');
  assert.equal(page.orientation, 'portrait');
});

test('a rounding sliver in the table grid is not a column', async () => {
  const cell = (width: number, span: number, text: string) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:gridSpan w:val="${span}"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const grid = [3000, 3000, 1, 3000].map((width) => `<w:gridCol w:w="${width}"/>`).join('');
  const { html } = await build(`<w:tbl><w:tblGrid>${grid}</w:tblGrid><w:tr>${cell(6000, 2, 'A')}${cell(3001, 2, 'B')}</w:tr><w:tr>${cell(3000, 1, 'C')}${cell(3001, 2, 'D')}${cell(3000, 1, 'E')}</w:tr></w:tbl><w:p/>`);
  assert.deepEqual([...html.matchAll(/<td([^>]*)>/g)].map((match) => match[1].trim()), ['colspan="2" data-colwidth="200,200"', 'data-colwidth="200"', 'data-colwidth="200"', 'data-colwidth="200"', 'data-colwidth="200"']);
});
