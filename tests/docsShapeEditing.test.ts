import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Node as PMNode } from '@tiptap/pm/model';

const proto: any = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
Object.defineProperty(proto, 'children', { get() { return Array.from(this.childNodes).filter((n: any) => n.nodeType === 1); }, configurable: true });
Object.defineProperty(proto, 'parentElement', { get() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }, configurable: true });
const originalNS = proto.getAttributeNS;
proto.getAttributeNS = function (ns: string, name: string) { return this.hasAttributeNS(ns, name) ? originalNS.call(this, ns, name) : null; };
const originalAttr = proto.getAttribute;
proto.getAttribute = function (name: string) { return this.hasAttribute(name) ? originalAttr.call(this, name) : null; };
Object.assign(globalThis, { DOMParser });
const { importDocxFull } = await import('../src/lib/docxImport.ts');
const { exportDocx } = await import('../src/lib/docxConvert.ts');
const { hostShapes, readArea, readShape, stampable, writeShape } = await import('../src/lib/docShapeBlocks.ts');
const { paintedShape, shapePaint, shapeScene } = await import('../src/lib/docShapes.ts');
const { mergeDocument, stampDocBlocks } = await import('../src/lib/docxPreserve.ts');
const { shapesAsPictures } = await import('../src/lib/docShapePictures.ts');
const { TextBox } = await import('../src/editors/doc/extensionsExtra.ts');
const { ShapeGroup, movedShape, resizedShape } = await import('../src/editors/doc/shapeBoxes.ts');

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const THEME = '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="x"><a:accent1><a:srgbClr val="112233"/></a:accent1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1></a:clrScheme></a:themeElements></a:theme>';
const page: any = { size: 'A4', orientation: 'portrait', margins: { top: 96, right: 96, bottom: 96, left: 96 }, header: '', footer: '', pageNumbers: false, fontFamily: 'Calibri', fontSize: 11, lineHeight: 1.15 };
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const xfrm = (x: number, y: number, w: number, h: number, extra = '') => `<a:xfrm${extra}><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>`;
const FILL = '<a:solidFill><a:schemeClr val="accent1"><a:lumMod val="50000"/></a:schemeClr></a:solidFill>';
const LINE = '<a:ln w="19050"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:prstDash val="dash"/></a:ln>';
const run = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
const shape = (geometry: string, paint = FILL + LINE, transform = xfrm(0, 0, 1905000, 952500), text = '', rest = '<wps:bodyPr lIns="0" anchor="ctr"/>') =>
  `<wps:wsp><wps:cNvSpPr/><wps:spPr>${transform}${geometry}${paint}</wps:spPr>${text && `<wps:txbx><w:txbxContent>${text}</w:txbxContent></wps:txbx>`}${rest}</wps:wsp>`;
const preset = (name: string, guides = '') => `<a:prstGeom prst="${name}"><a:avLst>${guides}</a:avLst></a:prstGeom>`;
const graphic = (body: string) => `<wp:extent cx="1905000" cy="952500"/><wp:docPr id="1" name="My shape" descr="About it"/><a:graphic><a:graphicData uri="x">${body}</a:graphicData></a:graphic>`;
const inline = (body: string) => `<w:r><w:drawing><wp:inline>${graphic(body)}</wp:inline></w:drawing></w:r>`;
const anchor = (body: string, wrap = '<wp:wrapNone/>', settings = 'relativeHeight="251660288" behindDoc="0"', down = '<wp:positionV relativeFrom="paragraph"><wp:posOffset>190500</wp:posOffset></wp:positionV>') =>
  `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor simplePos="0" locked="0" layoutInCell="1" allowOverlap="1" ${settings}><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>95250</wp:posOffset></wp:positionH>${down}${wrap}${graphic(body)}</wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict/></mc:Fallback></mc:AlternateContent></w:r>`;
const paragraph = (inner: string) => `<w:p>${inner}</w:p>`;
const words = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;

async function docx(body: string) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/></Types>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`);
  zip.file('word/theme/theme1.xml', THEME);
  zip.file('word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/a.png"/></Relationships>');
  zip.file('word/media/a.png', PIXEL, { base64: true });
  return zip.generateAsync({ type: 'uint8array' });
}

const toJson = (html: string): any => {
  const source = new DOMParser().parseFromString(`<root>${html.replace(/<(img|br)\b((?:[^>"]|"[^"]*")*?)\/?>/g, '<$1$2/>')}</root>`, 'application/xml');
  const walk = (node: any): any[] => {
    if (node.nodeType === 3) return node.data ? [{ type: 'text', text: node.data }] : [];
    const inner = Array.from(node.childNodes).flatMap(walk);
    const own = (name: string) => node.getAttribute(name);
    if (node.localName === 'div') return [{ type: own('data-shape-group') ? 'shapeGroup' : own('data-page-break') ? 'pageBreak' : 'textBox', attrs: own('data-word-shape') ? { wordShape: own('data-word-shape') } : { fill: own('data-fill') }, ...(inner.length ? { content: inner } : {}) }];
    if (node.localName === 'p') return [{ type: 'paragraph', content: inner }];
    if (node.localName === 'li') return [{ type: 'listItem', content: inner }];
    if (node.localName === 'ul') return [{ type: 'bulletList', content: inner }];
    if (node.localName === 'img') return [{ type: 'image', attrs: { src: own('src'), alt: own('alt') } }];
    return inner;
  };
  return { type: 'doc', content: Array.from((source.documentElement as any).childNodes).flatMap(walk) };
};
const open = async (bytes: Uint8Array) => toJson((await importDocxFull(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)).html);
const save = async (json: any) => new Uint8Array(await (await exportDocx(json, page, 'T')).arrayBuffer());
const xmlOf = async (bytes: Uint8Array) => (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string');
const textOf = (node: any): string => node.text ?? (node.content ?? []).map(textOf).join('');
const kinds = (json: any) => json.content.map((node: any) => `${node.type}:${textOf(node)}`);
const settled = (json: any) => json.content.map((node: any) => {
  const own = readShape(node.attrs?.wordShape);
  return own ? { ...own, text: textOf(node) } : { type: node.type, text: textOf(node) };
});
const schema = getSchema([StarterKit, TextBox, ShapeGroup]);

test('an ellipse with text opens as editable text over its real geometry', async () => {
  const json = await open(await docx(paragraph(words('Host') + anchor(shape(preset('ellipse'), FILL + LINE, undefined, run('Hello') + run('Again'))))));
  assert.deepEqual(kinds(json), ['textBox:HelloAgain', 'paragraph:Host']);
  const model = readShape(json.content[0].attrs.wordShape)!;
  assert.deepEqual([model.width, model.height, model.name, model.alt], [200, 100, 'My shape', 'About it']);
  assert.deepEqual([model.place.attach, model.place.wrap, model.place.offsetX, model.place.offsetY, model.place.zIndex], ['next', 'front', 10, 20, 2]);
  const { art, areas } = shapeScene(model);
  const svg = decodeURIComponent(art!.src);
  assert.match(svg, /fill="#08111A"/i);
  assert.match(svg, /stroke="#FF0000"/);
  assert.ok(!svg.includes('<text'));
  assert.equal(areas.length, 1);
  assert.equal(areas[0].anchor, 'ctr');
  assert.ok(Math.abs(areas[0].padding[3] - 29.3) < 0.5 && Math.abs(areas[0].padding[0] - (14.6 + 4.8)) < 0.5, String(areas[0].padding));
  PMNode.fromJSON(schema, json).check();
});

test('every kind of shape goes import, model, export, import without change', async () => {
  const kindsOfShape = [
    preset('ellipse'), preset('diamond'), preset('roundRect', '<a:gd name="adj" fmla="val 30000"/>'), preset('flowChartDecision'), preset('wedgeRoundRectCallout', '<a:gd name="adj1" fmla="val -60000"/>'), preset('cloud'),
    '<a:custGeom><a:avLst/><a:gdLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="100" h="100"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="100" y="50"/></a:lnTo><a:lnTo><a:pt x="0" y="100"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>',
  ];
  for (const geometry of kindsOfShape) {
    const body = shape(geometry, FILL + LINE, xfrm(0, 0, 1905000, 952500, ' rot="900000" flipH="1"'), run('Words'));
    const first = await open(await docx(paragraph(words('Host') + anchor(body, '<wp:wrapSquare wrapText="left"/>')) + paragraph(inline(body)) + paragraph(words('End'))));
    assert.deepEqual(kinds(first), ['textBox:Words', 'paragraph:Host', 'textBox:Words', 'paragraph:End']);
    const saved = await save(first);
    const xml = await xmlOf(saved);
    assert.equal(xml.match(/<wps:wsp>/g)?.length, 2);
    assert.ok(!/<w:tbl>|<pic:pic/.test(xml));
    assert.match(xml, /<a:xfrm rot="900000" flipH="1"><a:off x="0" y="0"\/><a:ext cx="1905000" cy="952500"\/>/);
    assert.match(xml, /<a:solidFill><a:srgbClr val="112233"><a:lumMod val="50000"\/><\/a:srgbClr><\/a:solidFill><a:ln w="19050">/);
    assert.match(xml, /<wps:bodyPr lIns="0" anchor="ctr"\/>/);
    assert.match(xml, /<wp:wrapSquare wrapText="left"\/>/);
    assert.deepEqual(settled(await open(saved)), settled(first));
  }
});

test('theme style colours are written into the shape so they survive a new file', async () => {
  const style = '<wps:style><a:lnRef idx="2"><a:schemeClr val="accent1"/></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></wps:style><wps:bodyPr/>';
  const json = await open(await docx(paragraph(inline(shape(preset('ellipse'), '', undefined, run('White'), style)))));
  const model = readShape(json.content[0].attrs.wordShape)!;
  assert.deepEqual(shapePaint(model), { fill: '#112233', stroke: '#112233' });
  assert.equal(shapeScene(model).areas[0].color, '#FFFFFF');
  const again = await open(await save(json));
  assert.deepEqual(settled(again), settled(json));
});

const groupXml = (children: string) => `<wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="952500"/><a:chOff x="1000" y="1000"/><a:chExt cx="2000" cy="1000"/></a:xfrm></wpg:grpSpPr>${children}</wpg:wgp>`;
const picture = `<pic:pic><pic:nvPicPr><pic:cNvPr id="4" name="p"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr>${xfrm(2500, 1500, 500, 500)}${preset('rect')}</pic:spPr></pic:pic>`;
const nested = `<wpg:grpSp><wpg:cNvPr id="7" name="g"/><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm rot="5400000"><a:off x="2000" y="1000"/><a:ext cx="500" cy="500"/><a:chOff x="0" y="0"/><a:chExt cx="10" cy="10"/></a:xfrm></wpg:grpSpPr>${shape(preset('diamond'), FILL, xfrm(0, 0, 10, 10), run('Deep'))}</wpg:grpSp>`;
const group = groupXml(shape(preset('rect'), FILL, xfrm(1000, 1000, 1000, 1000), run('One')) + shape(preset('star5'), LINE, xfrm(1500, 1000, 200, 200)) + nested + picture);

test('a group keeps its children, transforms and editable words', async () => {
  const json = await open(await docx(paragraph(words('Host') + anchor(group))));
  assert.deepEqual(kinds(json), ['shapeGroup:OneDeep', 'paragraph:Host']);
  PMNode.fromJSON(schema, json).check();
  const areas = json.content[0].content.map((box: any) => readArea(box.attrs.wordShape)!);
  assert.deepEqual(areas.map((area: any) => [area.left, area.top, area.width, area.height, area.angle]), [[0, 0, 100, 100, 0], [100, 0, 50, 50, 90]]);
  json.content[0].content[1].content = [{ type: 'paragraph', content: [{ type: 'text', text: 'Changed' }] }];
  const saved = await save(json);
  const xml = await xmlOf(saved);
  assert.equal(xml.match(/<wpg:wgp>/g)?.length, 1);
  assert.equal(xml.match(/<wpg:grpSp>/g)?.length, 1);
  assert.equal(xml.match(/<wps:wsp>/g)?.length, 3);
  assert.equal(xml.match(/<pic:pic /g)?.length, 1);
  assert.match(xml, /<a:chOff x="1000" y="1000"\/><a:chExt cx="2000" cy="1000"\/>/);
  assert.match(xml, /<a:xfrm rot="5400000"><a:off x="2000" y="1000"\/>/);
  const zip = await JSZip.loadAsync(saved);
  const embed = /<a:blip r:embed="([^"]+)"/.exec(xml)![1];
  const target = new RegExp(`Id="${embed}"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="${embed}"`).exec(await zip.file('word/_rels/document.xml.rels')!.async('string'))!;
  assert.equal(await zip.file(`word/${target[1] ?? target[2]}`)!.async('base64'), PIXEL);
  const again = await open(saved);
  assert.deepEqual(kinds(again), ['shapeGroup:OneChanged', 'paragraph:Host']);
  assert.deepEqual(readShape(again.content[0].attrs.wordShape), readShape(json.content[0].attrs.wordShape));
});

test('a group with a chart stays a picture and keeps its other words', async () => {
  const json = await open(await docx(paragraph(inline(groupXml(`${shape(preset('ellipse'), FILL, xfrm(1000, 1000, 1000, 1000), run('Kept'))}<wpg:graphicFrame/>`))) + paragraph(inline(group))));
  assert.deepEqual(json.content.map((node: any) => node.type), ['paragraph', 'shapeGroup']);
  assert.match(decodeURIComponent(json.content[0].content[0].attrs.src), />Kept<\/text>/);
});

test('shapes beside text, side by side and in lists stay with their paragraph', async () => {
  const ellipse = shape(preset('ellipse'), FILL, undefined, run('E'));
  const listed = `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${words('Item')}${anchor(ellipse)}</w:p>`;
  const json = await open(await docx(paragraph(words('Text') + inline(ellipse)) + paragraph(inline(ellipse) + inline(ellipse)) + listed + listed));
  assert.deepEqual(kinds(json), ['paragraph:Text', 'textBox:E', 'textBox:E', 'textBox:E', 'bulletList:ItemEItemE']);
  const xml = await xmlOf(await save(json));
  const blocks = xml.replace(/<w:txbxContent>.*?<\/w:txbxContent>/gs, '').match(/<w:p>.*?<\/w:p>/gs)!;
  assert.deepEqual(blocks.map((block) => block.match(/<wps:wsp>/g)?.length ?? 0), [1, 2, 1, 1]);
  assert.deepEqual(blocks.map((block) => /<w:numPr>/.test(block)), [false, false, true, true]);
});

test('unchanged shapes keep the original file and edited ones are rewritten in place', async () => {
  const one = paragraph(words('Host one') + anchor(shape(preset('ellipse'), FILL + '<a:effectLst><a:glow rad="1"/></a:effectLst>', undefined, run('First'))));
  const two = paragraph(words('Host two') + anchor(shape(preset('diamond'), FILL, undefined, run('Second'))));
  const alone = paragraph(inline(shape(preset('cloud'), FILL, undefined, run('Third'))));
  const original = await docx(`${one}${two}${alone}${paragraph(words('End'))}`);
  const json = await open(original);
  const blocks = (await stampDocBlocks(original, json.content))!;
  assert.deepEqual(blocks.groups.map((item) => item.nodes), [2, 2, 1, 1]);
  const edited = structuredClone(json);
  edited.content[2].content[0].content[0].text = 'Rewritten';
  const merged = await xmlOf(await mergeDocument(original, await save(edited), blocks, edited.content));
  assert.ok(merged.includes(one) && merged.includes(alone));
  assert.ok(!merged.includes(two));
  assert.match(merged, /Rewritten/);
  assert.equal(merged.match(/Host two/g)?.length, 1);
  assert.equal(merged.match(/<wps:wsp>/g)?.length, 3);
  const added = structuredClone(json);
  added.content.splice(5, 0, { ...structuredClone(json.content[0]) });
  const grown = await xmlOf(await mergeDocument(original, await save(added), blocks, added.content));
  assert.equal(grown.match(/<wps:wsp>/g)?.length, 4);
  const removed = structuredClone(json);
  removed.content.splice(0, 1);
  const smaller = await xmlOf(await mergeDocument(original, await save(removed), blocks, removed.content));
  assert.equal(smaller.match(/<wps:wsp>/g)?.length, 2);
  assert.equal(smaller.match(/Host one/g)?.length, 1);
});

test('moving, resizing and recolouring a shape are saved', async () => {
  const json = await open(await docx(paragraph(words('Host') + anchor(shape(preset('ellipse'), FILL + LINE, undefined, run('Move'))))));
  const model = readShape(json.content[0].attrs.wordShape)!;
  const changed = paintedShape(resizedShape(movedShape(model, 15, -5), 300, 120), { fill: '#00aa00', stroke: 'transparent' });
  json.content[0].attrs.wordShape = writeShape(changed);
  const xml = await xmlOf(await save(json));
  assert.match(xml, /<wp:positionH relativeFrom="column"><wp:posOffset>238125<\/wp:posOffset>/);
  assert.match(xml, /<wp:positionV relativeFrom="paragraph"><wp:posOffset>142875<\/wp:posOffset>/);
  assert.match(xml, /<wp:extent cx="2857500" cy="1143000"\/>/);
  assert.match(xml, /<a:solidFill><a:srgbClr val="00AA00"\/><\/a:solidFill><a:ln w="19050"><a:noFill\/>/);
  assert.match(xml, /relativeHeight="251660288"/);
});

test('formats without shapes receive a picture with the words drawn in', async () => {
  const long = 'word '.repeat(40).trim();
  const json = await open(await docx(paragraph(words('Host') + anchor(shape(preset('ellipse'), FILL, undefined, run('Drawn')))) + paragraph(inline(group)) + paragraph(inline(shape(preset('diamond'), FILL, undefined, run(long))))));
  const flat = shapesAsPictures(json) as any;
  const host = flat.content[0];
  assert.deepEqual(host.content.map((node: any) => node.type), ['image', 'text']);
  assert.match(decodeURIComponent(host.content[0].attrs.src), />Drawn<\/text>/);
  assert.equal(host.content[0].attrs.wrap, 'front');
  assert.match(decodeURIComponent(flat.content[1].content[0].attrs.src), />One<\/text>.*>Deep<\/text>/s);
  assert.deepEqual(flat.content.slice(2).map((node: any) => node.type), ['paragraph', 'textBox']);
  assert.equal(textOf(flat.content[3]), long);
  assert.ok(!JSON.stringify(flat).includes('wordShape'));
});

test('damaged shape data is ignored and old stamps keep matching', () => {
  for (const value of [null, '', '{', '{}', '{"width":1e9,"height":1,"tree":{"name":"wsp","attrs":{},"children":[]}}', '{"width":1,"height":1,"tree":{"name":"script","attrs":{},"children":[]}}']) assert.equal(readShape(value), null);
  assert.equal(readArea('{"member":1}'), null);
  const old = { type: 'paragraph', attrs: { textAlign: null }, content: [{ type: 'text', text: 'a' }] };
  assert.equal(JSON.stringify(stampable({ ...old, attrs: { ...old.attrs, insertedBreak: null, deletedBreak: null } })), JSON.stringify(old));
  assert.deepEqual(hostShapes([{ type: 'paragraph' }, { type: 'textBox', attrs: {} }]).map((block) => block.count), [1, 1]);
});
