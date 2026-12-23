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


const refs = '<w:headerReference w:type="default" r:id="rId1"/><w:footerReference w:type="default" r:id="rId2"/>';
const rels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>';
const region = (tag: string, text: string) => `<?xml version="1.0"?><w:${tag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:${tag}>`;

const WITH_REFS = `<w:sectPr>${refs}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>`;
const WNS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relFor = (entries: [string, string, string][]) => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries.map(([id, kind, target]) => `<Relationship Id="${id}" Type="${REL_NS}/${kind}" Target="${target}"/>`).join('')}</Relationships>`;
const field = (instruction: string) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${instruction} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
const footerWith = (paragraphs: string) => `<?xml version="1.0"?><w:ftr ${WNS}>${paragraphs}</w:ftr>`;

test('font names from rFonts cannot inject CSS into runs or the page font', async () => {
  const evil = 'Arial&quot;; position:fixed; background:url(x)';
  const styles = `<?xml version="1.0"?><w:styles ${WNS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${evil}"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`;
  const { html, page } = await build(`<w:p><w:r><w:rPr><w:rFonts w:ascii="${evil}"/></w:rPr><w:t>x</w:t></w:r></w:p>`, { 'word/styles.xml': styles });
  assert.match(html, /^<p><span style="font-family: &quot;[^&;:"]*&quot;">x<\/span><\/p>$/);
  assert.doesNotMatch(page.fontFamily ?? '', /[;:"()]/);
});

test('colors, shading and cell alignment accept only safe values', async () => {
  const body = '<w:p><w:pPr><w:jc w:val="left;x:y"/></w:pPr><w:r><w:rPr><w:color w:val="red;position:fixed"/><w:shd w:val="clear" w:fill="0f0&quot; onload=&quot;x"/></w:rPr><w:t>c</w:t></w:r></w:p>';
  const { html } = await build(body);
  assert.doesNotMatch(html, /position|onload/);
});

test('footer with a centered PAGE field imports page number position and format', async () => {
  const footer = footerWith(`<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${field('PAGE')}</w:p>`);
  const { page } = await build(para('x'), { 'word/_rels/document.xml.rels': rels, 'word/header1.xml': region('hdr', 'Head'), 'word/footer1.xml': footer }, WITH_REFS);
  assert.equal(page.pageNumbers, true);
  assert.equal(page.pageNumberPosition, 'bottom-center');
  assert.equal(page.pageNumberFormat, 'plain');
  assert.equal(page.footer, '');
});

test('PAGE of NUMPAGES footer in a frame with xAlign maps to page-of at the right', async () => {
  const footer = footerWith(`<w:p><w:pPr><w:framePr w:xAlign="right"/></w:pPr>${field('PAGE')}<w:r><w:t xml:space="preserve"> / </w:t></w:r>${field('NUMPAGES')}</w:p>`);
  const { page } = await build(para('x'), { 'word/_rels/document.xml.rels': rels, 'word/header1.xml': region('hdr', 'Head'), 'word/footer1.xml': footer }, WITH_REFS);
  assert.equal(page.pageNumbers, true);
  assert.equal(page.pageNumberPosition, 'bottom-right');
  assert.equal(page.pageNumberFormat, 'page-of');
});

test('footer text with a PAGE field keeps the field as a token and PAGEREF is not a page number', async () => {
  const footer = footerWith(`<w:p><w:r><w:t xml:space="preserve">Trang </w:t></w:r>${field('PAGE')}</w:p><w:p>${field('PAGEREF _Toc1 \\h')}</w:p>`);
  const { page } = await build(para('x'), { 'word/_rels/document.xml.rels': rels, 'word/header1.xml': region('hdr', 'Head'), 'word/footer1.xml': footer }, WITH_REFS);
  assert.match(page.footer ?? '', /^Trang \{page\}/);
  assert.notEqual(page.pageNumbers, true);
});

test('first-page and even headers and footers are imported with their switches', async () => {
  const allRefs = '<w:headerReference w:type="default" r:id="rId1"/><w:headerReference w:type="first" r:id="rId3"/><w:headerReference w:type="even" r:id="rId4"/><w:footerReference w:type="default" r:id="rId2"/><w:footerReference w:type="first" r:id="rId5"/><w:titlePg/>';
  const sect = `<w:sectPr>${allRefs}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>`;
  const relationships = relFor([['rId1', 'header', 'header1.xml'], ['rId2', 'footer', 'footer1.xml'], ['rId3', 'header', 'header2.xml'], ['rId4', 'header', 'header3.xml'], ['rId5', 'footer', 'footer2.xml']]);
  const { page } = await build(para('x'), {
    'word/_rels/document.xml.rels': relationships,
    'word/header1.xml': region('hdr', 'Default'),
    'word/header2.xml': region('hdr', 'First head'),
    'word/header3.xml': region('hdr', 'Even head'),
    'word/footer1.xml': region('ftr', 'Foot'),
    'word/footer2.xml': region('ftr', 'First foot'),
    'word/settings.xml': `<?xml version="1.0"?><w:settings ${WNS}><w:evenAndOddHeaders/></w:settings>`,
  }, sect);
  assert.equal(page.header, 'Default');
  assert.equal(page.headerFirst, 'First head');
  assert.equal(page.headerEven, 'Even head');
  assert.equal(page.footerFirst, 'First foot');
  assert.equal(page.differentFirstPage, true);
  assert.equal(page.differentOddEven, true);
});

test('sections without titlePg keep different first page off', async () => {
  const { page } = await build(para('x'));
  assert.equal(page.differentFirstPage, false);
  assert.equal(page.differentOddEven, false);
});

test('real Word file keeps the footer page number and its right alignment', async () => {
  const bytes = readFileSync(new URL('./fixtures/audit-docio-wfull.docx', import.meta.url));
  const { page } = await importDocxFull(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  assert.equal(page.pageNumbers, true);
  assert.equal(page.pageNumberPosition, 'bottom-right');
});

test('theme fonts in rPrDefault resolve through theme1.xml instead of being dropped', async () => {
  const styles = `<?xml version="1.0"?><w:styles ${WNS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`;
  const theme = '<?xml version="1.0"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme name="x"><a:majorFont><a:latin typeface="Cambria"/></a:majorFont><a:minorFont><a:latin typeface="Aptos Narrow"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>';
  const { page } = await build(para('x'), { 'word/styles.xml': styles, 'word/theme/theme1.xml': theme });
  assert.equal(page.fontFamily, 'Aptos Narrow');
});
