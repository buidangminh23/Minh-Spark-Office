import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { importDocxFull } from '../src/lib/docxImport.ts';
import { xmlText } from '../src/lib/docxPreserve.ts';
import { ommlToLatex } from '../src/lib/ommlLatex.ts';

const proto: any = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
Object.defineProperty(proto, 'children', { get() { return Array.from(this.childNodes).filter((n: any) => n.nodeType === 1); }, configurable: true });
for (const name of ['getAttribute', 'getAttributeNS']) {
  const original = proto[name];
  proto[name] = function (...args: string[]) { return (name === 'getAttribute' ? this.hasAttribute(args[0]) : this.hasAttributeNS(args[0], args[1])) ? original.apply(this, args) : null; };
}
Object.assign(globalThis, { DOMParser, XMLSerializer });

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:v="urn:schemas-microsoft-com:vml"';
const load = async (body: string, parts: Record<string, string> = {}) => {
  const zip = new JSZip();
  zip.file('word/document.xml', `<w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`);
  for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
  return (await importDocxFull(await zip.generateAsync({ type: 'arraybuffer' }))).html;
};
const para = (text: string, pPr = '') => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const item = (text: string, numId: number, level = 0) => para(text, `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>`);
const cell = (text: string) => `<w:tc>${para(text)}</w:tc>`;
const sdt = (inner: string) => `<w:sdt><w:sdtPr/><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
const numbering = (...nums: string[]) => ({
  'word/numbering.xml': `<w:numbering ${W}><w:abstractNum w:abstractNumId="0">${[0, 1].map((level) => `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>`).join('')}</w:abstractNum><w:abstractNum w:abstractNumId="1">${[0, 1].map((level) => `<w:lvl w:ilvl="${level}"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>`).join('')}</w:abstractNum>${nums.join('')}</w:numbering>`,
});

test('table rows and cells inside content controls are imported', async () => {
  const html = await load(`<w:tbl><w:tr>${cell('A1')}${sdt(cell('B1'))}</w:tr>${sdt(`<w:tr>${cell('A2')}${cell('B2')}</w:tr>`)}</w:tbl>`);
  assert.equal(html.match(/<tr>/g)?.length, 2);
  assert.equal(html.match(/<td>/g)?.length, 4);
});

test('paragraphs inside custom XML and inserted blocks are imported', async () => {
  const html = await load(`<w:customXml>${para('một')}${sdt(para('hai'))}</w:customXml><w:ins>${para('ba')}</w:ins>`);
  assert.equal(html, '<p>một</p><p>hai</p><p>ba</p>');
});

test('numbering start overrides and shared numbering follow Word', async () => {
  const nums = numbering('<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>', '<w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/></w:lvlOverride></w:num>', '<w:num w:numId="3"><w:abstractNumId w:val="0"/></w:num>');
  const html = await load(item('a', 1) + item('b', 1) + para('x') + item('c', 2) + para('y') + item('d', 3), nums);
  assert.deepEqual(html.match(/<ol[^>]*>/g), ['<ol>', '<ol start="5">', '<ol start="6">']);
});

test('nested lists of another kind do not merge into the previous one', async () => {
  const nums = numbering('<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>', '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>');
  assert.equal(await load(item('a', 1) + item('b', 2, 1) + item('c', 1, 1), nums), '<ol><li><p>a</p><ul><li><p>b</p></li></ul><ol><li><p>c</p></li></ol></li></ol>');
});

test('a footnote numbered zero keeps its text', async () => {
  const html = await load('<w:p><w:r><w:t>a</w:t></w:r><w:r><w:footnoteReference w:id="0"/></w:r></w:p>', { 'word/footnotes.xml': `<w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p/></w:footnote><w:footnote w:id="0">${para('ghi chú')}</w:footnote></w:footnotes>` });
  assert.match(html, /data-footnote="ghi chú"/);
});

test('symbols and embedded object previews are imported', async () => {
  const symbols = '<w:p><w:r><w:t>x</w:t><w:sym w:font="Symbol" w:char="F0A3"/><w:sym w:font="Wingdings" w:char="F0FE"/></w:r></w:p>';
  assert.equal(await load(symbols), '<p>x≤☑</p>');
  assert.equal(xmlText(symbols), 'x≤☑');
  const html = await load('<w:p><w:r><w:object><v:shape style="width:75pt;height:30pt"><v:imagedata r:id="rId1"/></v:shape></w:object></w:r></w:p>', {
    'word/_rels/document.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="image" Target="media/a.png"/></Relationships>',
    'word/media/a.png': 'x',
  });
  assert.match(html, /<img src="data:image\/png;base64,[^"]+" alt="" style="width: 100px">/);
});

test('block alignment reads hyphens, deletions and moves the way the importer does', () => {
  assert.equal(xmlText('<w:p><w:r><w:t>a</w:t><w:noBreakHyphen/><w:t>b</w:t></w:r><w:del><w:r><w:delText>c</w:delText></w:r></w:del></w:p>'), 'a-bc');
  assert.equal(xmlText('<w:p><w:pPr><w:rPr><w:moveFrom w:id="1"/></w:rPr></w:pPr><w:r><w:t>k</w:t></w:r><w:moveFrom w:id="2"><w:r><w:t>đi</w:t></w:r></w:moveFrom></w:p>'), 'k');
});

const omml = (inner: string) => ommlToLatex(new DOMParser().parseFromString(`<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">${inner}</m:oMath>`, 'application/xml').documentElement as unknown as Element);
const run = (text: string, props = '') => `<m:r>${props}<m:t>${text}</m:t></m:r>`;

test('Word equation bars, braces, boxes, prescripts, functions and text are kept', () => {
  assert.equal(omml(`<m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e>${run('AB')}</m:e></m:bar>`), '\\overline{AB}');
  assert.equal(omml(`<m:bar><m:e>${run('A')}</m:e></m:bar>`), '\\underline{A}');
  assert.equal(omml(`<m:groupChr><m:e>${run('a')}</m:e></m:groupChr>`), '\\underbrace{a}');
  assert.equal(omml(`<m:borderBox><m:e>${run('a')}</m:e></m:borderBox>`), '\\boxed{a}');
  assert.equal(omml(`<m:sPre><m:sub>${run('6')}</m:sub><m:sup>${run('14')}</m:sup><m:e>${run('C')}</m:e></m:sPre>`), '{}_{6}^{14}C');
  assert.equal(omml(`<m:eqArr><m:e>${run('x&amp;=1')}</m:e><m:e>${run('y&amp;=2')}</m:e></m:eqArr>`), '\\begin{aligned}x&=1 \\\\ y&=2\\end{aligned}');
  assert.equal(omml(`<m:func><m:fName>${run('sin')}</m:fName><m:e>${run('x')}</m:e></m:func>`), '\\sin x');
  assert.equal(omml(run('nếu x', '<m:rPr><m:nor/></m:rPr>')), '\\text{nếu x}');
});
