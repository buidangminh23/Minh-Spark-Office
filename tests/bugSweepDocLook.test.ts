import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';

const proto: any = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
Object.defineProperty(proto, 'children', { get() { return Array.from(this.childNodes).filter((node: any) => node.nodeType === 1); }, configurable: true });
proto.querySelectorAll = () => [];
const originalNS = proto.getAttributeNS;
proto.getAttributeNS = function (space: string, name: string) { return this.hasAttributeNS(space, name) ? originalNS.call(this, space, name) : null; };
const originalAttribute = proto.getAttribute;
proto.getAttribute = function (name: string) { return this.hasAttribute(name) ? originalAttribute.call(this, name) : null; };
Object.assign(globalThis, { DOMParser, XMLSerializer });
const unzip = createRequire(import.meta.url)('mammoth/lib/unzip');
const openZip = unzip.openZip;
unzip.openZip = (options: { arrayBuffer: ArrayBuffer }) => openZip({ buffer: Buffer.from(options.arrayBuffer) });
const { importDocx } = await import('../src/lib/docxConvert.ts');
const { conversionHtmlFragment, conversionNodeText } = await import('../src/lib/officeConversionDocument.ts');

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relations = (...items: [string, string][]) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([type, target], index) => `<Relationship Id="rId${index + 1}" Type="${RELATIONS}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
const STYLES = '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="26"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:color w:val="2F5496"/><w:sz w:val="36"/></w:rPr></w:style><w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>';
const run = (text: string, properties = '') => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (content: string, properties = '') => `<w:p><w:pPr>${properties}</w:pPr>${content}</w:p>`;
const LISTED = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';

async function converted(body: string) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>');
  zip.file('_rels/.rels', relations(['officeDocument', 'word/document.xml']));
  zip.file('word/_rels/document.xml.rels', relations(['styles', 'styles.xml'], ['numbering', 'numbering.xml']));
  zip.file('word/styles.xml', `<w:styles ${NS}>${STYLES}</w:styles>`);
  zip.file('word/numbering.xml', `<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`);
  zip.file('word/document.xml', `<w:document ${NS}><w:body>${body}</w:body></w:document>`);
  const html = await importDocx(await zip.generateAsync({ type: 'arraybuffer' }));
  const root = new DOMParser().parseFromString(`<root>${html}</root>`, 'application/xml').documentElement;
  return { html, content: conversionHtmlFragment(root as unknown as DocumentFragment).json.content! as any[] };
}

const textStyle = (node: any) => node.marks?.find((mark: any) => mark.type === 'textStyle')?.attrs ?? {};
const leaf = (node: any): any => (node.type === 'text' ? node : leaf(node.content[0]));

test('colour, size and alignment of Word text reach the converted document', async () => {
  const { html, content } = await converted(paragraph('<w:bookmarkStart w:id="1" w:name="muc"/>' + run('Tiêu đề'), '<w:pStyle w:val="Heading1"/>') + paragraph(run('Đỏ ', '<w:b/><w:color w:val="FF0000"/><w:sz w:val="40"/>') + run('đậm', '<w:rStyle w:val="Strong"/>'), '<w:jc w:val="right"/>'));
  assert.equal(content[0].type, 'heading');
  assert.equal(content[0].attrs.textAlign, 'center');
  assert.deepEqual(textStyle(leaf(content[0])), { color: '#2F5496', fontSize: '18pt' });
  assert.equal(content[1].attrs.textAlign, 'right');
  assert.deepEqual(content[1].content.map(textStyle), [{ color: '#FF0000', fontSize: '20pt' }, { fontSize: '13pt' }]);
  assert.ok(content[1].content.every((node: any) => node.marks.some((mark: any) => mark.type === 'bold')));
  assert.match(html, /id="muc"/);
  assert.doesNotMatch(html, /office23-look/);
});

test('list items and table cells keep their look and stay in place', async () => {
  const cell = (fill: string, content: string) => `<w:tc><w:tcPr><w:shd w:val="clear" w:fill="${fill}"/></w:tcPr>${content}</w:tc>`;
  const { content } = await converted(paragraph(run('một'), `${LISTED}<w:jc w:val="both"/>`) + paragraph(run('hai', '<w:highlight w:val="yellow"/>'), LISTED) + `<w:tbl><w:tr>${cell('1F3864', paragraph(run('trắng', '<w:color w:val="FFFFFF"/>'), '<w:jc w:val="center"/>'))}${cell('FFFF00', '<w:p/>')}</w:tr></w:tbl>`);
  assert.deepEqual(content.map((node) => node.type), ['orderedList', 'table']);
  assert.deepEqual(content[0].content.map(conversionNodeText), ['một', 'hai']);
  assert.equal(content[0].content[0].content[0].attrs.textAlign, 'justify');
  assert.equal(leaf(content[0].content[1]).marks.find((mark: any) => mark.type === 'highlight').attrs.color, '#FFFF00');
  const cells = content[1].content[0].content;
  assert.deepEqual(cells.map((node: any) => node.attrs.backgroundColor), ['#1F3864', '#FFFF00']);
  assert.equal(cells[0].content[0].attrs.textAlign, 'center');
  assert.equal(textStyle(leaf(cells[0])).color, '#FFFFFF');
});

test('white text whose dark background is not carried over stays readable', async () => {
  const { content } = await converted(paragraph(run('chữ', '<w:color w:val="FFFFFF"/>')));
  assert.equal(textStyle(leaf(content[0])).color, undefined);
});
