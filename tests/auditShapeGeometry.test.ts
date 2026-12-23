import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { parseXml } from '../src/lib/miniXml.ts';
import { buildPptxFile } from '../src/lib/pptxExport.ts';
import { importFromPptx } from '../src/lib/pptxImport.ts';
import { customGeometry, presetGeometry, presetNames } from '../src/lib/shapeGeometry.ts';
import { activeGeometry, parseSimplePath, shapeDrawing, shapeTextInset } from '../src/lib/slideShapes.ts';
import { buildStandaloneHtml } from '../src/lib/slideHtmlExport.ts';
import type { PresentationData, SlideElement } from '../src/lib/slideTypes.ts';

const deckOf = (elements: SlideElement[]): PresentationData => ({ title: 'Deck', aspectRatio: '16:9', slides: [{ id: 's1', elements }] }) as unknown as PresentationData;

async function deckWith(shape: string) {
  const base = await buildPptxFile(deckOf([{ id: 'a', type: 'shape', shapeType: 'circle', x: 10, y: 10, width: 20, height: 20, fill: '#FF0000' }]));
  const zip = await JSZip.loadAsync(base);
  const path = 'ppt/slides/slide1.xml';
  const xml = await zip.file(path)!.async('string');
  zip.file(path, xml.replace(/<p:sp>[\s\S]*<\/p:sp>/, () => shape));
  return zip.generateAsync({ type: 'arraybuffer' });
}

const shapeXml = (geometry: string, options = { line: '<a:ln w="12700"><a:solidFill><a:srgbClr val="112233"/></a:solidFill></a:ln>', cy: 914400 }) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="4" name="S"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="1828800" cy="${options.cy}"/></a:xfrm>${geometry}<a:solidFill><a:srgbClr val="44AA66"/></a:solidFill>${options.line}</p:spPr></p:sp>`;

test('every Office preset shape produces finite drawable paths', () => {
  const names = presetNames();
  assert.equal(names.length, 187);
  for (const name of names) {
    for (const [width, height] of [[200, 100], [100, 200], [300, 1]]) {
      const geometry = presetGeometry(name, width, height);
      if (height === 1 && !geometry) continue;
      assert.ok(geometry, name);
      for (const path of geometry.paths) {
        assert.doesNotMatch(path.d, /NaN|Infinity|undefined|e[+-]/, name);
        for (const command of parseSimplePath(path.d)) {
          const expected = { M: 2, L: 2, C: 6, Q: 4, Z: 0 }[command.type];
          assert.equal(command.points.length, expected, `${name} ${path.d}`);
        }
      }
    }
  }
});

test('adjust handles and aspect ratio shape the outline', () => {
  const corner = (width: number, adjust?: Record<string, number>) => parseSimplePath(presetGeometry('roundRect', width, 100, adjust)!.paths[0].d)[0].points[1];
  assert.ok(Math.abs(corner(100) - 16.667) < 0.01);
  assert.equal(corner(100, { adj: 50000 }), 50);
  assert.equal(corner(100, { adj: 0 }), 0);
  const arc = presetGeometry('arc', 100, 100)!;
  assert.deepEqual(arc.paths.map((path) => [path.tone, path.outline]), [[undefined, false], ['none', undefined]]);
  assert.match(arc.paths[1].d, /^M50 0C[\d. ]+ 100 50$/);
});

test('an elliptical arc uses the visual angle that Office uses', () => {
  const xml = parseXml('<a:custGeom><a:pathLst><a:path><a:moveTo><a:pt x="r" y="vc"/></a:moveTo><a:arcTo wR="wd2" hR="hd2" stAng="0" swAng="cd8"/></a:path></a:pathLst></a:custGeom>');
  const last = parseSimplePath(customGeometry(xml.children[0], 400, 100)!.paths[0].d).at(-1)!.points;
  const x = (last[4] / 100) * 400 - 200;
  const y = (last[5] / 100) * 100 - 50;
  assert.ok(Math.abs(x - y) < 0.05, `${x} ${y}`);
});

test('custom geometry keeps separate fills, outlines and guide formulas', () => {
  const xml = parseXml('<a:custGeom><a:gdLst><a:gd name="mid" fmla="*/ w 1 4"/></a:gdLst><a:pathLst><a:path stroke="0"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="mid" y="h"/></a:lnTo><a:close/></a:path><a:path w="10" h="10" fill="none"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="5" y="10"/></a:lnTo></a:path></a:pathLst></a:custGeom>');
  assert.deepEqual(customGeometry(xml.children[0], 200, 100)!.paths, [{ d: 'M0 0L25 100Z', outline: false }, { d: 'M0 0L50 100', tone: 'none' }]);
});

test('shapes without a gallery entry keep their real outline through import and export', async () => {
  const source = await deckWith(shapeXml('<a:prstGeom prst="leftBrace"><a:avLst><a:gd name="adj1" fmla="val 20000"/></a:avLst></a:prstGeom>'));
  const deck = await importFromPptx(source, 'a.pptx');
  const el = deck.slides[0].elements[0];
  assert.equal(el.shapeType, 'custom');
  assert.equal(el.geometry?.prst, 'leftBrace');
  assert.equal(shapeDrawing(el).paths.length, 2);
  assert.match(shapeTextInset(el) ?? '', /%/);
  const zip = await JSZip.loadAsync(await buildPptxFile(deck));
  const xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
  assert.match(xml, /<a:prstGeom prst="leftBrace"><a:avLst><a:gd name="adj1" fmla="val 20000"\/><\/a:avLst><\/a:prstGeom>/);
  assert.match(buildStandaloneHtml(deck), /M100 100C/);
});

test('picking another shape drops the imported outline', () => {
  const geometry = { shapeType: 'custom', ...presetGeometry('leftBrace', 10, 10)! };
  assert.ok(activeGeometry({ shapeType: 'custom', geometry }));
  assert.equal(activeGeometry({ shapeType: 'heart', geometry }), undefined);
});

test('multi path custom geometry survives a round trip', async () => {
  const paths = '<a:custGeom><a:avLst/><a:gdLst/><a:pathLst><a:path w="100" h="100" stroke="0"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="100" y="50"/></a:lnTo><a:lnTo><a:pt x="0" y="100"/></a:lnTo><a:close/></a:path><a:path w="100" h="100" fill="none"><a:moveTo><a:pt x="10" y="10"/></a:moveTo><a:lnTo><a:pt x="90" y="90"/></a:lnTo></a:path></a:pathLst></a:custGeom>';
  const first = await importFromPptx(await deckWith(shapeXml(paths)), 'a.pptx');
  const bytes = await buildPptxFile(first);
  const second = await importFromPptx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 'b.pptx');
  assert.deepEqual(second.slides[0].elements[0].geometry, first.slides[0].elements[0].geometry);
});

test('elbow connectors keep their bend and arrow heads', async () => {
  const line = '<a:ln w="12700"><a:solidFill><a:srgbClr val="112233"/></a:solidFill><a:tailEnd type="triangle"/></a:ln>';
  const xml = shapeXml('<a:prstGeom prst="bentConnector3"><a:avLst/></a:prstGeom>', { line, cy: 914400 }).replace('<a:solidFill><a:srgbClr val="44AA66"/></a:solidFill>', '');
  const connector = xml.replace('<p:sp>', '<p:cxnSp>').replace('</p:sp>', '</p:cxnSp>').replace('<p:nvSpPr>', '<p:nvCxnSpPr>').replace('</p:nvSpPr>', '</p:nvCxnSpPr>').replace('<p:cNvSpPr/>', '<p:cNvCxnSpPr/>');
  const deck = await importFromPptx(await deckWith(connector), 'a.pptx');
  const geometry = deck.slides[0].elements[0].geometry!;
  assert.equal(geometry.paths[0].d, 'M0 0L50 0L50 100L100 100');
  assert.equal(geometry.paths[1].tone, 'stroke');
  assert.match(geometry.paths[1].d, /^M100 100L/);
  const xmlOut = await (await JSZip.loadAsync(await buildPptxFile(deck))).file('ppt/slides/slide1.xml')!.async('string');
  assert.match(xmlOut, /prst="bentConnector3"/);
  assert.match(xmlOut, /<a:tailEnd type="triangle"/);
});
