import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import type { JSONContent } from '@tiptap/core';
import JSZip from 'jszip';
import { exportDocx } from '../src/lib/docxConvert.ts';
import { importDocxFull } from '../src/lib/docxImport.ts';
import { buildPptxFile } from '../src/lib/pptxExport.ts';
import { importFromPptx } from '../src/lib/pptxImport.ts';
import { applyPatch } from '../src/lib/slideArrange.ts';
import { textMarkup } from '../src/lib/slideHtmlElements.ts';
import { buildPptxKeepingSource, presentationStamp } from '../src/lib/sourceExport.ts';
import { saveSourceFile } from '../src/lib/sourceFiles.ts';
import type { PresentationData, SlideElement } from '../src/lib/slideTypes.ts';
import { basePage } from '../src/lib/storage.ts';
import type { WorkbookData } from '../src/lib/sheetTypes.ts';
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
const SLIDE = 'ppt/slides/slide1.xml';
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const presentation = (slide: Record<string, unknown>) => ({
  title: 'T', aspectRatio: '16:9', slides: [{ id: 's1', layout: 'blank', background: { type: 'solid', value: '#ffffff' }, elements: [], ...slide }],
}) as unknown as PresentationData;
const shape = (extra: Record<string, unknown>) => ({ id: 'e1', type: 'shape', shapeType: 'rectangle', x: 10, y: 10, width: 20, height: 20, zIndex: 10, ...extra });
const opened = async (bytes: Uint8Array) => importFromPptx(bytes.slice().buffer as ArrayBuffer, 'x');
const part = async (bytes: Uint8Array, path = SLIDE) => (await JSZip.loadAsync(bytes)).file(path)!.async('string');
const frame = (x: number, y: number, cx: number, cy: number, extra = '') => `<a:xfrm${extra}><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;
const box = (id: number, body: string, geometry = frame(914400, 914400, 3048000, 914400)) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="S${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${geometry}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${body}</p:txBody></p:sp>`;
const run = (value: string, attributes = '') => `<a:r><a:rPr lang="en-US"${attributes}/><a:t>${value}</a:t></a:r>`;
const line = (...runs: string[]) => `<a:p>${runs.join('')}</a:p>`;

async function deck(shapes: string, parts: Record<string, string | Uint8Array> = {}, relationships = '', change = (xml: string) => xml) {
  const zip = await JSZip.loadAsync(await buildPptxFile(presentation({})));
  zip.file(SLIDE, change((await zip.file(SLIDE)!.async('string')).replace('</p:spTree>', () => `${shapes}</p:spTree>`)));
  const rels = 'ppt/slides/_rels/slide1.xml.rels';
  zip.file(rels, (await zip.file(rels)!.async('string')).replace('</Relationships>', () => `${relationships}</Relationships>`));
  for (const [path, content] of Object.entries(parts)) zip.file(path, content);
  return zip.generateAsync({ type: 'uint8array' });
}

test('superscript, subscript and capitals survive on a slide that is edited', async () => {
  const source = await deck(box(5, line(run('H'), run('2', ' baseline="-25000"'), run('O và x'), run('2', ' baseline="30000"'), run(' tên', ' cap="all"'), run(' nhỏ', ' cap="small"'))) + box(6, line(run('tiêu đề', ' cap="all"'))));
  const slide = (await opened(source)).slides[0];
  const [first, second] = slide.elements;
  assert.equal(first.text, 'H2O và x2 tên nhỏ');
  assert.deepEqual(first.textMarks, [{ start: 1, text: '2', baseline: -25 }, { start: 8, text: '2', baseline: 30 }, { start: 9, text: ' tên', caps: 'all' }, { start: 13, text: ' nhỏ', caps: 'small' }]);
  assert.equal(second.textCaps, 'all');
  assert.equal(second.textMarks, undefined);
  const [edited] = applyPatch([first], { [first.id]: { text: `Nước ${first.text}` } });
  assert.deepEqual(edited.textMarks?.map((mark) => mark.start), [6, 13, 14, 18]);
  const bytes = await buildPptxFile(presentation({ elements: [edited, second] }));
  const xml = await part(bytes);
  assert.match(xml, /<a:rPr(?=[^>]*lang="en-US")(?=[^>]*baseline="-25000")[^>]*>(?:(?!<\/a:r>).)*<a:t>2</);
  assert.match(xml, /baseline="30000"/);
  assert.match(xml, /cap="small"/);
  assert.doesNotMatch(xml, /x-caps|x-equation/);
  const again = (await opened(bytes)).slides[0].elements;
  assert.deepEqual(again[0].textMarks, edited.textMarks);
  assert.equal(again[1].textCaps, 'all');
  assert.match(textMarkup(edited, 0, []), /<span style="[^"]*vertical-align:[^"]*">2<\/span>/);
});

test('capitals and raised text set by the layout can be switched off by the slide text', async () => {
  const body = `<a:p><a:pPr><a:defRPr cap="all" baseline="30000"/></a:pPr>${run('a')}${run('b', ' cap="none" baseline="0"')}</a:p>`;
  const [element] = (await opened(await deck(box(5, body)))).slides[0].elements;
  assert.deepEqual(element.textMarks, [{ start: 0, text: 'a', baseline: 30, caps: 'all' }]);
});

test('a saved slide without the new text fields opens and saves as before', async () => {
  const plain = shape({ type: 'text', text: 'a2', textMarks: [{ start: 1, text: 'x', baseline: 30 }, null, { start: 'a' }] });
  const xml = await part(await buildPptxFile(presentation({ elements: [plain] })));
  assert.match(xml, /<a:t>a2<\/a:t>/);
  assert.doesNotMatch(xml, /baseline=/);
});

const MATH = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
const FRACTION = '<m:f><m:num><m:r><a:rPr lang="en-US"><a:latin typeface="Cambria Math"/></a:rPr><m:t>a&lt;1</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>';
const equation = `<a14:m xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"><m:oMath ${MATH}>${FRACTION}</m:oMath></a14:m>`;
const alternate = (choice: string, fallback = '') => `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" Requires="a14">${choice}</mc:Choice>${fallback}</mc:AlternateContent>`;

test('an equation without a fallback picture is shown as text and stays an equation when saved', async () => {
  for (const source of [alternate(box(5, line(run('Tỉ lệ '), equation))), alternate(box(5, line(run('Tỉ lệ '), equation)), `<mc:Fallback>${box(5, line(run('Không hỗ trợ')))}</mc:Fallback>`)]) {
    const slide = (await opened(await deck(source))).slides[0];
    assert.equal(slide.elements.length, 1);
    assert.equal(slide.elements[0].text, 'Tỉ lệ (a<1)/b');
    const xml = await part(await buildPptxFile(presentation({ elements: slide.elements })));
    assert.match(xml, /<mc:Choice\b[^>]*Requires="a14"[^>]*><p:sp>/);
    assert.ok(xml.includes(FRACTION), xml);
    assert.match(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/.exec(xml)![0], /<a:t>\(a&lt;1\)\/b<\/a:t>/);
    assert.ok(new DOMParser().parseFromString(xml, 'application/xml'));
    assert.equal((await opened(await buildPptxFile(presentation({ elements: slide.elements })))).slides[0].elements[0].text, 'Tỉ lệ (a<1)/b');
    const [edited] = applyPatch(slide.elements, { [slide.elements[0].id]: { text: 'Tỉ lệ (a<2)/b' } });
    assert.doesNotMatch(await part(await buildPptxFile(presentation({ elements: [edited] }))), /oMath/);
  }
});

test('an equation shown as its fallback picture stays an equation when saved', async () => {
  const picture = box(5, line(run(' ')), `${frame(914400, 914400, 3048000, 914400)}`).replace('</a:prstGeom>', '</a:prstGeom><a:blipFill><a:blip r:embed="rId90"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>');
  const bytes = await deck(alternate(box(5, line(equation)), `<mc:Fallback>${picture}</mc:Fallback>`), { 'ppt/media/eq.png': Buffer.from(PIXEL.split(',')[1], 'base64') }, `<Relationship Id="rId90" Type="${REL}/image" Target="../media/eq.png"/>`);
  const slide = (await opened(bytes)).slides[0];
  assert.deepEqual(slide.elements.map((item) => item.type), ['image']);
  const saved = await buildPptxFile(presentation({ elements: slide.elements }));
  const xml = await part(saved);
  assert.ok(xml.includes(FRACTION));
  assert.match(xml, /<mc:Fallback><p:pic>/);
  assert.deepEqual((await opened(saved)).slides[0].elements.map((item) => item.type), ['image']);
});

test('equation XML from a shared document cannot add anything but an equation to the saved slide', async () => {
  for (const bad of ['</a14:m></p:sp>', '<p:pic/>', '<m:oMath><p:pic/></m:oMath>', '<m:oMath r:id="x"><a:hlinkClick r:id="rId1"/><m:r><m:t>q</m:t></m:r></m:oMath>']) {
    const xml = await part(await buildPptxFile(presentation({ elements: [shape({ type: 'text', text: 'q', textMarks: [{ start: 0, text: 'q', equation: bad }] })] })));
    assert.doesNotMatch(xml, /<p:pic|hlinkClick|r:id="x"/);
    assert.equal(new DOMParser({ onError: (level: string, message: string) => { throw new Error(`${level} ${message}`); } } as never).parseFromString(xml, 'application/xml').documentElement?.localName, 'sld');
  }
});

test('a child turned a quarter in an unevenly scaled group takes the scale of the side it lies along', async () => {
  const child = (rot: number) => box(6, line(run('x')), frame(1000000, 1000000, 2000000, 1000000, ` rot="${rot * 60000}"`));
  const group = (rot: number) => `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="5" name="G"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="8000000" cy="4000000"/><a:chOff x="0" y="0"/><a:chExt cx="4000000" cy="4000000"/></a:xfrm></p:grpSpPr>${child(rot)}</p:grpSp>`;
  const size = async (rot: number) => {
    const [item] = (await opened(await deck(group(rot)))).slides[0].elements;
    return [item.width, item.height, item.x + item.width / 2].map((value, index) => Math.round((value / 100) * (index === 1 ? 6858000 : 12192000) / 10000));
  };
  assert.deepEqual(await size(0), [400, 100, 400]);
  assert.deepEqual(await size(90), [200, 200, 400]);
  assert.deepEqual(await size(270), [200, 200, 400]);
  assert.deepEqual(await size(30), [400, 100, 400]);
  assert.deepEqual(await size(180), [400, 100, 400]);
});

const mediaPicture = (id: number, kind: 'video' | 'audio', trim = '') => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="m"><a:hlinkClick r:id="" action="ppaction://media"/></p:cNvPr><p:cNvPicPr/><p:nvPr><a:${kind}File r:link="r${kind}"/><p:extLst><p:ext uri="{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}"><p14:media xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" r:embed="r${kind}">${trim}</p14:media></p:ext></p:extLst></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="rPoster"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${frame(0, 0, 1000000, 1000000)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
const mediaNode = (kind: string, spid: number, attributes: string, repeat: string) => `<p:${kind}><p:cMediaNode ${attributes}><p:cTn id="${spid + 20}"${repeat} fill="hold" display="0"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl></p:cMediaNode></p:${kind}>`;
const mediaCall = (spid: number, node: string) => `<p:par><p:cTn id="${spid + 40}" presetID="1" presetClass="mediacall" presetSubtype="0" fill="hold" nodeType="${node}"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:cmd type="call" cmd="playFrom(0.0)"><p:cBhvr><p:cTn id="${spid + 60}" dur="1" fill="hold"/><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl></p:cBhvr></p:cmd></p:childTnLst></p:cTn></p:par>`;

test('video and audio keep how they play on a slide that is edited', async () => {
  const timing = `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq><p:cTn id="2" nodeType="mainSeq"><p:childTnLst>${mediaCall(5, 'clickEffect')}${mediaCall(6, 'afterEffect')}</p:childTnLst></p:cTn></p:seq>${mediaNode('video', 5, 'vol="80000"', ' repeatCount="indefinite"')}${mediaNode('audio', 6, 'vol="30000" numSld="999" showWhenStopped="0"', ' repeatCount="indefinite"')}</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`;
  const relations = [['rvideo', 'video', 'm.mp4'], ['raudio', 'audio', 'm.mp3'], ['rPoster', 'image', 'p.png']].map(([id, type, file]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="../media/${file}"/>`).join('');
  const source = await deck(mediaPicture(5, 'video', '<p14:trim st="1500" end="2500"/>') + mediaPicture(6, 'audio'), { 'ppt/media/m.mp4': 'v', 'ppt/media/m.mp3': 'a', 'ppt/media/p.png': Buffer.from(PIXEL.split(',')[1], 'base64') }, relations, (xml) => xml.replace('</p:sld>', () => `${timing}</p:sld>`));
  const check = (elements: SlideElement[]) => {
    const { url: _url, poster: _poster, ...video } = elements[0].videoData!;
    const { url: _audio, name: _name, ...audio } = elements[1].audioData!;
    assert.deepEqual(video, { loop: true, trimStart: 1.5, trimTail: 2.5 });
    assert.deepEqual(audio, { autoplay: true, loop: true, hideDuringShow: true, playAcrossSlides: true, volume: 0.3 });
  };
  const slide = (await opened(source)).slides[0];
  check(slide.elements);
  const withEffect = { ...shape({ id: 'fx', text: 'A', zIndex: 99 }), animations: [{ id: 'a', type: 'fade-in', category: 'entrance', duration: 1, delay: 0, trigger: 'on-click', order: 1 }] } as unknown as SlideElement;
  const saved = await buildPptxFile(presentation({ elements: [...slide.elements, withEffect] }));
  const again = (await opened(saved)).slides[0].elements;
  check(again);
  assert.equal(again[2].animations?.length, 1);
  const ids = [...(await part(saved)).matchAll(/<p:cTn id="(\d+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
});

test('custom shows of a presentation are listed and written back', async () => {
  const slides = ['a', 'b', 'c'].map((id) => ({ id, layout: 'blank', background: { type: 'solid', value: '#ffffff' }, elements: [], notes: '', transition: { type: 'none', duration: 0 } }));
  const source = { ...presentation({}), slides, customShows: [{ id: 'x', name: 'Bản <ngắn> & gọn', slideIds: ['c', 'a', 'missing'] }, { id: 'y', name: 'Trống', slideIds: ['missing'] }] } as unknown as PresentationData;
  const bytes = await buildPptxFile(source);
  const xml = await part(bytes, 'ppt/presentation.xml');
  assert.equal(xml.match(/<p:custShow /g)?.length, 1);
  assert.ok(xml.indexOf('<p:custShowLst>') > xml.indexOf('<p:notesSz'));
  assert.ok(xml.indexOf('<p:custShowLst>') < xml.indexOf('<p:defaultTextStyle>'));
  const read = await opened(bytes);
  assert.deepEqual(read.customShows?.map((show) => [show.name, show.slideIds.map((id) => read.slides.findIndex((slide) => slide.id === id))]), [['Bản <ngắn> & gọn', [2, 0]]]);
});

test('colours written as hue, saturation and light or as linear light are read', async () => {
  const filled = (color: string) => box(5, line(run('x'))).replace('</a:prstGeom>', `</a:prstGeom><a:solidFill>${color}</a:solidFill>`);
  const fill = async (color: string) => (await opened(await deck(filled(color)))).slides[0].elements[0].fill;
  assert.equal(await fill('<a:hslClr hue="14400000" sat="100000" lum="50000"/>'), '#0000FF');
  assert.equal(await fill('<a:scrgbClr r="50000" g="0" b="100000"/>'), '#BC00FF');
});

const SHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const XFS = '<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" quotePrefix="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" applyFont="1"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" applyFill="1"/></cellXfs>';

async function workbook(sheet: { rows: string; before?: string; after?: string; links?: string }) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>');
  zip.file('_rels/.rels', `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file('xl/workbook.xml', `<workbook xmlns="${SHEET}" xmlns:r="${REL}"><sheets><sheet name="Dữ liệu" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`);
  zip.file('xl/styles.xml', `<styleSheet xmlns="${SHEET}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>${XFS}</styleSheet>`);
  zip.file('xl/worksheets/sheet1.xml', `<worksheet xmlns="${SHEET}" xmlns:r="${REL}">${sheet.before ?? ''}<sheetData>${sheet.rows}</sheetData>${sheet.after ?? ''}</worksheet>`);
  if (sheet.links) zip.file('xl/worksheets/_rels/sheet1.xml.rels', `<Relationships xmlns="${RELS}">${sheet.links}</Relationships>`);
  return readSpreadsheet((await zip.generateAsync({ type: 'uint8array' })).slice().buffer as ArrayBuffer, 'a.xlsx');
}

const saved = async (data: WorkbookData) => {
  const buffer = await writeWorkbookXlsx(data);
  const zip = await JSZip.loadAsync(buffer);
  const read = async (path: string) => await zip.file(path)?.async('string') ?? '';
  return { data: await readSpreadsheet(buffer, 'b.xlsx'), xml: await read('xl/worksheets/sheet1.xml'), links: await read('xl/worksheets/_rels/sheet1.xml.rels'), styles: await read('xl/styles.xml') };
};
const first = (data: WorkbookData) => data.sheets[data.sheetOrder[0]];
const textCell = (ref: string, value: string, style = '') => `<c r="${ref}"${style} t="str"><v>${value}</v></c>`;
const insertRow = (data: WorkbookData, at: number) => {
  const sheet = first(data);
  const move = <T,>(lines: Record<number, T>) => Object.fromEntries(Object.entries(lines).map(([key, line]) => [Number(key) >= at ? Number(key) + 1 : Number(key), line]));
  sheet.cellData = move(sheet.cellData);
  sheet.rowData = move(sheet.rowData);
  sheet.rowCount += 1;
};
type LinkedBody = { customRanges?: { startIndex: number; endIndex: number; rangeType: number; properties: Record<string, string> }[] };
const linkOf = (data: WorkbookData, row: number, column: number) => (first(data).cellData[row]?.[column]?.p?.body as LinkedBody | undefined)?.customRanges?.[0]?.properties;

test('hyperlinks of a workbook are clickable, follow their cell, can be removed and are not doubled', async () => {
  const links = ['https://example.com/a?x=1&amp;y=2', 'javascript:alert(1)', 'mailto:a@example.com'].map((target, index) => `<Relationship Id="r${index}" Type="${REL}/hyperlink" Target="${target}" TargetMode="External"/>`).join('');
  const open = () => workbook({
    rows: `<row r="1">${textCell('A1', 'Trang')}${textCell('B1', 'Xấu')}${textCell('C1', 'Thư')}${textCell('D1', 'Nhảy')}<c r="E1"><v>5</v></c></row><row r="2"><c r="A2"><v>1</v></c></row>`,
    after: `<hyperlinks><hyperlink ref="A1" r:id="r0" tooltip="Mở &amp; xem"/><hyperlink ref="B1" r:id="r1"/><hyperlink ref="C1" r:id="r2"/><hyperlink ref="D1" location="'Dữ liệu'!A2" display="Nhảy"/><hyperlink ref="E1" r:id="r0"/></hyperlinks>`,
    links,
  });
  const data = await open();
  assert.deepEqual(linkOf(data, 0, 0), { url: 'https://example.com/a?x=1&y=2', tooltip: 'Mở & xem' });
  assert.equal(linkOf(data, 0, 1), undefined);
  assert.deepEqual(linkOf(data, 0, 2), { url: 'mailto:a@example.com' });
  assert.deepEqual(linkOf(data, 0, 3), { url: `#gid=${data.sheetOrder[0]}&range=A2` });
  assert.equal(first(data).cellData[0][4].p, undefined);
  const again = await saved(data);
  assert.equal(again.xml.match(/<hyperlink /g)?.length, 5);
  assert.equal(new Set([...again.xml.matchAll(/<hyperlink [^>]*ref="([^"]+)"/g)].map((match) => match[1])).size, 5);
  assert.equal(again.links.match(/example\.com\/a/g)?.length, 2);
  assert.match(again.xml, /tooltip="Mở &amp; xem"/);
  assert.match(again.xml, /<c r="A1"[^>]*t="s"/);
  assert.equal(first(again.data).cellData[0][0].v, 'Trang');
  assert.deepEqual(linkOf(again.data, 0, 0), linkOf(data, 0, 0));
  const moved = await open();
  delete first(moved).cellData[0][2].p;
  insertRow(moved, 0);
  const after = await saved(moved);
  assert.deepEqual([...after.xml.matchAll(/<hyperlink [^>]*ref="([^"]+)"/g)].map((match) => match[1]).sort(), ['A2', 'B2', 'D2', 'E2']);
  assert.ok(!after.links.includes('mailto:'));
});

test('a leading apostrophe, the scroll position and the selected cell stay in a saved workbook', async () => {
  const open = (view: string) => workbook({
    before: `<sheetViews><sheetView workbookViewId="0" topLeftCell="C40">${view}</sheetView></sheetViews>`,
    rows: `<row r="1">${textCell('A1', '=1+1', ' s="1"')}${textCell('B1', '=1+1')}</row><row r="60">${textCell('D60', 'x')}</row>`,
    after: '<hyperlinks><hyperlink ref="D60" location="none"/></hyperlinks>',
  });
  const plain = await open('<selection activeCell="D60" sqref="D60:E61"/>');
  const { xml, styles } = await saved(plain);
  const styleOf = (ref: string) => Number(new RegExp(`<c r="${ref}"[^>]*\\ss="(\\d+)"`).exec(xml)?.[1] ?? 0);
  const formats = [.../<cellXfs[\s\S]*<\/cellXfs>/.exec(styles)![0].matchAll(/<xf\b[^>]*>/g)].map((match) => match[0]);
  assert.match(formats[styleOf('A1')], /quotePrefix="1"/);
  assert.doesNotMatch(formats[styleOf('B1')], /quotePrefix/);
  assert.match(xml, /<sheetView[^>]*topLeftCell="C40"/);
  assert.match(xml, /<selection activeCell="D60" sqref="D60:E61"\/>/);
  insertRow(plain, 5);
  const moved = await saved(plain);
  assert.match(moved.xml, /<sheetView[^>]*topLeftCell="C41"/);
  assert.match(moved.xml, /<selection activeCell="D61" sqref="D61:E62"\/>/);
  const frozen = await saved(await open('<pane ySplit="1" topLeftCell="A30" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="D60" sqref="D60"/>'));
  assert.match(frozen.xml, /<pane [^>]*topLeftCell="A30"/);
  assert.match(frozen.xml, /<selection pane="bottomLeft" activeCell="D60" sqref="D60"\/>/);
  assert.equal(frozen.xml.match(/<selection /g)?.length, 1);
});

test('an array formula over several cells keeps its range', async () => {
  const rows = '<row r="1"><c r="A1"><v>1</v></c><c r="B1"><f t="array" ref="B1:B3">A1:A3*2</f><v>2</v></c></row><row r="2"><c r="A2"><v>2</v></c><c r="B2"><v>4</v></c></row><row r="3"><c r="A3"><v>3</v></c><c r="B3"><v>6</v></c></row>';
  assert.match((await saved(await workbook({ rows }))).xml, /<f t="array" ref="B1:B3">A1:A3\*2<\/f>/);
  const blocked = await workbook({ rows });
  (first(blocked).cellData[2] ??= {})[1] = { v: 'của tôi', t: 1 };
  const { xml } = await saved(blocked);
  assert.match(xml, /<f t="array" ref="B1">/);
  const moved = await workbook({ rows });
  insertRow(moved, 0);
  assert.match((await saved(moved)).xml, /<f t="array" ref="B2:B4">/);
});

test('the format of a whole column shows below the last used row and only where it applies', async () => {
  const data = await workbook({ before: '<cols><col min="2" max="2" width="12" style="3" customWidth="1"/></cols>', rows: '<row r="1"><c r="A1"><v>1</v></c><c r="B1" s="0"><v>2</v></c></row>' });
  const column = first(data).columnData[1] as { s?: { bg?: { rgb: string }; bl?: number } };
  assert.equal(column.s?.bg?.rgb, '#FFFF00');
  assert.equal(column.s?.bl, 1);
  assert.equal((first(data).columnData[0] as { s?: unknown } | undefined)?.s, undefined);
  const own = data.styles[first(data).cellData[0][1].s as string] as Record<string, unknown>;
  assert.deepEqual(own.bg, { rgb: '' });
  assert.equal(own.bl, 0);
  (first(data).cellData[8] ??= {})[1] = { v: 'mới', t: 1 };
  const again = await saved(data);
  assert.match(again.xml, /<col min="2"[^>]*style="[1-9]/);
  const styleOf = (row: number) => again.data.styles[first(again.data).cellData[row][1].s as string];
  assert.equal(styleOf(8).bg?.rgb, '#FFFF00');
  assert.equal(styleOf(8).bl, 1);
  assert.ok(!styleOf(0)?.bg?.rgb);
});

test('a what-if data table keeps its definition until one of its results is changed', async () => {
  const rows = '<row r="1"><c r="A1"><v>1</v></c><c r="B1"><f>A1*2</f><v>2</v></c></row><row r="2"><c r="A2"><v>5</v></c><c r="B2"><f t="dataTable" ref="B2:B3" dt2D="0" dtr="0" r1="A1"/><v>10</v></c></row><row r="3"><c r="A3"><v>6</v></c><c r="B3"><v>12</v></c></row>';
  const table = (xml: string) => /<c r="(B\d+)"[^>]*><f (t="dataTable"[^>]*)\/><v>10<\/v><\/c>/.exec(xml)?.slice(1);
  assert.deepEqual(table((await saved(await workbook({ rows }))).xml), ['B2', 't="dataTable" ref="B2:B3" dt2D="0" dtr="0" r1="A1"']);
  const moved = await workbook({ rows });
  insertRow(moved, 0);
  assert.deepEqual(table((await saved(moved)).xml), ['B3', 't="dataTable" ref="B3:B4" dt2D="0" dtr="0" r1="A2"']);
  const edited = await workbook({ rows });
  first(edited).cellData[2][1].v = 99;
  const { xml } = await saved(edited);
  assert.doesNotMatch(xml, /dataTable/);
  assert.match(xml, /<v>99<\/v>/);
});

const NAMES = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"`;

async function word(body: string, parts: Record<string, string> = {}) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
  zip.file('word/document.xml', `<w:document ${NAMES}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`);
  zip.file('word/styles.xml', `<w:styles ${NAMES}></w:styles>`);
  for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
  return (await importDocxFull((await zip.generateAsync({ type: 'uint8array' })).slice().buffer as ArrayBuffer)).html;
}
const wordFile = async (...content: JSONContent[]) => JSZip.loadAsync(await (await exportDocx({ type: 'doc', content }, basePage(), 'T')).arrayBuffer());
const listItem = (text: string, ...more: JSONContent[]): JSONContent => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }, ...more] });

test('an indent set on the list itself survives when the whole document is written again', async () => {
  const level = (index: number, format: string, left: number, hanging: number) => `<w:lvl w:ilvl="${index}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${format === 'bullet' ? '●' : `%${index + 1}.`}"/><w:pPr><w:ind w:left="${left}" w:hanging="${hanging}"/></w:pPr></w:lvl>`;
  const item = (depth: number) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${depth}"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>a</w:t></w:r></w:p>`;
  const html = await word(item(0) + item(1), { 'word/numbering.xml': `<w:numbering ${NAMES}><w:abstractNum w:abstractNumId="0">${level(0, 'decimal', 426, 284)}${level(1, 'bullet', 1440, 360)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>` });
  assert.equal(html, '<ol data-level-indent="426,-284"><li><p>a</p><ul><li><p>a</p></li></ul></li></ol>');
  const lists = [
    { type: 'orderedList', attrs: { levelIndent: '426,-284' }, content: [listItem('một', { type: 'bulletList', attrs: { levelIndent: '900,-300' }, content: [listItem('con')] })] },
    { type: 'orderedList', attrs: { levelIndent: '"><x', start: 3 }, content: [listItem('hai')] },
    { type: 'orderedList', attrs: { listStyle: 'multi-legal', levelIndent: '500,-500' }, content: [listItem('ba')] },
  ];
  const zip = await wordFile(...lists);
  const [numbering, document] = await Promise.all(['word/numbering.xml', 'word/document.xml'].map((path) => zip.file(path)!.async('string')));
  const levelOf = (index: number) => {
    const [, at, id] = [...document.matchAll(/<w:ilvl w:val="(\d)"\/><w:numId w:val="(\d+)"\/>/g)][index];
    const abstract = new RegExp(`<w:num w:numId="${id}"[^>]*><w:abstractNumId w:val="(\\d+)"`).exec(numbering)![1];
    const definition = new RegExp(`<w:abstractNum [^>]*w:abstractNumId="${abstract}"[\\s\\S]*?</w:abstractNum>`).exec(numbering)![0];
    return new RegExp(`<w:lvl w:ilvl="${at}"[\\s\\S]*?<w:ind ([^>]*)/>`).exec(definition)![1];
  };
  assert.deepEqual([0, 1, 2, 3].map(levelOf), ['w:left="426" w:hanging="284"', 'w:left="900" w:hanging="300"', 'w:left="720" w:hanging="360"', 'w:left="500" w:hanging="500"']);
});

test('a picture that is only linked inside a drawing group shows a placeholder and stays linked', async () => {
  const fetched: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => { fetched.push(String(url)); return original(url); }) as typeof fetch;
  try {
    const place = '<a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
    const group = `<wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/><a:chOff x="0" y="0"/><a:chExt cx="952500" cy="952500"/></a:xfrm></wpg:grpSpPr><wps:wsp><wps:cNvSpPr/><wps:spPr>${place}</wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>chữ</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp><pic:pic><pic:nvPicPr><pic:cNvPr id="2" name="p"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:link="rId7"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr>${place}</pic:spPr></pic:pic></wpg:wgp>`;
    const html = await word(`<w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><wp:docPr id="1" name="g"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup">${group}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`, {
      'word/_rels/document.xml.rels': `<Relationships xmlns="${RELS}"><Relationship Id="rId7" Type="${REL}/image" Target="https://example.com/logo.png" TargetMode="External"/></Relationships>`,
    });
    assert.match(decodeURIComponent(html.replace(/%(?![0-9A-F]{2})/g, '%25')), /logo\.png/);
    const encoded = /data-shape-group="true" data-word-shape="([^"]*)"/.exec(html)?.[1];
    assert.ok(encoded, html.slice(0, 400));
    const shapeData = encoded.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
    const zip = await wordFile({ type: 'shapeGroup', attrs: { wordShape: shapeData }, content: [] });
    const [document, links] = await Promise.all(['word/document.xml', 'word/_rels/document.xml.rels'].map((path) => zip.file(path)!.async('string')));
    const id = /<a:blip[^>]* r:link="([^"]+)"/.exec(document)?.[1];
    assert.ok(id, document);
    assert.ok(links.includes(`Id="${id}" Type="${REL}/image" Target="https://example.com/logo.png" TargetMode="External"`), links);
    assert.deepEqual(fetched, []);
  } finally { globalThis.fetch = original; }
});

test('a hyphen that does not break stays one in Word paragraphs that are edited', async () => {
  const html = await word('<w:p><w:r><w:t>TCVN</w:t><w:noBreakHyphen/><w:t>9386 a-b</w:t></w:r></w:p>');
  assert.equal(html, '<p>TCVN\u20119386 a-b</p>');
  const zip = await wordFile({ type: 'paragraph', content: [{ type: 'text', text: 'TCVN\u20119386 a-b & c' }, { type: 'text', text: '\u2011x', marks: [{ type: 'bold' }] }] });
  const document = await zip.file('word/document.xml')!.async('string');
  assert.match(document, /<w:t xml:space="preserve">TCVN<\/w:t><w:noBreakHyphen\/><w:t xml:space="preserve">9386 a-b &amp; c<\/w:t>/);
  assert.match(document, /<w:b\/>[\s\S]*?<\/w:rPr><w:noBreakHyphen\/><w:t xml:space="preserve">x<\/w:t>/);
  assert.doesNotMatch(document, /\u2011/);
});

test('conditional formats follow an inserted row when their formulas still read as in the file', async () => {
  const rows = Array.from({ length: 9 }, (_, index) => `<row r="${index + 1}"><c r="A${index + 1}"><v>${index}</v></c><c r="B${index + 1}"><v>${index}</v></c></row>`).join('');
  const rules = ['<conditionalFormatting sqref="A2:A9"><cfRule type="iconSet" priority="1"><iconSet iconSet="3Arrows"><cfvo type="percent" val="0"/><cfvo type="num" val="3"/><cfvo type="formula" val="$B$5"/></iconSet></cfRule></conditionalFormatting>', '<conditionalFormatting sqref="B2:B9"><cfRule type="aboveAverage" priority="2" aboveAverage="0" stdDev="1"/></conditionalFormatting>'];
  const data = await workbook({ rows, after: rules.join('') });
  insertRow(data, 3);
  const resource = (data.resources as { name: string; data: string }[]).find((item) => item.name === 'SHEET_CONDITIONAL_FORMATTING_PLUGIN')!;
  const formats = JSON.parse(resource.data) as Record<string, { ranges: { startRow: number; endRow: number }[] }[]>;
  const stretch = (by: number) => { for (const item of Object.values(formats).flat()) for (const range of item.ranges) range.endRow += by; resource.data = JSON.stringify(formats); };
  stretch(1);
  const { xml } = await saved(data);
  assert.match(xml, /<conditionalFormatting sqref="A2:A10"><cfRule type="iconSet"[^>]*>[\s\S]*?val="\$B\$6"/);
  assert.match(xml, /<conditionalFormatting sqref="B2:B10"><cfRule type="aboveAverage"[^>]*stdDev="1"/);
  stretch(2);
  const wider = await saved(data);
  assert.match(wider.xml, /<conditionalFormatting sqref="A2:A12"><cfRule type="iconSet"[^>]*>[\s\S]*?val="\$B\$6"/);
});

const C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = REL;

test('a chart left alone on an edited slide keeps its original part, workbook and colours', async () => {
  const zip = await JSZip.loadAsync(await buildPptxFile({ title: 'T', aspectRatio: '16:9', slides: [{ id: 's', layout: 'blank', background: { type: 'solid', value: '#ffffff' }, elements: [] }] } as any));
  const ser = (i: number, n: string, extra = '') => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:strRef><c:f>S!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${n}</c:v></c:pt></c:strCache></c:strRef></c:tx><c:spPr><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></c:spPr>${extra}<c:cat><c:strRef><c:f>S!$A$2:$A$3</c:f><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>S!$B$2:$B$3</c:f><c:numCache><c:formatCode>0.0%</c:formatCode><c:ptCount val="2"/><c:pt idx="0"><c:v>0.1</c:v></c:pt><c:pt idx="1"><c:v>0.2</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>`;
  zip.file('ppt/charts/chart9.xml', `<c:chartSpace xmlns:c="${C}" xmlns:a="${A}" xmlns:r="${R}"><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>Tiêu đề</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${ser(0, 'A', '<c:dPt><c:idx val="1"/><c:spPr><a:solidFill><a:schemeClr val="accent2"><a:lumMod val="75000"/></a:schemeClr></a:solidFill></c:spPr></c:dPt><c:trendline><c:trendlineType val="linear"/></c:trendline>')}<c:axId val="1"/><c:axId val="2"/></c:barChart><c:lineChart><c:grouping val="standard"/>${ser(1, 'B')}<c:axId val="1"/><c:axId val="2"/></c:lineChart><c:catAx><c:axId val="1"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:max val="0.5"/></c:scaling><c:crossAx val="1"/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart><c:externalData r:id="rId1"/></c:chartSpace>`);
  zip.file('ppt/charts/_rels/chart9.xml.rels', `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${R}/package" Target="../embeddings/book9.xlsx"/></Relationships>`);
  zip.file('ppt/embeddings/book9.xlsx', 'original workbook');
  const types = '[Content_Types].xml';
  zip.file(types, (await zip.file(types)!.async('string')).replace('</Types>', '<Override PartName="/ppt/charts/chart9.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/></Types>'));
  const gf = (id: number, uri: string, inner: string) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="g${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="3000000" cy="2000000"/></p:xfrm><a:graphic><a:graphicData uri="${uri}">${inner}</a:graphicData></a:graphic></p:graphicFrame>`;
  const S = 'ppt/slides/slide1.xml'; const xml = await zip.file(S)!.async('string');
  zip.file(S, xml.replace('</p:spTree>', gf(5, C, `<c:chart xmlns:c="${C}" r:id="rc"/>`) + '</p:spTree>'));
  const rel = 'ppt/slides/_rels/slide1.xml.rels'; zip.file(rel, (await zip.file(rel)!.async('string')).replace('</Relationships>', `<Relationship Id="rc" Type="${R}/chart" Target="../charts/chart9.xml"/></Relationships>`));
  const src = await zip.generateAsync({ type: 'uint8array' });
  const deck = await importFromPptx(src.slice().buffer as ArrayBuffer, 'x');
  await saveSourceFile('charts', { name: 'x.pptx', bytes: src, ...presentationStamp(deck) });
  const written = async (patch: object) => {
    const slides = deck.slides.map((slide) => ({ ...slide, elements: [...slide.elements.map((item) => ({ ...item, x: 20, ...patch })), { id: 'new', type: 'text' as const, x: 1, y: 1, width: 20, height: 10, zIndex: 50, content: 'mới' }] }));
    const file = await JSZip.loadAsync(await buildPptxKeepingSource('charts', { ...deck, slides } as PresentationData, buildPptxFile));
    const slide = Object.keys(file.files).find((name) => /^ppt\/slides\/[^/]+\.xml$/.test(name))!;
    const relations = await file.file(slide.replace('slides/', 'slides/_rels/') + '.rels')!.async('string');
    const chart = /Target="\/?([^"]*charts\/[^"]+)"/.exec(relations)![1].replace('../', 'ppt/');
    assert.ok((await file.file('[Content_Types].xml')!.async('string')).includes(`PartName="/${chart}"`));
    return { file, chart, xml: await file.file(chart)!.async('string') };
  };
  const kept = await written({});
  assert.match(kept.xml, /<c:trendlineType val="linear"\/>/);
  assert.match(kept.xml, /<c:formatCode>0\.0%<\/c:formatCode>/);
  assert.match(kept.xml, /<a:srgbClr val="[0-9A-F]{6}"><a:lumMod val="75000"\/><\/a:srgbClr>/i);
  const relations = await kept.file.file(kept.chart.replace('charts/', 'charts/_rels/') + '.rels')!.async('string');
  const book = /Target="\/([^"]+)"/.exec(relations)![1];
  assert.equal(await kept.file.file(book)!.async('string'), 'original workbook');
  assert.doesNotMatch((await written({ chartTitle: 'Khác' })).xml, /trendline/);
});
