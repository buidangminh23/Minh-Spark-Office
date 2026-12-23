import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { buildPptxFile } from '../src/lib/pptxExport.ts';
import type { PresentationData, SlideElement } from '../src/lib/slideTypes.ts';

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const element = (overrides: Partial<SlideElement> & Pick<SlideElement, 'id' | 'type'>): SlideElement => ({ x: 10, y: 10, width: 30, height: 20, ...overrides });

const deckOf = (elements: SlideElement[]): PresentationData => ({
  aspectRatio: '16:9',
  themeId: 'office-classic',
  title: 'Audit',
  slides: [{ id: 's1', layout: 'blank', background: { type: 'solid', value: '#FFFFFF' }, elements }],
});

async function slideXml(deck: PresentationData) {
  const zip = await JSZip.loadAsync(await buildPptxFile(deck));
  return zip.file('ppt/slides/slide1.xml')!.async('string');
}

test('every shape id on a slide is unique even when a table shares the slide with other shapes', async () => {
  const xml = await slideXml(deckOf([
    element({ id: 'a', type: 'text', text: 'first' }),
    element({ id: 'b', type: 'table', tableData: [['1', '2'], ['3', '4']] }),
    element({ id: 'c', type: 'text', text: 'last' }),
  ]));
  const ids = [...xml.matchAll(/<p:cNvPr id="(\d+)"/g)].map((match) => match[1]);
  assert.ok(ids.length >= 4);
  assert.equal(new Set(ids).size, ids.length, `ids ${ids.join(',')}`);
});

test('a paragraph written as several runs carries a single paragraph properties element', async () => {
  const xml = await slideXml(deckOf([
    element({ id: 'a', type: 'text', text: 'Open the site now', textLinks: [{ start: 5, text: 'the site', url: 'https://example.com/' }] }),
  ]));
  const paragraphs = [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)].map((match) => match[1]);
  assert.ok(paragraphs.some((body) => (body.match(/<a:r>/g) ?? []).length >= 3));
  for (const body of paragraphs) {
    assert.ok((body.match(/<a:pPr\b/g) ?? []).length <= 1, body.slice(0, 200));
    if (body.includes('<a:pPr')) assert.ok(body.startsWith('<a:pPr'));
  }
});

test('a cropped image is exported with a source rectangle and a frame matching the visible part', async () => {
  const xml = await slideXml(deckOf([
    element({ id: 'a', type: 'image', src: PIXEL, x: 10, y: 20, width: 40, height: 50, crop: { top: 10, right: 20, bottom: 30, left: 5 } }),
  ]));
  assert.match(xml, /<a:srcRect l="5000" r="20000" t="10000" b="30000"\/>/);
  const frame = /<p:pic>[\s\S]*?<a:off x="(\d+)" y="(\d+)"\/>\s*<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(xml)!;
  const widthEmu = 12192000;
  const heightEmu = 6858000;
  const near = (actual: string, expected: number) => assert.ok(Math.abs(Number(actual) - expected) <= 100, `${actual} vs ${expected}`);
  near(frame[1], widthEmu * (0.1 + 0.4 * 0.05));
  near(frame[2], heightEmu * (0.2 + 0.5 * 0.1));
  near(frame[3], widthEmu * 0.4 * 0.75);
  near(frame[4], heightEmu * 0.5 * 0.6);
});

test('entrance animations are written as timing XML that targets the exported shapes and reads back', async () => {
  const { importFromPptx } = await import('../src/lib/pptxImport.ts');
  const animation = (id: string, trigger: 'on-click' | 'with-previous' | 'after-previous', order: number, type = 'fade-in') => ({ id, type, category: 'entrance' as const, duration: 0.8, delay: 0, trigger, order });
  const deck = deckOf([
    element({ id: 'a', type: 'text', text: 'first', animations: [animation('x1', 'on-click', 1)] }),
    element({ id: 'b', type: 'table', tableData: [['1']], animations: [animation('x2', 'with-previous', 2)] }),
    element({ id: 'c', type: 'shape', shapeType: 'rectangle', animations: [animation('x3', 'on-click', 3, 'appear')] }),
  ]);
  const bytes = await buildPptxFile(deck);
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
  const ids = new Set([...xml.matchAll(/<p:cNvPr id="(\d+)"/g)].map((match) => match[1]));
  const targets = [...xml.matchAll(/<p:spTgt spid="(\d+)"/g)].map((match) => match[1]);
  assert.ok(targets.length >= 3);
  for (const target of targets) assert.ok(ids.has(target), `spid ${target} exists`);
  assert.doesNotMatch(xml, /MinhAnim/);
  assert.ok(xml.indexOf('</p:clrMapOvr>') < xml.indexOf('<p:timing>'));
  const ctn = [...xml.matchAll(/<p:cTn id="(\d+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ctn).size, ctn.length);
  const back = await importFromPptx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 'a.pptx');
  const read = back.slides[0].elements.map((item) => item.animations?.map((entry) => `${entry.type}:${entry.trigger}`));
  assert.deepEqual(read.filter(Boolean), [['fade-in:on-click'], ['fade-in:with-previous'], ['appear:on-click']]);
});
