import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import type { PresentationData, SlideData, SlideElement } from '../src/lib/slideTypes.ts';
import { buildPptxFile } from '../src/lib/pptxExport.ts';
import { importPptxDetailed } from '../src/lib/pptxImport.ts';
import { mergePresentation, planSlides } from '../src/lib/pptxPreserve.ts';
import { contentSignature } from '../src/lib/sourceFiles.ts';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SLIDE = 'ppt/slides/slide1.xml';
let counter = 0;
const element = (patch: Partial<SlideElement>): SlideElement => ({ id: `e${++counter}`, type: 'shape', x: 10, y: 10, width: 20, height: 20, ...patch }) as SlideElement;
const slideOf = (elements: SlideElement[], patch: Partial<SlideData> = {}): SlideData => ({ id: `s${++counter}`, layout: 'blank', background: { type: 'solid', value: '#FFFFFF' }, elements, notes: '', transition: { type: 'none', duration: 0.5 }, ...patch }) as SlideData;
const deckOf = (slides: SlideData[]): PresentationData => ({ aspectRatio: '16:9', themeId: 't', title: 'T', slides }) as PresentationData;
const open = async (bytes: Uint8Array) => (await importPptxDetailed(new Uint8Array(bytes).buffer as ArrayBuffer, 'x.pptx')).presentation;
const part = async (bytes: Uint8Array, path: string) => (await JSZip.loadAsync(bytes)).file(path)!.async('string');
const edit = async (bytes: Uint8Array, path: string, change: (xml: string) => string) => {
  const zip = await JSZip.loadAsync(bytes);
  zip.file(path, change(await zip.file(path)!.async('string')));
  return zip.generateAsync({ type: 'uint8array' });
};
const append = (bytes: Uint8Array, path: string, xml: string) => edit(bytes, path, (source) => source.replace('</p:spTree>', `${xml}</p:spTree>`));
const FRAME = '<a:xfrm><a:off x="1000000" y="1000000"/><a:ext cx="3000000" cy="1500000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
const shape = (id: number, properties: string, body: string, placeholder = '') => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="S${id}"/><p:cNvSpPr/><p:nvPr>${placeholder}</p:nvPr></p:nvSpPr><p:spPr>${properties}</p:spPr><p:txBody><a:bodyPr/>${body}</p:txBody></p:sp>`;
const pictureDeck = () => buildPptxFile(deckOf([slideOf([element({ type: 'image', src: PNG, objectFit: 'fill', opacity: 0.4 })])]));
const embedId = async (bytes: Uint8Array) => /r:embed="(rId\d+)"/.exec(await part(bytes, SLIDE))![1];

const linkedDeck = async () => {
  const second = slideOf([element({ type: 'text', text: 'Section one' })], { notes: 'n' });
  const third = slideOf([element({ type: 'text', text: 'Three' })]);
  const first = slideOf([element({ type: 'text', text: 'Agenda', link: { kind: 'slide', slideId: second.id } })]);
  const built = await buildPptxFile(deckOf([first, second, third]));
  const relationships = await part(built, 'ppt/_rels/presentation.xml.rels');
  const relOf = (number: number) => /Id="([^"]+)"/.exec(new RegExp(`<Relationship [^>]*slides/slide${number}\\.xml[^>]*>`).exec(relationships)![0])![1];
  return edit(built, 'ppt/presentation.xml', (xml) => xml.replace(/(<p:defaultTextStyle)/, `<p:custShowLst><p:custShow name="Short" id="0"><p:sldLst><p:sld r:id="${relOf(2)}"/><p:sld r:id="${relOf(3)}"/></p:sldLst></p:custShow></p:custShowLst>$1`));
};
const saved = async (source: Uint8Array, change: (slides: SlideData[]) => void) => {
  const original = await open(source);
  const current = structuredClone(original);
  change(current.slides);
  const signatures = (deck: PresentationData) => deck.slides.map((slide) => contentSignature(slide));
  const bytes = await mergePresentation(source, await buildPptxFile(current), planSlides(signatures(original), signatures(current)));
  const zip = await JSZip.loadAsync(bytes);
  const dangling: string[] = [];
  for (const path of Object.keys(zip.files).filter((name) => name.endsWith('.rels'))) {
    const owner = path.replace('_rels/', '').replace(/\.rels$/, '');
    for (const [tag] of (await zip.file(path)!.async('string')).matchAll(/<Relationship\b[^>]*>/g)) {
      if (tag.includes('TargetMode="External"')) continue;
      const target = new URL(/Target="([^"]*)"/.exec(tag)![1], `http://x/${owner}`).pathname.slice(1);
      if (!zip.file(target)) dangling.push(`${path} ${target}`);
    }
  }
  const presentation = await zip.file('ppt/presentation.xml')!.async('string');
  const relationships = await zip.file('ppt/_rels/presentation.xml.rels')!.async('string');
  for (const [, id] of presentation.matchAll(/r:id="([^"]+)"/g)) if (!relationships.includes(`Id="${id}"`)) dangling.push(id);
  return { deck: await open(bytes), dangling, zip, presentation };
};

test('editing a linked slide keeps links and custom shows pointing at it', async () => {
  const result = await saved(await linkedDeck(), (slides) => { slides[1].elements[0].text = 'Section one edited'; });
  assert.deepEqual(result.dangling, []);
  assert.equal(result.deck.slides[0].elements[0].link?.slideId, result.deck.slides[1].id);
  assert.equal(result.deck.slides[1].elements[0].text, 'Section one edited');
  assert.equal((result.presentation.match(/<p:sld /g) ?? []).length, 2);
  assert.equal(new Set([...result.presentation.matchAll(/<p:sldId [^>]*\bid="(\d+)"/g)].map((match) => match[1])).size, 3);
});

test('deleting a linked slide drops its links and custom show entry', async () => {
  const result = await saved(await linkedDeck(), (slides) => { slides.splice(1, 1); });
  assert.deepEqual(result.dangling, []);
  assert.equal(result.deck.slides.length, 2);
  assert.equal(result.deck.slides[0].elements[0].link, undefined);
  assert.doesNotMatch(await result.zip.file(SLIDE)!.async('string'), /hlinkClick/);
  assert.equal((result.presentation.match(/<p:sld /g) ?? []).length, 1);
});

test('replacing a slide by an unrelated one does not inherit its links', async () => {
  const result = await saved(await linkedDeck(), (slides) => { slides.splice(1, 1, slideOf([element({ type: 'text', text: 'New' })])); });
  assert.deepEqual(result.dangling, []);
  assert.equal(result.deck.slides[0].elements[0].link, undefined);
  assert.equal((result.presentation.match(/<p:sld /g) ?? []).length, 1);
});

test('a picture filled shape keeps its text', async () => {
  const base = await pictureDeck();
  const fill = `${FRAME}<a:blipFill><a:blip r:embed="${await embedId(base)}"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>`;
  const elements = (await open(await append(base, SLIDE, shape(50, fill, '<a:p><a:r><a:t>On picture</a:t></a:r></a:p>')))).slides[0].elements.slice(1);
  assert.deepEqual(elements.map((item) => [item.type, item.text, item.verticalAlign]), [['image', undefined, undefined], ['text', 'On picture', 'middle']]);
  assert.ok(elements[0].groupId);
  assert.equal(elements[0].groupId, elements[1].groupId);
  assert.equal(new Set(elements.map((item) => item.id)).size, 2);
  const bare = (await open(await append(base, SLIDE, shape(50, fill, '<a:p/>')))).slides[0].elements.slice(1);
  assert.deepEqual(bare.map((item) => [item.type, item.groupId]), [['image', undefined]]);
});

test('a picture placeholder takes its frame from the layout', async () => {
  const base = await pictureDeck();
  const layout = `ppt/slideLayouts/${/slideLayout\d+\.xml/.exec(await part(base, 'ppt/slides/_rels/slide1.xml.rels'))![0]}`;
  const withLayout = await append(base, layout, shape(70, FRAME, '<a:p/>', '<p:ph type="pic" idx="13"/>'));
  const picture = `<p:pic><p:nvPicPr><p:cNvPr id="80" name="P" descr="photo"/><p:cNvPicPr/><p:nvPr><p:ph type="pic" idx="13"/></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="${await embedId(base)}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr/></p:pic>`;
  const image = (await open(await append(withLayout, SLIDE, picture))).slides[0].elements.find((item) => item.alt === 'photo');
  assert.equal(image?.type, 'image');
  assert.ok(image!.width > 5);
});

test('picture and text transparency survive a round trip', async () => {
  const deck = deckOf([slideOf([element({ type: 'image', src: PNG, objectFit: 'fill', opacity: 0.4 }), element({ type: 'text', text: 'Faded', color: '#FF0000', opacity: 0.5 })])]);
  const bytes = await buildPptxFile(deck);
  assert.match(await part(bytes, SLIDE), /<a:srgbClr val="FF0000"><a:alpha val="50000"\/>/);
  const back = await open(bytes);
  assert.equal(back.slides[0].elements[0].opacity, 0.4);
  assert.match(await part(await buildPptxFile(back), SLIDE), /<a:srgbClr val="FF0000"><a:alpha val="50000"\/>/);
  assert.doesNotMatch(await part(await buildPptxFile(deckOf([slideOf([element({ type: 'text', text: 'Solid', color: '#FF0000' })])])), SLIDE), /<a:alpha/);
});

test('line breaks in table cells and notes are kept', async () => {
  const base = await buildPptxFile(deckOf([slideOf([], { notes: 'QQQ' })]));
  const table = '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="60" name="T"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="3000000" cy="1000000"/></p:xfrm><a:graphic><a:graphicData uri="t"><a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="3000000"/></a:tblGrid><a:tr h="1000000"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Doanh thu</a:t></a:r><a:br/><a:r><a:t>quý 1</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>';
  const bytes = await edit(await append(base, SLIDE, table), 'ppt/notesSlides/notesSlide1.xml', (xml) => xml.replace(/<a:r>((?:(?!<\/a:r>).)*)QQQ<\/a:t><\/a:r>/s, '<a:r><a:t>Hello</a:t></a:r><a:br/><a:r><a:t>Today</a:t></a:r>'));
  const slide = (await open(bytes)).slides[0];
  assert.deepEqual(slide.elements.find((item) => item.type === 'table')?.tableData, [['Doanh thu\nquý 1']]);
  assert.equal(slide.notes, 'Hello\nToday');
});

const chartDeck = (patch: Partial<SlideElement>) => buildPptxFile(deckOf([slideOf([element({ type: 'chart', chartType: 'bar', chartTitle: 'C', chartCategories: ['a', 'b'], chartSeries: [{ name: 's', values: [10, 40], color: '#112233' }], ...patch })])]));
const chartXml = async (bytes: Uint8Array) => {
  const zip = await JSZip.loadAsync(bytes);
  return zip.file(zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0].name)!.async('string');
};

test('a horizontal bar chart exports its value axis from the horizontal axis', async () => {
  const bytes = await chartDeck({ chartXAxis: { title: 'Triệu đồng', min: 0, max: 80, majorUnit: 20 }, chartYAxis: { title: 'Quý' } });
  const xml = await chartXml(bytes);
  assert.match(/<c:valAx>[\s\S]*?<\/c:valAx>/.exec(xml)![0], /<c:max val="80"\/>[\s\S]*Triệu đồng/);
  assert.match(/<c:catAx>[\s\S]*?<\/c:catAx>/.exec(xml)![0], /Quý/);
  const back = (await open(bytes)).slides[0].elements[0];
  assert.deepEqual([back.chartXAxis?.title, back.chartXAxis?.max, back.chartYAxis?.title], ['Triệu đồng', 80, 'Quý']);
});

test('a pie chart exports one palette colour per slice and a legend', async () => {
  const values = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const xml = await chartXml(await chartDeck({ chartType: 'pie', chartCategories: values.map(String), chartSeries: [{ name: 's', values }] }));
  const colors = [...xml.matchAll(/<c:dPt>[\s\S]*?<a:srgbClr val="(\w+)"/g)].map((match) => match[1]);
  assert.deepEqual(colors, ['0284C7', '16A34A', 'F59E0B', 'DC2626', '7C3AED', '0D9488', 'DB2777', '64748B', '0284C7']);
  assert.match(xml, /<c:legend>/);
  assert.doesNotMatch(await chartXml(await chartDeck({ chartType: 'pie', chartLegend: false })), /<c:legend>/);
});

test('date categories stored as serials are read as dates', async () => {
  const bytes = await chartDeck({ chartType: 'column' });
  const name = Object.keys((await JSZip.loadAsync(bytes)).files).find((path) => /^ppt\/charts\/chart\d+\.xml$/.test(path))!;
  const dated = await edit(bytes, name, (xml) => xml.replace(/<c:cat>[\s\S]*?<\/c:cat>/g, '<c:cat><c:numRef><c:f>S!$A$2:$A$3</c:f><c:numCache><c:formatCode>m/d/yyyy</c:formatCode><c:ptCount val="2"/><c:pt idx="0"><c:v>45658</c:v></c:pt><c:pt idx="1"><c:v>45689</c:v></c:pt></c:numCache></c:numRef></c:cat>'));
  assert.deepEqual((await open(dated)).slides[0].elements[0].chartCategories, ['01/01/2025', '01/02/2025']);
});

test('rotated ink keeps its angle', async () => {
  const back = await buildPptxFile(deckOf([slideOf([element({ type: 'ink', inkPoints: [0, 0, 50, 50, 100, 0], rotation: 30 })])]));
  assert.match(await part(back, SLIDE), /<a:xfrm[^>]*\brot="1800000"/);
});
