import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { mergePresentation } from '../src/lib/pptxPreserve';

async function build(width: number, height: number, text: string) {
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: 'CUSTOM', width, height });
  pptx.layout = 'CUSTOM';
  const slide = pptx.addSlide();
  slide.addText(text, { x: 0, y: 0, w: width, h: height / 2, fontSize: 40 });
  slide.addShape('rect', { x: width / 2, y: 0, w: width / 2, h: height, line: { color: '000000', width: 4 } });
  return new Uint8Array((await pptx.write({ outputType: 'arraybuffer' })) as ArrayBuffer);
}

test('regenerated slides are scaled to the slide size of the original deck', async () => {
  const original = await build(10, 5.625, 'original');
  const generated = await build(13.333, 7.5, 'edited');
  const merged = await JSZip.loadAsync(await mergePresentation(original, generated, [{ from: 'generated', index: 0 }]));
  const size = /<p:sldSz cx="(\d+)" cy="(\d+)"/.exec(await merged.file('ppt/presentation.xml')!.async('string'))!;
  const name = Object.keys(merged.files).find((path) => /^ppt\/slides\/kept\d+_slide\d+\.xml$/.test(path))!;
  const xml = await merged.file(name)!.async('string');
  const frames = [...xml.matchAll(/<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g)].filter((match) => Number(match[3]) > 0);
  assert.ok(frames.length >= 2);
  for (const [, x, y, cx, cy] of frames) {
    assert.ok(Number(x) + Number(cx) <= Number(size[1]) + 2, `x range ${x}+${cx} within ${size[1]}`);
    assert.ok(Number(y) + Number(cy) <= Number(size[2]) + 2, `y range ${y}+${cy} within ${size[2]}`);
  }
  assert.match(xml, /sz="3000"/);
  assert.match(xml, /<a:ln w="38100"/);
});

test('regenerated slides are untouched when both decks share one slide size', async () => {
  const original = await build(10, 5.625, 'original');
  const generated = await build(10, 5.625, 'edited');
  const generatedXml = await (await JSZip.loadAsync(generated)).file('ppt/slides/slide1.xml')!.async('string');
  const merged = await JSZip.loadAsync(await mergePresentation(original, generated, [{ from: 'generated', index: 0 }]));
  const name = Object.keys(merged.files).find((path) => /^ppt\/slides\/kept\d+_slide\d+\.xml$/.test(path))!;
  assert.equal(await merged.file(name)!.async('string'), generatedXml);
});

async function linkedDeck() {
  const pptx = new PptxGenJS();
  pptx.addSlide().addText('first', { x: 1, y: 1, w: 4, h: 1 });
  pptx.addSlide().addText('go back', { x: 1, y: 1, w: 4, h: 1, hyperlink: { slide: 1 } });
  return new Uint8Array((await pptx.write({ outputType: 'arraybuffer' })) as ArrayBuffer);
}

test('a regenerated slide that links to a kept original slide points at that slide, not at a stray copy', async () => {
  const original = await linkedDeck();
  const generated = await linkedDeck();
  const merged = await JSZip.loadAsync(await mergePresentation(original, generated, [{ from: 'source', index: 0 }, { from: 'generated', index: 1 }]));
  const slideParts = Object.keys(merged.files).filter((path) => /^ppt\/slides\/[^/]+\.xml$/.test(path));
  const presentation = await merged.file('ppt/presentation.xml')!.async('string');
  const listed = (presentation.match(/<p:sldId\b/g) ?? []).length;
  assert.equal(slideParts.length, listed, `slide parts ${slideParts.join(',')} are all in the slide list`);
  const edited = slideParts.find((path) => /kept\d+_slide2\.xml$/.test(path))!;
  const rels = await merged.file(edited.replace('slides/', 'slides/_rels/') + '.rels')!.async('string');
  assert.match(rels, /relationships\/slide" Target="(\/ppt\/slides\/slide1\.xml|slide1\.xml)"/);
  const types = await merged.file('[Content_Types].xml')!.async('string');
  for (const path of slideParts) assert.ok(types.includes(`PartName="/${path}"`));
});
