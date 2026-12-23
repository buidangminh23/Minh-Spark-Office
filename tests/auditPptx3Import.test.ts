import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { applyColorModifier } from '../src/lib/ooxmlColor';
import { importPptxDetailed } from '../src/lib/pptxImport';
import { mergePresentation } from '../src/lib/pptxPreserve';
import { planSections, readSectionList, withSectionList } from '../src/lib/pptxSections';

const channels = (hex: string) => [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16));

async function simple(count: number, edit?: (xml: string) => string, slideEdit?: (xml: string) => string) {
  const pptx = new PptxGenJS();
  for (let index = 0; index < count; index += 1) pptx.addSlide().addText(`Slide ${index + 1}`, { x: 1, y: 1, w: 4, h: 1 });
  const zip = await JSZip.loadAsync((await pptx.write({ outputType: 'arraybuffer' })) as ArrayBuffer);
  const change = async (path: string, apply?: (xml: string) => string) => apply && zip.file(path, apply(await zip.file(path)!.async('string')));
  await change('ppt/presentation.xml', edit);
  await change('ppt/slides/slide1.xml', slideEdit);
  return zip.generateAsync({ type: 'uint8array' });
}
const load = async (bytes: Uint8Array) => (await importPptxDetailed(new Uint8Array(bytes).buffer as ArrayBuffer, 'x.pptx')).presentation;

test('shade is computed in linear light as PowerPoint does', () => {
  const shaded = applyColorModifier([0x44, 0x72, 0xc4], { name: 'shade', val: '50000' });
  channels('2F528F').forEach((value, index) => assert.ok(Math.abs(shaded[index] - value) <= 1.5, String(shaded)));
});

test('a clickable shape written by hand keeps its action', async () => {
  const bytes = await simple(1, undefined, (xml) => xml.replace(/<p:cNvPr id="2" name="([^"]*)"[^>]*?(?:\/>|>\s*<\/p:cNvPr>)/, '<p:cNvPr id="2" name="$1"><a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=lastslide"/></p:cNvPr>'));
  assert.deepEqual((await load(bytes)).slides[0].elements[0].link, { kind: 'last' });
});

test('sections of a deck are read', async () => {
  const bytes = await simple(3, (xml) => withSectionList(xml, [{ name: 'A & B', slides: [0] }, { name: 'C', slides: [1, 2] }], [256, 257, 258]));
  const deck = await load(bytes);
  assert.deepEqual(deck.sections?.map((section) => section.name), ['A & B', 'C']);
  assert.deepEqual(deck.slides.map((slide) => deck.sections?.findIndex((section) => section.id === slide.sectionId)), [0, 1, 1]);
});

test('reordering slides across sections rewrites the section list in slide order and keeps section ids', async () => {
  const original = await simple(4, (xml) => withSectionList(xml, [{ name: 'Một', id: '{11111111-1111-4111-A111-111111111111}', slides: [0, 1] }, { name: 'Hai', id: '{22222222-2222-4222-A222-222222222222}', slides: [2, 3] }], [256, 257, 258, 259]));
  const generated = await simple(4);
  const plan = [3, 0, 1].map((index) => ({ from: 'source' as const, index }));
  const zip = await JSZip.loadAsync(await mergePresentation(original, generated, [...plan, { from: 'generated', index: 3 }]));
  const xml = await zip.file('ppt/presentation.xml')!.async('string');
  const order = [...xml.matchAll(/<p:sldId\b[^>]*\bid="(\d+)"/g)].map((match) => Number(match[1]));
  const sections = readSectionList(xml);
  assert.deepEqual(sections.flatMap((section) => section.slideIds), order);
  assert.deepEqual(new Set(sections.map((section) => section.id).filter((id) => /^\{(1|2)\1/.test(id))).size, 2);
});

test('a slide moved between sections goes to one contiguous section', () => {
  const plans = planSections([{ name: 'A' }, { name: 'B' }], [0, 1, 0, 1]);
  assert.deepEqual(plans.flatMap((plan) => plan.slides), [0, 1, 2, 3]);
});
