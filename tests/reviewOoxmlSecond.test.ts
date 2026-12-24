import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import type { JSONContent } from '@tiptap/core';
import JSZip from 'jszip';
import { exportDocx } from '../src/lib/docxConvert.ts';
import { exportLatex } from '../src/lib/docOtherFormats.ts';
import { importDocxFull } from '../src/lib/docxImport.ts';
import { basePage } from '../src/lib/storage.ts';
import type { WorkbookData } from '../src/lib/sheetTypes.ts';
import { buildPptxFile } from '../src/lib/pptxExport.ts';
import { importFromPptx } from '../src/lib/pptxImport.ts';
import type { PresentationData } from '../src/lib/slideTypes.ts';
import { readSpreadsheet, writeWorkbookXlsx } from '../src/lib/xlsxCodec.ts';

const proto = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
const { getAttribute, getAttributeNS } = proto;
Object.defineProperty(proto, 'children', { get() { return Array.from(this.childNodes as Node[]).filter((node) => node.nodeType === 1); }, configurable: true });
Object.defineProperty(proto, 'parentElement', { get() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }, configurable: true });
proto.getAttribute = function (this: Element, name: string) { return this.hasAttribute(name) ? getAttribute.call(this, name) : null; };
proto.getAttributeNS = function (this: Element, space: string, name: string) { return this.hasAttributeNS(space, name) ? getAttributeNS.call(this, space, name) : null; };
Object.assign(globalThis, { DOMParser, XMLSerializer });

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NAMES = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:v="urn:schemas-microsoft-com:vml"`;
const run = (value: string, properties = '') => `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ''}<w:t xml:space="preserve">${value}</w:t></w:r>`;
const block = (content: string, properties = '') => `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}${content}</w:p>`;

async function word(body: string, styles = '', parts: Record<string, string> = {}, section = '') {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
  zip.file('word/document.xml', `<w:document ${NAMES}><w:body>${body}<w:sectPr>${section}<w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`);
  zip.file('word/styles.xml', `<w:styles ${NAMES}>${styles}</w:styles>`);
  for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
  return zip.generateAsync({ type: 'uint8array' });
}

const opened = async (...parts: Parameters<typeof word>) => importDocxFull((await word(...parts)).slice().buffer as ArrayBuffer);
const text = (value: string): JSONContent => ({ type: 'text', text: value });
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });
const written = async (...content: JSONContent[]) => JSZip.loadAsync(await (await exportDocx({ type: 'doc', content }, basePage(), 'T')).arrayBuffer());
const relationships = (...items: string[]) => ({ 'word/_rels/document.xml.rels': `<Relationships xmlns="${RELS}">${items.join('')}</Relationships>` });

const listDefinition = (left: number, hanging: number) => `<w:numbering ${NAMES}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="${left}" w:hanging="${hanging}"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;

test('a list item keeps its own indent when the list itself uses a custom indent', async () => {
  const item = (left: number, hanging: number) => block(run('a'), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:ind w:left="${left}" w:hanging="${hanging}"/>`);
  assert.equal((await opened(item(1080, 540), '', { 'word/numbering.xml': listDefinition(1080, 540) })).html, '<ol><li><p data-indent="1.5" style="margin-left: 72px; text-indent: -36px">a</p></li></ol>');
  assert.equal((await opened(item(720, 360), '', { 'word/numbering.xml': listDefinition(720, 360) })).html, '<ol><li><p>a</p></li></ol>');
});

const picture = (reference: string) => `<w:r><w:drawing><wp:inline><wp:extent cx="1905000" cy="952500"/><wp:docPr id="1" name="p" descr="Logo &amp; tên"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip ${reference}/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

test('a picture that is only linked shows its description and stays linked when saved', async () => {
  const fetched: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => { if (!String(url).startsWith('data:')) fetched.push(String(url)); return original(url); }) as typeof fetch;
  try {
    for (const target of ['https://example.com/a%20b.png?x=1&amp;y=2', 'file:///C:\\Anh\\tên.png']) {
      const { html } = await opened(block(picture('r:link="rId7"')), '', relationships(`<Relationship Id="rId7" Type="${REL}/image" Target="${target}" TargetMode="External"/>`));
      const src = /<img src="(data:image\/svg\+xml[^"]*)" alt="Logo &amp; tên" style="width: 200px">/.exec(html)?.[1];
      assert.ok(src, html);
      assert.match(decodeURIComponent(src), /<text[^>]*>Logo &amp; tên<\/text>/);
      const zip = await written({ type: 'image', attrs: { src, alt: 'Logo & tên', width: 200 } }, paragraph({ type: 'image', attrs: { src: 'data:image/png;base64,AAAA', linkedPicture: 'https://example.com/z.png', width: 10, height: 10 } }));
      const document = await zip.file('word/document.xml')!.async('string');
      const links = await zip.file('word/_rels/document.xml.rels')!.async('string');
      const id = /<a:blip r:link="([^"]+)"/.exec(document)?.[1];
      assert.ok(id && !document.includes('r:embed='), document);
      assert.ok(links.includes(`<Relationship Id="${id}" Type="${REL}/image" Target="${target}" TargetMode="External"/>`), links);
      assert.match(document, /<wp:extent cx="1905000" cy="952500"\/>/);
      assert.match(links, /example\.com\/z\.png" TargetMode="External"/);
      assert.equal(zip.file(/^word\/media\//).filter((file) => !file.dir).length, 0);
    }
    assert.deepEqual(fetched, []);
  } finally { globalThis.fetch = original; }
});

const SHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
type SheetParts = { rows: string; before?: string; after?: string; links?: string };

async function workbook(sheet: SheetParts, strings: string[] = []) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>');
  zip.file('_rels/.rels', `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file('xl/workbook.xml', `<workbook xmlns="${SHEET}" xmlns:r="${REL}"><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`);
  zip.file('xl/styles.xml', `<styleSheet xmlns="${SHEET}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="2" borderId="0" applyFill="1"/></cellXfs></styleSheet>`);
  zip.file('xl/sharedStrings.xml', `<sst xmlns="${SHEET}">${strings.map((item) => `<si>${item}</si>`).join('')}</sst>`);
  zip.file('xl/worksheets/sheet1.xml', `<worksheet xmlns="${SHEET}" xmlns:r="${REL}">${sheet.before ?? ''}<sheetData>${sheet.rows}</sheetData>${sheet.after ?? ''}</worksheet>`);
  if (sheet.links) zip.file('xl/worksheets/_rels/sheet1.xml.rels', `<Relationships xmlns="${RELS}">${sheet.links}</Relationships>`);
  return (await zip.generateAsync({ type: 'uint8array' })).slice().buffer as ArrayBuffer;
}

const sheetXml = async (buffer: ArrayBuffer) => (await JSZip.loadAsync(buffer)).file('xl/worksheets/sheet1.xml')!.async('string');
const cellsOf = (data: WorkbookData) => data.sheets[data.sheetOrder[0]].cellData;

test('cells that carry a hyperlink keep their numbers, dates, formulas and formatted text', async () => {
  const cells = ['<c r="A1"><v>42.5</v></c>', '<c r="B1" s="1"><v>45000</v></c>', '<c r="C1"><f>A1*2</f><v>85</v></c>', '<c r="D1" t="b"><v>1</v></c>', '<c r="E1" t="s"><v>0</v></c>', '<c r="F1" t="e"><v>#N/A</v></c>'];
  const refs = ['A1', 'B1', 'C1', 'D1', 'E1', 'F1'];
  const data = await readSpreadsheet(await workbook({
    rows: `<row r="1">${cells.join('')}</row>`,
    after: `<hyperlinks>${refs.map((ref, index) => `<hyperlink ref="${ref}" r:id="r${index}"/>`).join('')}</hyperlinks>`,
    links: refs.map((_, index) => `<Relationship Id="r${index}" Type="${REL}/hyperlink" Target="https://example.com/${index}" TargetMode="External"/>`).join(''),
  }, ['<r><t>ri</t></r><r><rPr><b/></rPr><t>ch</t></r>']), 'a.xlsx');
  const check = (book: WorkbookData) => {
    const row = cellsOf(book)[0];
    assert.deepEqual([0, 1, 2, 3, 4, 5].map((column) => row[column].v), [42.5, 45000, 85, 1, 'rich', '#N/A']);
    assert.equal(row[2].f, '=A1*2');
    assert.equal(row[4].p?.body?.textRuns?.length, 2);
  };
  check(data);
  const saved = await writeWorkbookXlsx(data);
  assert.equal((await sheetXml(saved)).match(/<hyperlink\b/g)?.length, 6);
  check(await readSpreadsheet(saved, 'b.xlsx'));
});

test('dates stored in ISO form open as the right day', async () => {
  const data = await readSpreadsheet(await workbook({ rows: '<row r="1"><c r="A1" t="d" s="1"><v>2024-05-06T12:00:00</v></c><c r="B1" t="d" s="1"><v>2024-05-06</v></c></row>' }), 'a.xlsx');
  assert.deepEqual([cellsOf(data)[0][0].v, cellsOf(data)[0][1].v], [45418.5, 45418]);
});

test('results of a what-if data table open as their values', async () => {
  const data = await readSpreadsheet(await workbook({ rows: '<row r="1"><c r="A1"><f t="dataTable" ref="A1:A2" dt2D="0" dtr="0" r1="C1"/><v>7</v></c></row>' }), 'a.xlsx');
  assert.equal(cellsOf(data)[0][0].v, 7);
});

test('whole-column and whole-row formats and sheet view options survive saving', async () => {
  const source = await workbook({
    before: '<sheetPr><outlinePr summaryBelow="0"/><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showRowColHeaders="0" showZeros="0" rightToLeft="1" workbookViewId="0"/></sheetViews><cols><col min="1" max="1" width="20" customWidth="1" style="2"/><col min="2" max="2" width="20" customWidth="1" style="3"/></cols>',
    rows: '<row r="1" s="2" customFormat="1"><c r="A1" s="2"><v>1</v></c><c r="B1"><v>2</v></c></row><row r="3"><c r="A3" s="2"><v>1</v></c><c r="B3" s="3"/></row>',
  });
  const data = await readSpreadsheet(source, 'a.xlsx');
  const xml = await sheetXml(await writeWorkbookXlsx(data));
  assert.match(xml, /<sheetPr><outlinePr summaryBelow="0"\/><pageSetUpPr fitToPage="1"\/><\/sheetPr>/);
  assert.match(xml, /<sheetView\b(?=[^>]*showRowColHeaders="0")(?=[^>]*showZeros="0")(?=[^>]*rightToLeft="1")/);
  assert.equal(xml.match(/<col\b[^>]*\bstyle="\d+"/g)?.length, 2);
  assert.match(xml, /<row r="1"[^>]*customFormat="1"/);
  delete cellsOf(data)[2][1];
  delete data.sheets[data.sheetOrder[0]].columnData[1].s;
  assert.equal((await sheetXml(await writeWorkbookXlsx(data))).match(/<col\b[^>]*\bstyle="\d+"/g)?.length, 1);
});

const FORBIDDEN = 'a\u0001b\u000b\uffffc';
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const presentation = (slide: Record<string, unknown>) => ({
  title: 'T', aspectRatio: '16:9', slides: [{ id: 's1', layout: 'blank', background: { type: 'solid', value: '#ffffff' }, elements: [], ...slide }],
}) as unknown as PresentationData;
const shape = (extra: Record<string, unknown>) => ({ id: 'e1', type: 'shape', shapeType: 'rectangle', x: 10, y: 10, width: 20, height: 20, zIndex: 10, ...extra });
const reopened = async (bytes: Uint8Array) => (await importFromPptx(bytes.slice().buffer as ArrayBuffer, 'x')).slides[0];

async function slidePart(change: (xml: string) => string, relationship = '') {
  const zip = await JSZip.loadAsync(await buildPptxFile(presentation({ elements: [shape({ text: 'A' }), { ...shape({ id: 'e2', type: 'image', src: PIXEL, altText: 'Con mèo' }), shapeType: undefined }] })));
  const [slide, rels] = ['ppt/slides/slide1.xml', 'ppt/slides/_rels/slide1.xml.rels'];
  zip.file(slide, change(await zip.file(slide)!.async('string')));
  zip.file(rels, (await zip.file(rels)!.async('string')).replace('</Relationships>', `${relationship}</Relationships>`));
  return zip.generateAsync({ type: 'uint8array' });
}

test('characters that XML forbids never reach the saved Word, Excel or PowerPoint file', async () => {
  const page = { ...basePage(), header: FORBIDDEN, footer: FORBIDDEN };
  const word = await JSZip.loadAsync(await (await exportDocx({ type: 'doc', content: [paragraph(text(FORBIDDEN))] }, page, FORBIDDEN)).arrayBuffer());
  const sheet = { id: 's', name: 'S', rowCount: 5, columnCount: 5, cellData: { 0: { 0: { v: FORBIDDEN, t: 1 }, 1: { p: { body: { dataStream: `${FORBIDDEN}\r\n`, textRuns: [{ st: 0, ed: 1, ts: { bl: 1 } }] } } } } } };
  const book = await JSZip.loadAsync(await writeWorkbookXlsx({ id: 'w', name: 'w', sheetOrder: ['s'], styles: {}, sheets: { s: sheet } } as unknown as WorkbookData));
  const deck = await JSZip.loadAsync(await buildPptxFile(presentation({ notes: FORBIDDEN, elements: [shape({ text: FORBIDDEN })] })));
  for (const zip of [word, book, deck]) {
    const parts = await Promise.all(zip.file(/\.(?:xml|rels)$/).map((part) => part.async('string')));
    assert.ok(parts.some((xml) => xml.includes('abc')));
    for (const xml of parts) assert.doesNotMatch(xml, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/);
  }
});

test('a slide picture that is only linked shows its description and stays linked when saved', async () => {
  const target = 'https://example.com/a.png?b=1&amp;c=2';
  const slide = await reopened(await slidePart((xml) => xml.replace(/<a:blip r:embed="[^"]*"/, '<a:blip r:link="rId77"'), `<Relationship Id="rId77" Type="${REL}/image" Target="${target}" TargetMode="External"/>`));
  const picture = slide.elements.find((item) => item.type === 'image');
  assert.match(decodeURIComponent(picture?.src ?? ''), /Con mèo/);
  const saved = await JSZip.loadAsync(await buildPptxFile(presentation({ elements: slide.elements })));
  const id = /<a:blip r:link="([^"]+)"/.exec(await saved.file('ppt/slides/slide1.xml')!.async('string'))?.[1];
  const rels = await saved.file('ppt/slides/_rels/slide1.xml.rels')!.async('string');
  assert.ok(rels.includes(`<Relationship Id="${id}" Type="${REL}/image" Target="${target}" TargetMode="External"/>`));
  assert.equal(saved.file(/^ppt\/media\/./).length, 0);
});

test('slide rotation keeps its fraction of a degree', async () => {
  const slide = await reopened(await buildPptxFile(presentation({ elements: [shape({ rotation: 33.4 }), shape({ id: 'e2', rotation: -10.5 })] })));
  assert.deepEqual(slide.elements.map((item) => item.rotation), [33.4, 349.5]);
});

test('slide flags written as true or false are understood', async () => {
  const slide = await reopened(await slidePart((xml) => xml.replace('<p:sld ', '<p:sld show="false" ')));
  assert.equal(slide.hidden, true);
});

test('each line of the speaker notes is its own paragraph', async () => {
  const notes = 'một\nhai <&>\n\nba';
  const bytes = await buildPptxFile(presentation({ notes }));
  const xml = await (await JSZip.loadAsync(bytes)).file('ppt/notesSlides/notesSlide1.xml')!.async('string');
  assert.doesNotMatch(xml, /<a:t>[^<]*[\r\n]/);
  assert.equal((await reopened(bytes)).notes, notes);
});

test('LaTeX keeps a star after a line break and code that mentions the end of a code block', async () => {
  const { blob } = await exportLatex({ type: 'doc', content: [paragraph(text('a'), { type: 'hardBreak' }, text('*b')), { type: 'codeBlock', content: [text('x\\end{verbatim}y')] }] }, basePage(), 'T');
  const tex = await blob.text();
  assert.ok(tex.includes('a\\\\\n{}*b'));
  assert.ok(tex.includes('\\texttt{x\\textbackslash{}end\\{verbatim\\}y}'));
  assert.doesNotMatch(tex, /\\begin\{verbatim\}/);
});
