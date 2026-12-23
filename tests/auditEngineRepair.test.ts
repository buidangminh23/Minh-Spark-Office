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
