import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import type { JSONContent } from '@tiptap/core';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { exportLatex } from '../src/lib/docOtherFormats.ts';
import { importDocxFull } from '../src/lib/docxImport.ts';
import { mergeDocument, stampDocBlocks, withSectionBreak, xmlText, type DocNode } from '../src/lib/docxPreserve.ts';
import { CONTENT_HEIGHT, PAGE_HEIGHT, PAGE_MARGIN, layoutConversionPages, type LayoutOp } from '../src/lib/officeConversionLayout.ts';
import { basePage } from '../src/lib/storage.ts';
import { readSpreadsheet, writeWorkbookXlsx } from '../src/lib/xlsxCodec.ts';

const proto = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
const { getAttribute, getAttributeNS } = proto;
Object.defineProperty(proto, 'children', { get() { return Array.from(this.childNodes as Node[]).filter((node) => node.nodeType === 1); }, configurable: true });
Object.defineProperty(proto, 'parentElement', { get() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }, configurable: true });
proto.getAttribute = function (this: Element, name: string) { return this.hasAttribute(name) ? getAttribute.call(this, name) : null; };
proto.getAttributeNS = function (this: Element, space: string, name: string) { return this.hasAttributeNS(space, name) ? getAttributeNS.call(this, space, name) : null; };
Object.assign(globalThis, { DOMParser, XMLSerializer });

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NAMES = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:v="urn:schemas-microsoft-com:vml"`;
const run = (value: string, properties = '') => `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ''}<w:t xml:space="preserve">${value}</w:t></w:r>`;
const block = (content: string, properties = '') => `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}${content}</w:p>`;
const mark = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const code = (value: string) => `<w:r><w:instrText xml:space="preserve"> ${value} </w:instrText></w:r>`;
const field = (instruction: string, result: string) => mark('begin') + instruction + mark('separate') + result + mark('end');
const numbering = `<w:numbering ${NAMES}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;

async function word(body: string, styles = '', parts: Record<string, string> = {}, section = '') {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
  zip.file('word/document.xml', `<w:document ${NAMES}><w:body>${body}<w:sectPr>${section}<w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`);
  zip.file('word/styles.xml', `<w:styles ${NAMES}>${styles}</w:styles>`);
  for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
  return zip.generateAsync({ type: 'uint8array' });
}

const opened = async (...parts: Parameters<typeof word>) => importDocxFull((await word(...parts)).slice().buffer as ArrayBuffer);
const headerOf = async (content: string) => (await opened(block(run('x')), '', {
  'word/_rels/document.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/header" Target="header1.xml"/></Relationships>`,
  'word/header1.xml': `<w:hdr ${NAMES}>${content}</w:hdr>`,
}, '<w:headerReference w:type="default" r:id="rId1"/>')).page.header;

const LOUD = '<w:style w:type="paragraph" w:styleId="Loud"><w:name w:val="Loud"/><w:pPr><w:keepNext/><w:pageBreakBefore/><w:pBdr><w:top w:val="single" w:sz="8"/></w:pBdr><w:shd w:val="clear" w:fill="FF0000"/></w:pPr><w:rPr><w:caps/><w:smallCaps/><w:color w:val="FF0000"/><w:u w:val="double"/><w:highlight w:val="yellow"/><w:shd w:val="clear" w:fill="00FF00"/></w:rPr></w:style>';

test('formatting that a paragraph turns off does not come back from its style', async () => {
  const off = '<w:caps w:val="0"/><w:smallCaps w:val="0"/><w:color w:val="auto"/><w:u w:val="none"/><w:highlight w:val="none"/><w:shd w:val="clear" w:fill="auto"/>';
  const { html } = await opened(block(run('x', off), '<w:pStyle w:val="Loud"/><w:keepNext w:val="0"/><w:pageBreakBefore w:val="0"/><w:pBdr><w:top w:val="nil"/></w:pBdr><w:shd w:val="clear" w:fill="auto"/>'), LOUD);
  assert.equal(html, '<p>x</p>');
});

test('double strikethrough text opens struck through', async () => {
  assert.equal((await opened(block(run('x', '<w:dstrike/>')))).html, '<p><s>x</s></p>');
});

test('a field inside a field code shows only the final result', async () => {
  const nested = block(run('Page ') + field(code('=') + field(code('PAGE'), run('7')) + code('- 1'), run('6')));
  assert.equal((await opened(nested)).html, '<p>Page 6</p>');
  assert.equal(xmlText(nested), 'Page6');
  assert.equal(await headerOf(nested), 'Page 6');
});

test('text in an alternate content block or above ruby notes is kept', async () => {
  const both = `<mc:AlternateContent><mc:Choice Requires="wps">${run('inner')}</mc:Choice><mc:Fallback>${run('inner')}</mc:Fallback></mc:AlternateContent>`;
  assert.equal((await opened(block(both))).html, '<p>inner</p>');
  const ruby = block(`<w:r><w:ruby><w:rt>${run('kan')}</w:rt><w:rubyBase>${run('base')}</w:rubyBase></w:ruby></w:r>`);
  assert.equal((await opened(ruby)).html, '<p>base</p>');
  assert.equal(xmlText(ruby), 'base');
});

test('a link to a bookmark placed between paragraphs has a target', async () => {
  const { html } = await opened(`${block(`<w:hyperlink w:anchor="part1">${run('go')}</w:hyperlink>`)}<w:bookmarkStart w:id="1" w:name="part1"/>${block(run('there'))}<w:bookmarkEnd w:id="1"/>`);
  assert.equal(html, '<p><a href="#bm-part1">go</a></p><p><span data-bookmark="part1"></span>there</p>');
});

test('a merged cell without a starting cell keeps its text and its column', async () => {
  const cell = (value: string, merge = '') => `<w:tc><w:tcPr>${merge}</w:tcPr>${block(run(value))}</w:tc>`;
  const { html } = await opened(`<w:tbl><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="1500"/></w:tblGrid><w:tr>${cell('A', '<w:vMerge/>')}${cell('B')}</w:tr><w:tr>${cell('', '<w:vMerge/>')}${cell('D')}</w:tr></w:tbl>`);
  assert.equal(html.replace(/ colwidth="\d+"/g, ''), '<table><tr><td rowspan="2"><p>A</p></td><td><p>B</p></td></tr><tr><td><p>D</p></td></tr></table>');
});

test('list items are not indented twice', async () => {
  const style = '<w:style w:type="paragraph" w:styleId="LP"><w:name w:val="List Paragraph"/><w:pPr><w:ind w:left="720"/></w:pPr></w:style>';
  const number = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
  const { html } = await opened(block(run('a'), `<w:pStyle w:val="LP"/>${number}`) + block(run('b'), `${number}<w:ind w:left="720" w:hanging="360"/>`) + block(run('c'), `${number}<w:ind w:left="1440" w:hanging="360"/>`), style, { 'word/numbering.xml': numbering });
  assert.equal(html, '<ol><li><p>a</p></li><li><p>b</p></li><li><p data-indent="2" style="margin-left: 96px; text-indent: -24px">c</p></li></ol>');
});

test('a paragraph that sets only the list level keeps the list of its style', async () => {
  const style = '<w:style w:type="paragraph" w:styleId="LN"><w:name w:val="Numbered"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>';
  assert.equal((await opened(block(run('a'), '<w:pStyle w:val="LN"/><w:numPr><w:ilvl w:val="0"/></w:numPr>'), style, { 'word/numbering.xml': numbering })).html, '<ol><li><p>a</p></li></ol>');
});

test('a header text box is read once and hidden or moved header text stays out', async () => {
  const box = `<w:txbxContent>${block(run('ACME'))}</w:txbxContent>`;
  assert.equal(await headerOf(block(`${run('Title')}<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wps:txbx>${box}</wps:txbx></w:drawing></mc:Choice><mc:Fallback><w:pict><v:textbox>${box}</v:textbox></w:pict></mc:Fallback></mc:AlternateContent></w:r>`)), 'Title ACME');
  assert.equal(await headerOf(block(`${run('Shown')}${run('Hidden', '<w:vanish/>')}<w:moveFrom w:id="1">${run('Moved')}</w:moveFrom>`)), 'Shown');
});

test('tabs, line breaks and hyphens in a footnote keep words apart', async () => {
  const note = `<w:footnotes ${NAMES}><w:footnote w:id="2">${block(`${run('a')}<w:r><w:tab/></w:r>${run('b')}<w:r><w:br/></w:r>${run('c')}<w:r><w:noBreakHyphen/></w:r>${run('d')}`)}</w:footnote></w:footnotes>`;
  assert.match((await opened(block('<w:r><w:footnoteReference w:id="2"/></w:r>'), '', { 'word/footnotes.xml': note })).html, /data-footnote="a b c-d"/);
});

const node = (value: string, type = 'paragraph'): DocNode => ({ type, ...(type === 'heading' ? { attrs: { level: 1 } } : {}), content: value ? [{ type: 'text', text: value }] : [] });

async function merged(source: Uint8Array, before: DocNode[], fresh: Uint8Array, after: DocNode[]) {
  const blocks = await stampDocBlocks(source, before);
  assert.ok(blocks);
  const zip = await JSZip.loadAsync(await mergeDocument(source, fresh, blocks, after));
  return { document: await zip.file('word/document.xml')!.async('string'), styles: await zip.file('word/styles.xml')!.async('string') };
}

const style = (id: string, name: string, extra = '', base = '') => `<w:style w:type="paragraph"${extra} w:styleId="${id}"><w:name w:val="${name}"/>${base && `<w:basedOn w:val="${base}"/>`}</w:style>`;
const bookmark = (id: number, name: string, content = '') => `<w:bookmarkStart w:id="${id}" w:name="${name}"/>${content}<w:bookmarkEnd w:id="${id}"/>`;

test('an edited heading uses the heading style of a Vietnamese Word file', async () => {
  const source = await word(block(run('One'), '<w:pStyle w:val="u1"/>') + block(run('Two')), style('Binhthng', 'Normal', ' w:default="1"') + style('u1', 'heading 1', '', 'Binhthng'));
  const fresh = await word(block(run('One more'), '<w:pStyle w:val="Heading1"/>') + block(run('Two')), style('Normal', 'Normal', ' w:default="1"') + style('Heading1', 'Heading 1', '', 'Normal'));
  const { document, styles } = await merged(source, [node('One', 'heading'), node('Two')], fresh, [node('One more', 'heading'), node('Two')]);
  assert.match(document, /<w:pStyle w:val="u1"\/><\/w:pPr><w:r><w:t[^>]*>One more/);
  assert.equal(styles.match(/w:default="1"/g)?.length, 1);
  assert.equal(styles.match(/w:val="heading 1"/gi)?.length, 1);
});

test('a style added by an edit never becomes a second default style', async () => {
  const source = await word(block(run('One')), style('Base', 'Base', ' w:default="1"'));
  const fresh = await word(block(run('Two'), '<w:pStyle w:val="Quote"/>'), style('Normal', 'Normal', ' w:default="1"') + style('Quote', 'Quote', '', 'Normal'));
  const { styles } = await merged(source, [node('One')], fresh, [node('Two')]);
  assert.match(styles, /w:styleId="Quote"/);
  assert.equal(styles.match(/w:default="1"/g)?.length, 1);
});

test('editing a heading keeps the target of its table of contents entry', async () => {
  const source = await word(block(`<w:hyperlink w:anchor="_Toc1">${run('Contents')}</w:hyperlink>`) + block(field(code('REF _Ref2 \\h'), run('Figure 1'))) + block(bookmark(1, '_Toc1', run('First heading'))) + block(`${bookmark(2, '_Ref2', run('Figure 1'))}${run(': old name')}`));
  const fresh = await word(block(run('Contents')) + block(run('Figure 1')) + block(run('First heading!')) + block(run('Figure 1') + run(': new name')));
  const { document } = await merged(source, ['Contents', 'Figure 1', 'First heading', 'Figure 1: old name'].map((value) => node(value)), fresh, ['Contents', 'Figure 1', 'First heading!', 'Figure 1: new name'].map((value) => node(value)));
  assert.match(document, /<w:bookmarkStart w:id="(\d+)" w:name="_Toc1"\/><w:r><w:t[^>]*>First heading!<\/w:t><\/w:r><w:bookmarkEnd w:id="\1"\/>/);
  assert.match(document, /<w:bookmarkStart w:id="(\d+)" w:name="_Ref2"\/><w:r><w:t[^>]*>Figure 1<\/w:t><\/w:r><w:bookmarkEnd w:id="\1"\/><w:r><w:t[^>]*>: new name/);
});

test('added blocks do not reuse bookmark or drawing numbers of the file', async () => {
  const picture = '<w:r><w:drawing><wp:docPr id="1" name="p"/></w:drawing></w:r>';
  const source = await word(block(bookmark(1, 'one') + picture + run('One')));
  const fresh = await word(block(run('One')) + block(bookmark(1, 'two') + picture + run('Two')));
  const { document } = await merged(source, [node('One')], fresh, [node('One'), node('Two')]);
  for (const pattern of [/<w:bookmarkStart\b[^>]*w:id="(\d+)"/g, /<w:bookmarkEnd\b[^>]*w:id="(\d+)"/g, /<wp:docPr id="(\d+)"/g]) {
    const ids = [...document.matchAll(pattern)].map((match) => match[1]);
    assert.equal(ids.length, 2);
    assert.equal(new Set(ids).size, 2);
  }
});

test('removing one line of a field that spans paragraphs leaves balanced field marks', async () => {
  const lines = [mark('begin') + code('TOC') + mark('separate') + run('One'), run('Two'), run('Three') + mark('end'), run('Body')].map((line) => block(line));
  const texts = ['One', 'Two', 'Three', 'Body'];
  for (const [removed, begins] of [[2, 1], [0, 0]]) {
    const left = texts.filter((_, index) => index !== removed);
    const { document } = await merged(await word(lines.join('')), texts.map((value) => node(value)), await word(left.map((value) => block(run(value))).join('')), left.map((value) => node(value)));
    for (const type of ['begin', 'separate', 'end']) assert.equal(document.split(`w:fldCharType="${type}"`).length - 1, begins, `${type} without line ${removed}`);
    assert.ok(!begins || document.indexOf('"end"') < document.indexOf('Body'));
  }
});

test('a section break goes to the paragraph itself and not into its text box', () => {
  const box = '<w:r><w:txbxContent><w:p><w:pPr><w:jc w:val="left"/></w:pPr></w:p><w:p><w:pPr/></w:p></w:txbxContent></w:r>';
  assert.equal(withSectionBreak(`<w:p>${box}</w:p>`, '<w:sectPr/>'), `<w:p><w:pPr><w:sectPr/></w:pPr>${box}</w:p>`);
});

test('a macro workbook with printer settings declares its macro part correctly', async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('A').getCell('A1').value = 'x';
  const zip = await JSZip.loadAsync(await workbook.xlsx.writeBuffer());
  const sheet = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  zip.file('xl/worksheets/sheet1.xml', sheet.replace('</worksheet>', '<pageSetup orientation="portrait" r:id="rId1"/></worksheet>'));
  zip.file('xl/worksheets/_rels/sheet1.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/printerSettings" Target="../printerSettings/printerSettings1.bin"/></Relationships>`);
  zip.file('xl/printerSettings/printerSettings1.bin', new Uint8Array([1, 2]));
  const printer = 'application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings';
  zip.file('[Content_Types].xml', (await zip.file('[Content_Types].xml')!.async('string')).replace(/(<Types[^>]*>)/, `$1<Default Extension="bin" ContentType="${printer}"/>`));
  const data = await readSpreadsheet(await zip.generateAsync({ type: 'arraybuffer' }), 'a.xlsx');
  const saved = await JSZip.loadAsync(await writeWorkbookXlsx(data, { macroEnabled: true }));
  const types = await saved.file('[Content_Types].xml')!.async('string');
  assert.ok(saved.file('xl/printerSettings/printerSettings1.bin'));
  assert.match(types, /<Default Extension="bin" ContentType="[^"]*printerSettings"\/>/);
  assert.match(types, /<Override PartName="\/xl\/vbaProject\.bin" ContentType="application\/vnd\.ms-office\.vbaProject"\/>/);
});

const text = (value: string, ...marks: string[]): JSONContent => ({ type: 'text', text: value, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });

test('LaTeX keeps repeated hyphens, quotes and angle brackets as typed', async () => {
  const json = { type: 'doc', content: [paragraph(text('a--b---c')), paragraph(text('git -', 'textStyle'), text('-all')), paragraph(text("x << y >> 'z''", 'code')), { type: 'codeBlock', content: [text('i--; a << b')] }, { type: 'equation', attrs: { latex: 'a--b' } }] };
  const tex = await (await exportLatex(json, basePage(), 'v1--v2')).blob.text();
  for (const expected of ['a-{}-b-{}-{}-c', 'git -{}-all', "\\texttt{x <{}< y >{}> 'z'{}'}", '\\begin{verbatim}\ni--; a << b\n', '$a--b$', '\\title{v1-{}-v2}']) assert.ok(tex.includes(expected), expected);
});

test('a table row taller than a page never prints into the page margins', () => {
  const words = (count: number, mark: string) => Array.from({ length: count }, (_, index) => `${mark}${index}`);
  const cell = (...content: JSONContent[]): JSONContent => ({ type: 'tableCell', attrs: { colspan: 1, rowspan: 1 }, content });
  const heading: JSONContent = { type: 'heading', attrs: { level: 2 }, content: [text('Title')] };
  for (const [left, right, lead] of [[900, 700, 0], [1500, 900, 7], [2400, 1900, 30], [700, 1600, 12]]) {
    const [first, second, above] = [words(left, 'a'), words(right, 'b'), words(lead, 'p')];
    const json = { type: 'doc', content: [...above.map((word) => paragraph(text(word))), { type: 'table', content: [{ type: 'tableRow', content: [cell(heading, paragraph(text(first.join(' ')))), cell(paragraph(text(second.join(' '))))] }] }] };
    const pages = [...layoutConversionPages(json, { measure: (value, style) => value.length * style.size * 0.5, imageSize: () => ({ width: 1, height: 1 }), pageHeight: CONTENT_HEIGHT })]
      .map((ops) => ops.filter((op): op is Extract<LayoutOp, { kind: 'text' }> => op.kind === 'text'));
    for (const op of pages.flat()) assert.ok(op.y + op.style.size * 0.3 <= PAGE_HEIGHT - PAGE_MARGIN + 0.02 && op.y - op.style.size >= PAGE_MARGIN - 0.02, `${op.text} at ${op.y}`);
    for (const page of pages.slice(0, -1)) assert.ok(Math.max(...page.map((op) => op.y)) > PAGE_HEIGHT * 0.7);
    assert.deepEqual(pages.flat().flatMap((op) => op.text.split(' ')).filter(Boolean).sort(), ['Title', ...first, ...second, ...above].sort());
  }
});
