import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { unframeHeadersAndFooters, unframeHeaderXml, unframeRtfHeaders } from '../src/lib/docxHeaderFrames';
import { repairEngineOdf, repairOdfShapes, repairOdfXml } from '../src/lib/odfShapeRepair';

const shape = (attributes: string, equations = '') => `<draw:custom-shape svg:width="4cm" svg:height="2cm"><draw:enhanced-geometry ${attributes}>${equations}</draw:enhanced-geometry></draw:custom-shape>`;
const pathOf = (xml: string) => /draw:enhanced-path="([^"]*)"/.exec(xml)?.[1];

test('shape formulas become coordinates inside a real view box', () => {
  const xml = repairOdfShapes(shape('svg:viewBox="0 0 0 0" draw:modifiers="25000" draw:text-areas="0 0 ?f0 logheight" draw:enhanced-path="M ?f0 0 L logwidth ?f1 Z N"',
    '<draw:equation draw:name="f0" draw:formula="logwidth*$0 /100000"/><draw:equation draw:name="f1" draw:formula="if(?f0 -500,logheight/2,0)"/>'));
  assert.equal(pathOf(xml), 'M 1000 0 L 4000 1000 Z N');
  assert.match(xml, /svg:viewBox="0 0 4000 2000"/);
  assert.match(xml, /draw:text-areas="0 0 1000 2000"/);
  assert.doesNotMatch(xml, /draw:equation/);
});

test('a quarter arc becomes a curve that ends at the right point', () => {
  const xml = repairOdfShapes(shape('svg:viewBox="0 0 0 0" draw:enhanced-path="M 0 0 Z" drawooo:enhanced-path="M 0 1000 G 2000 1000 180 90 N"'));
  assert.match(pathOf(xml) ?? '', /^M 0 1000 C 0 448 895 0 2000 0 N$/);
  assert.doesNotMatch(xml, /drawooo/);
});

test('each sub-path is scaled from its own view size and shading commands are dropped', () => {
  const xml = repairOdfShapes(shape('drawooo:sub-view-size="2 2 8 4" svg:viewBox="0 0 0 0" draw:enhanced-path="M 0 1 L 2 2 Z K S N M 4 2 L 8 4 F N"'));
  assert.equal(pathOf(xml), 'M 0 1000 L 4000 2000 Z S N M 2000 1000 L 4000 2000 F N');
});

test('healthy and unsupported geometry stays as it was', () => {
  const healthy = shape('svg:viewBox="0 0 21600 21600" draw:enhanced-path="M 0 0 L ?f0 0 N"', '<draw:equation draw:name="f0" draw:formula="$0"/>');
  assert.equal(repairOdfShapes(healthy), healthy);
  const looping = shape('svg:viewBox="0 0 0 0" draw:enhanced-path="M ?f0 0 N"', '<draw:equation draw:name="f0" draw:formula="?f0 +1"/>');
  assert.equal(repairOdfShapes(looping), looping);
});

test('presentation table cells receive standard fill and the row default style', () => {
  const xml = '<style:style style:name="ce1" style:family="table-cell"><loext:graphic-properties draw:fill="solid" draw:fill-color="#112233"/></style:style>'
    + '<table:table-row table:default-cell-style-name="ce1"><table:table-cell/></table:table-row>';
  const repaired = repairOdfXml(xml, true);
  assert.match(repaired, /<style:table-cell-properties fo:background-color="#112233"\/>/);
  assert.match(repaired, /<table:table-cell table:style-name="ce1"\/>/);
  assert.equal(repairOdfXml(xml, false), xml);
});

test('a repaired OpenDocument package keeps an uncompressed mimetype first', async () => {
  const zip = new JSZip();
  zip.file('mimetype', 'application/vnd.oasis.opendocument.text', { compression: 'STORE' });
  zip.file('content.xml', shape('svg:viewBox="0 0 0 0" draw:enhanced-path="M 0 0 L logwidth logheight N"'));
  const output = await repairEngineOdf(await zip.generateAsync({ type: 'uint8array' }) as Uint8Array<ArrayBuffer>, 'odt');
  const view = new DataView(output.buffer, output.byteOffset);
  assert.equal(new TextDecoder().decode(output.slice(30, 38)), 'mimetype');
  assert.equal(view.getUint16(8, true), 0);
  assert.match(await (await JSZip.loadAsync(output)).file('content.xml')!.async('string'), /M 0 0 L 4000 2000 N/);
});

const framed = '<w:p><w:pPr><w:pStyle w:val="Footer"/><w:framePr w:wrap="around" w:xAlign="right" w:y="1"/><w:rPr><w:b/></w:rPr></w:pPr><w:r><w:t>1</w:t></w:r></w:p>';

test('a framed page number becomes an aligned paragraph without its empty spacer', () => {
  const spacer = '<w:p><w:pPr><w:pStyle w:val="Footer"/><w:ind w:right="360"/></w:pPr></w:p>';
  assert.equal(unframeHeaderXml(`<w:ftr>${framed}${spacer}</w:ftr>`),
    '<w:ftr><w:p><w:pPr><w:pStyle w:val="Footer"/><w:jc w:val="right"/><w:rPr><w:b/></w:rPr></w:pPr><w:r><w:t>1</w:t></w:r></w:p></w:ftr>');
  const text = '<w:p><w:r><w:t>Công ty</w:t></w:r></w:p>';
  assert.ok(unframeHeaderXml(`<w:ftr>${framed}${text}</w:ftr>`).includes(text));
  assert.equal(unframeHeaderXml(`<w:ftr>${text}<w:p/>${spacer}</w:ftr>`), `<w:ftr>${text}<w:p/>${spacer}</w:ftr>`);
});

test('only documents with framed headers or footers are rewritten', async () => {
  const pack = async (footer: string) => {
    const zip = new JSZip();
    zip.file('word/document.xml', framed);
    zip.file('word/footer1.xml', footer);
    return zip.generateAsync({ type: 'uint8array' });
  };
  assert.equal(await unframeHeadersAndFooters(await pack('<w:ftr><w:p/></w:ftr>')), null);
  const output = await JSZip.loadAsync((await unframeHeadersAndFooters(await pack(`<w:ftr>${framed}</w:ftr>`)))!);
  assert.doesNotMatch(await output.file('word/footer1.xml')!.async('string'), /framePr/);
  assert.equal(await output.file('word/document.xml')!.async('string'), framed);
});

test('framed RTF footers are aligned while body frames and escaped braces stay intact', () => {
  const run = (value: string) => Buffer.from(unframeRtfHeaders(Buffer.from(value, 'latin1'))).toString('latin1');
  const body = String.raw`\pard\pvpara\phmrg\posxr\posy0 body \'d0`;
  assert.equal(run(String.raw`{\rtf1{\footerr \pard\ql\pvpara\phmrg\posxr\posy0\wraparound\f1 a\}{b}\par}${body}}`),
    String.raw`{\rtf1{\footerr \pard\ql\qr\f1 a\}{b}\par}${body}}`);
  assert.equal(run(String.raw`{\rtf1${body}}`), String.raw`{\rtf1${body}}`);
});

test('shapes written to .doc keep their own type, in layer order', async () => {
  const { nativeShapeDrawings, sourceShapes } = await import('../src/lib/docShapeTypes.ts');
  const holder = (name: string, layer: number, prst: string, guides = '') => `<wp:anchor behindDoc="0" relativeHeight="${layer}"><wp:docPr id="1" name="${name}"/><wps:spPr><a:prstGeom prst="${prst}"><a:avLst>${guides}</a:avLst></a:prstGeom></wps:spPr></wp:anchor>`;
  const shapes = sourceShapes(`${holder('Star', 9, 'star5')}${holder('Box', 5, 'rect')}${holder('Round', 3, 'roundRect', '<a:gd name="adj" fmla="val 50000"/>')}`);
  assert.deepEqual(shapes, [{ type: 2, name: 'Round', adjustment: 10800 }, { type: 12, name: 'Star' }]);

  const u16 = (value: number) => [value & 255, (value >> 8) & 255];
  const u32 = (value: number) => [...u16(value & 0xffff), ...u16(value >>> 16)];
  const record = (head: number, type: number, body: number[]) => [...u16(head), ...u16(type), ...u32(body.length), ...body];
  const drawn = (name: string) => {
    const label = [...name, '\0'].flatMap((letter) => u16(letter.charCodeAt(0)));
    const vertices = [...u16(2), ...u16(2), ...u16(8), ...new Array(16).fill(7)];
    const entries = [...u16(325 | 0x8000), ...u32(16), ...u16(385), ...u32(0xff), ...u16(896 | 0x8000), ...u32(label.length)];
    return record(15, 0xf004, [...record((0xfff << 4) | 2, 0xf00a, [...u32(1), ...u32(2)]), ...record((3 << 4) | 3, 0xf00b, [...entries, ...vertices, ...label])]);
  };
  const drawings = (first: string, second: string) => Uint8Array.from([...record(15, 0xf000, []), 0, ...record(15, 0xf002, [...drawn(first), ...drawn(second)])]);
  const result = nativeShapeDrawings(drawings('Round', 'Star'), shapes)!;
  const view = new DataView(result.buffer);
  assert.equal(result.length, 8 + 1 + view.getUint32(13, true) + 8);
  assert.equal(view.getUint16(25, true) >> 4, 2);
  assert.equal(view.getUint16(41, true) >> 4, 3);
  assert.equal(view.getUint16(49, true), 327);
  assert.equal(view.getInt32(51, true), 10800);
  assert.throws(() => nativeShapeDrawings(drawings('Star', 'Round'), shapes));
  assert.equal(nativeShapeDrawings(drawings('Round', 'Star'), shapes.slice(1)), undefined);
});

test('single shapes go to RTF through the VML Word wrote', async () => {
  const { withWrittenVml } = await import('../src/lib/docShapeTypes.ts');
  const block = (inner: string, vml = '<w:pict><v:shape/></w:pict>') => `<mc:AlternateContent><mc:Choice Requires="wps">${inner}</mc:Choice><mc:Fallback>${vml}</mc:Fallback></mc:AlternateContent>`;
  assert.equal(withWrittenVml(`a${block('<a:prstGeom prst="star5"/>')}b`), 'a<w:pict><v:shape/></w:pict>b');
  for (const kept of [block('<a:prstGeom prst="rect"/>'), block('<wpg:wgp/>'), block('<a:prstGeom prst="star5"/><w:txbxContent/>'), block('<a:prstGeom prst="star5"/>', '')]) assert.equal(withWrittenVml(kept), kept);
});

test('shapes in engine RTF float over text and keep their type', async () => {
  const { nativeRtfShapes } = await import('../src/lib/docShapeTypes.ts');
  const shape = (wrap: string, name: string) => `{\\shp{\\*\\shpinst\\shpleft1\\shptop-2${wrap}{\\sp{\\sn shapeType}{\\sv 0}}{\\sp{\\sn pVerticies}{\\sv 8;1;(0,0)}}{\\sp{\\sn wzName}{\\sv ${name}}}}}`;
  const result = nativeRtfShapes(`{\\rtf1 ${shape('', 'Star')} text ${shape('\\shpwr2', 'Other')}}`, [{ type: 12, name: 'Star' }]);
  assert.equal(result, `{\\rtf1 {\\shp{\\*\\shpinst\\shpleft1\\shptop-2\\shpwr3{\\sp{\\sn shapeType}{\\sv 12}}{\\sp{\\sn wzName}{\\sv Star}}}} text ${shape('\\shpwr2', 'Other')}}`);
});

test('groups and rounded text boxes keep their words in RTF', async () => {
  const { asPicture, isRoundedText, squareCorners } = await import('../src/lib/rtfShapes.ts');
  const rounded = '<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 5"/></a:avLst></a:prstGeom><w:txbxContent/>';
  assert.ok(isRoundedText(rounded));
  assert.equal(squareCorners(rounded), '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><w:txbxContent/>');
  const drawing = '<w:drawing><wp:anchor><wp:positionH relativeFrom="column"><wp:posOffset>9525</wp:posOffset></wp:positionH><wp:extent cx="1" cy="1"/><a:graphic><a:graphicData><wpg:wgp/></a:graphicData></a:graphic></wp:anchor></w:drawing>';
  const picture = asPicture(drawing, 'p1', [-1, 0, 100, 50]);
  assert.match(picture, /<wp:posOffset>0<\/wp:posOffset>.*<wp:extent cx="952500" cy="476250"\/>.*r:embed="p1"/);
  assert.ok(!picture.includes('wgp'));
});
