import assert from 'node:assert/strict';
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

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const THEME = '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="x"><a:accent1><a:srgbClr val="112233"/></a:accent1></a:clrScheme></a:themeElements></a:theme>';
const xfrm = (x: number, y: number, w: number, h: number, extra = '') => `<a:xfrm${extra}><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>`;
const shape = (preset: string, inner = '', transform = xfrm(0, 0, 952500, 476250), text = '') => `<wps:wsp><wps:spPr>${transform}<a:prstGeom prst="${preset}"><a:avLst/></a:prstGeom>${inner}</wps:spPr>${text && `<wps:txbx><w:txbxContent><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:txbxContent></wps:txbx>`}</wps:wsp>`;
const graphic = (body: string) => `<wp:extent cx="952500" cy="476250"/><wp:docPr id="1" name="Shape 1"/><a:graphic><a:graphicData>${body}</a:graphicData></a:graphic>`;
const inline = (body: string) => `<w:drawing><wp:inline>${graphic(body)}</wp:inline></w:drawing>`;
const anchor = (body: string, settings = '', wrap = '<wp:wrapNone/>') => `<w:drawing><wp:anchor ${settings}><wp:positionH relativeFrom="column"><wp:posOffset>95250</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>190500</wp:posOffset></wp:positionV>${wrap}${graphic(body)}</wp:anchor></w:drawing>`;
const FILL = '<a:solidFill><a:schemeClr val="accent1"/></a:solidFill>';
const LINE = '<a:ln w="12700"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:tailEnd type="triangle"/></a:ln>';

const attributes = (tag: string): Record<string, string> => Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));

async function open(run: string) {
  const zip = new JSZip();
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${W}><w:body><w:p><w:r><w:t>Before</w:t></w:r><w:r>${run}</w:r></w:p></w:body></w:document>`);
  zip.file('word/theme/theme1.xml', THEME);
  const { html } = await importDocxFull(await zip.generateAsync({ type: 'arraybuffer' }));
  const images = (html.match(/<img [^>]*>/g) ?? []).map(attributes);
  const boxes = (html.match(/<div data-text-box[^>]*>/g) ?? []).map(attributes);
  return { html, images, boxes, svgs: images.map(({ src }) => decodeURIComponent(src.slice(src.indexOf(',') + 1))) };
}

test('a floating Word shape is drawn with theme colours at its own position', async () => {
  const { images, svgs } = await open(anchor(shape('star5', FILL + LINE), 'relativeHeight="251659264" behindDoc="0"'));
  assert.equal(images.length, 1);
  assert.match(svgs[0], /fill="#112233"/);
  assert.match(svgs[0], /stroke="#FF0000"/);
  assert.equal(images[0]['data-wrap'], 'front');
  assert.ok(Math.abs(Number(images[0]['data-offset-x']) - 10) <= 3);
  assert.ok(Math.abs(Number(images[0]['data-offset-y']) - 20) <= 3);
  assert.equal(images[0]['data-z-index'], '1');
  assert.equal(images[0].alt, 'Shape 1');
});

test('shapes behind the text and with square wrapping keep that layout', async () => {
  const behind = await open(anchor(shape('ellipse', FILL), 'behindDoc="1"'));
  assert.equal(behind.images[0]['data-wrap'], 'behind');
  const square = await open(anchor(shape('ellipse', FILL), '', '<wp:wrapSquare wrapText="bothSides"/>'));
  assert.equal(square.images[0]['data-wrap'], 'square');
  assert.equal(square.images[0]['data-align'], 'left');
});

test('a straight arrow keeps its head', async () => {
  const { svgs } = await open(inline(shape('straightConnector1', LINE)));
  assert.equal(svgs[0].match(/<path/g)?.length, 2);
  assert.match(svgs[0], /fill="#FF0000"/);
});

test('rectangles with text stay editable and carry fill and outline', async () => {
  const { html, boxes, images } = await open(anchor(shape('rect', FILL + LINE, undefined, 'Editable')));
  assert.equal(images.length, 0);
  assert.match(html, /<div data-text-box[^>]*><p>Editable<\/p><\/div>/);
  assert.equal(boxes[0]['data-fill'], '#112233');
  assert.equal(boxes[0]['data-stroke'], '#FF0000');
  assert.equal(boxes[0]['data-boxWidth'], '17');
});

test('text of other shapes stays editable and escaped', async () => {
  const { html, images, boxes } = await open(inline(shape('ellipse', FILL, undefined, 'A &lt; B')));
  assert.equal(images.length, 0);
  assert.equal(boxes.length, 1);
  assert.match(html, /<p>A &lt; B<\/p><\/div>/);
  assert.match(boxes[0]['data-word-shape'], /&quot;prst&quot;:&quot;ellipse&quot;/);
});

test('every member of a group with a chart is drawn and scaled into the group', async () => {
  const group = `<wpg:wgp><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="476250"/><a:chOff x="1000" y="1000"/><a:chExt cx="2000" cy="1000"/></a:xfrm></wpg:grpSpPr>${shape('rect', FILL, xfrm(1000, 1000, 1000, 1000), 'One')}${shape('ellipse', LINE, xfrm(2000, 1000, 1000, 1000), 'Two')}<wpg:graphicFrame/></wpg:wgp>`;
  const { svgs, images } = await open(inline(group));
  assert.equal(images.length, 1);
  assert.match(svgs[0], /One/);
  assert.match(svgs[0], /Two/);
  assert.ok(Math.abs(Number(images[0].width) - 101) <= 2);
  assert.ok(Math.abs(Number(images[0].height) - 52) <= 3);
});

test('hidden shapes are not shown', async () => {
  const { images, html } = await open(inline(shape('ellipse', FILL)).replace('<wp:docPr ', '<wp:docPr hidden="1" '));
  assert.equal(images.length, 0);
  assert.match(html, /Before/);
});

test('old VML shapes are drawn', async () => {
  const { images, svgs } = await open('<w:pict><v:oval style="position:absolute;margin-left:12pt;margin-top:6pt;width:75pt;height:30pt;z-index:1" fillcolor="#00ff00 [3204]" strokecolor="blue"/></w:pict>');
  assert.equal(images.length, 1);
  assert.match(svgs[0], /fill="#00ff00"/);
  assert.match(svgs[0], /stroke="blue"/);
  assert.equal(images[0]['data-wrap'], 'front');
});

test('floating pictures keep their wrapping and position when a document is rebuilt', async () => {
  const { imagePlacement } = await import('../src/lib/docxConvert.ts');
  const front = imagePlacement({ wrap: 'front', align: 'inline', offsetX: 10, offsetY: -5, zIndex: 3 }, 400)!;
  assert.deepEqual(front.horizontalPosition, { relative: 'column', offset: 95250 });
  assert.deepEqual(front.verticalPosition, { relative: 'paragraph', offset: -47625 });
  assert.equal(front.behindDocument, false);
  assert.equal(front.zIndex, 3);
  assert.equal(imagePlacement({ wrap: 'behind' })!.behindDocument, true);
  assert.equal(imagePlacement({ wrap: 'square', align: 'right', offsetX: -20 }, 400)!.horizontalPosition.offset, 380 * 9525);
  assert.equal(imagePlacement({ align: 'inline' }), undefined);
});

test('theme colour references without a shade are dropped so the written colour wins', async () => {
  const { withoutThemeColors } = await import('../src/lib/odfShapeRepair.ts');
  const xml = '<p svg:stroke-color="#092a38"><loext:stroke-complex-color loext:theme-type="accent1" loext:color-type="theme"/><loext:fill-complex-color loext:theme-type="accent1"><loext:transformation loext:type="shade"/></loext:fill-complex-color><b/></p>';
  assert.equal(withoutThemeColors(xml), '<p svg:stroke-color="#092a38"><b/></p>');
});

test('floating pictures open where Word placed them, with rotation', async () => {
  const picture = '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId9"/></pic:blipFill><pic:spPr><a:xfrm rot="5400000" flipH="1"/></pic:spPr></pic:pic>';
  const zip = new JSZip();
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${W}><w:body><w:p><w:r>${anchor(picture)}</w:r></w:p></w:body></w:document>`);
  zip.file('word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="x/image" Target="media/a.png"/></Relationships>');
  zip.file('word/media/a.png', new Uint8Array([1, 2, 3]));
  const { html } = await importDocxFull(await zip.generateAsync({ type: 'arraybuffer' }));
  const image = attributes(/<img [^>]*>/.exec(html)![0]);
  assert.equal(image['data-wrap'], 'front');
  assert.equal(image['data-offset-x'], '10');
  assert.equal(image['data-rotate'], '90');
  assert.equal(image['data-flip-h'], 'true');
});

test('a level arrow keeps its head', async () => {
  const { svgs } = await open(inline(shape('straightConnector1', LINE, xfrm(0, 0, 952500, 0))).replace('cy="476250"', 'cy="0"'));
  const head = svgs[0].match(/<path d="([^"]+)" fill="#FF0000"/)![1];
  const ys = [...head.matchAll(/-?[\d.]+ (-?[\d.]+)/g)].map((match) => Number(match[1]));
  assert.ok(Math.max(...ys) - Math.min(...ys) > 3);
});

test('a document with text boxes still keeps the original file blocks', async () => {
  const { alignSourceBlocks } = await import('../src/lib/docxPreserve.ts');
  const paragraph = (text: string) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
  const box = { type: 'textBox', content: [paragraph('Inside')] };
  const boxed = '<w:p><w:r><w:t>One</w:t></w:r><w:r><w:drawing><w:txbxContent><w:p><w:r><w:t>Inside</w:t></w:r></w:p></w:txbxContent></w:drawing></w:r></w:p>';
  const plain = '<w:p><w:r><w:t>Two</w:t></w:r></w:p>';
  const source = [boxed, plain].map((xml) => ({ name: 'w:p', xml }));
  assert.deepEqual(alignSourceBlocks([paragraph('One'), box, paragraph('Two')], source), [{ from: 0, count: 1, nodes: 2 }, { from: 1, count: 1, nodes: 1 }]);
  assert.equal(alignSourceBlocks([paragraph('One'), paragraph('Two'), box], source), null);
  const only = [{ name: 'w:p', xml: '<w:p/>' }, { name: 'w:p', xml: boxed.replace('One', '') }, source[1]];
  assert.deepEqual(alignSourceBlocks([paragraph(''), paragraph(''), box, paragraph('Two')], only)?.map((group) => group.nodes), [1, 2, 1]);
});

test('text the engine splits from a .doc shape goes back inside it', async () => {
  const { joinFrameText } = await import('../src/lib/docxDrawing.ts');
  const { DOMParser } = await import('@xmldom/xmldom');
  const holder = (name: string, x: number, y: number, w: number, h: number, body: string) => `<wp:anchor><wp:positionH relativeFrom="column"><wp:posOffset>${x}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>${y}</wp:posOffset></wp:positionV><wp:wrapNone/><wp:docPr name="${name}"/><wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/></a:xfrm></wps:spPr>${body}<wps:bodyPr/></wps:wsp></wp:anchor>`;
  const text = '<wps:txbx><w:txbxContent><w:p><w:r><w:t>Inside</w:t></w:r></w:p></w:txbxContent></wps:txbx>';
  const read = (x: number) => {
    const xml = `<w:p xmlns:w="w" xmlns:wp="wp" xmlns:wps="wps" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:r><w:drawing>${holder('', 100000, 0, 2000000, 800000, '')}</w:drawing></w:r><w:r><w:drawing>${holder('Frame1', x, 200000, 1000000, 400000, text)}</w:drawing></w:r></w:p>`;
    const document = new DOMParser().parseFromString(xml, 'application/xml') as unknown as Document;
    joinFrameText(document);
    return Array.from(document.getElementsByTagNameNS('*', 'anchor')).map((node) => node.textContent?.includes('Inside'));
  };
  assert.deepEqual(read(600000), [true]);
  assert.deepEqual(read(3000000), [false, true]);
});
