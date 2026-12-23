import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { buildPptxFile, transitionXml } from '../src/lib/pptxExport';
import { importPptxDetailed } from '../src/lib/pptxImport';
import type { PresentationData, SlideData, SlideElement } from '../src/lib/slideTypes';

let counter = 0;
const element = (props: Partial<SlideElement>): SlideElement => ({ id: `e${(counter += 1)}`, type: 'shape', x: 10, y: 10, width: 20, height: 20, ...props });
const slide = (elements: SlideElement[], props: Partial<SlideData> = {}): SlideData => ({ id: `s${(counter += 1)}`, layout: 'blank', background: { type: 'solid', value: '#FFFFFF' }, elements, notes: '', transition: { type: 'none', duration: 0.5 }, ...props });
const deck = (slides: SlideData[], props: Partial<PresentationData> = {}): PresentationData => ({ aspectRatio: '16:9', themeId: 't', title: 'T', slides, ...props });
const open = async (presentation: PresentationData) => {
  const bytes = await buildPptxFile(presentation);
  const zip = await JSZip.loadAsync(bytes);
  const part = (path: string) => zip.file(path)!.async('string');
  const back = async () => (await importPptxDetailed(new Uint8Array(bytes).buffer as ArrayBuffer, 'x.pptx')).presentation;
  return { part, back, zip };
};

test('merged table cells survive export and import', async () => {
  const tableMerges = [{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }, { row: 1, col: 1, rowSpan: 2, colSpan: 2 }];
  const { part, back } = await open(deck([slide([element({ type: 'table', tableData: [['A', '', 'C'], ['D', 'E', ''], ['G', '', '']], tableRows: 3, tableCols: 3, tableMerges })])]));
  const xml = await part('ppt/slides/slide1.xml');
  assert.match(xml, /gridSpan="2"/);
  assert.match(xml, /rowSpan="2"/);
  assert.deepEqual((await back()).slides[0].elements[0].tableMerges, tableMerges);
});

test('a link on a whole shape or picture survives export and import', async () => {
  const target = slide([]);
  const links = [
    { kind: 'url', url: 'https://example.com/?a=1&b=2', tooltip: 'x "y"' },
    { kind: 'next' }, { kind: 'end' },
    { kind: 'email', url: 'a@b.vn' },
    { kind: 'slide', slideId: target.id },
  ] as const;
  const { back } = await open(deck([slide(links.map((link, index) => element({ link, x: index * 15, text: 'x' }))), target]));
  const result = await back();
  assert.deepEqual(result.slides[0].elements.map((item) => item.link), [
    { kind: 'url', url: 'https://example.com/?a=1&b=2', tooltip: 'x "y"' }, { kind: 'next' }, { kind: 'end' },
    { kind: 'email', url: 'mailto:a@b.vn' }, { kind: 'slide', slideId: result.slides[1].id },
  ]);
});

test('an unsafe shape link is never written', async () => {
  const { zip } = await open(deck([slide([element({ link: { kind: 'url', url: 'javascript:alert(1)' } })])]));
  for (const name of Object.keys(zip.files).filter((path) => /slides\//.test(path) && !zip.files[path].dir)) assert.doesNotMatch(await zip.file(name)!.async('string'), /javascript:/);
});

test('exit, emphasis and motion path animations are exported with their class and read back', async () => {
  const kinds = [['fly-out', 'exit'], ['spin', 'emphasis'], ['path-line-right', 'motion-path']] as const;
  const { part, back } = await open(deck([slide(kinds.map(([type, category], order) => element({ text: type, animations: [{ id: type, type, category, duration: 1, delay: 0, trigger: 'on-click', order }] })))]));
  const xml = await part('ppt/slides/slide1.xml');
  for (const name of ['exit', 'emph', 'path']) assert.match(xml, new RegExp(`presetClass="${name}"`));
  assert.deepEqual((await back()).slides[0].elements.map((item) => item.animations?.[0].category), kinds.map(([, category]) => category));
});

test('an animation started by clicking another shape keeps its trigger', async () => {
  const button = element({ text: 'button' });
  const moved = element({ x: 50, animations: [{ id: 'a', type: 'fade-in', category: 'entrance', duration: 1, delay: 0, trigger: 'on-click', order: 1, triggerElementId: button.id }] });
  const elements = (await (await open(deck([slide([button, moved])]))).back()).slides[0].elements;
  assert.equal(elements[1].animations?.[0].triggerElementId, elements[0].id);
});

test('grouped shapes stay one group and keep their positions', async () => {
  const { part, back } = await open(deck([slide([element({ groupId: 'g', text: 'a' }), element({ groupId: 'g', text: 'b', x: 50, rotation: 30 })])]));
  assert.equal((await part('ppt/slides/slide1.xml')).match(/<p:grpSp>/g)?.length, 1);
  const elements = (await back()).slides[0].elements;
  assert.ok(elements[0].groupId && elements[0].groupId === elements[1].groupId);
  assert.deepEqual(elements.map(({ x, y, width, rotation }) => [x, y, width, rotation ?? 0]), [[10, 10, 20, 0], [50, 10, 20, 30]]);
});

test('gradients of shapes and backgrounds are exported as gradients instead of an average colour', async () => {
  const { back } = await open(deck([slide([element({ fillType: 'gradient', gradient: 'linear-gradient(90deg, #FF0000 0%, #0000FF 100%)' })], { background: { type: 'gradient', value: 'linear-gradient(135deg, #EEEEFF 0%, #FFEEEE 100%)' } })]));
  const result = (await back()).slides[0];
  assert.equal(result.elements[0].gradient, 'linear-gradient(90deg, #FF0000 0%, #0000FF 100%)');
  assert.equal(result.background.value, 'linear-gradient(135deg, #EEEEFF 0%, #FFEEEE 100%)');
});

test('list formatting set on the text box becomes real bullets', async () => {
  const { part } = await open(deck([slide([element({ type: 'text', text: 'a\nb', isBullet: true, bulletStyle: 'number', fieldFormat: 'a)' }), element({ type: 'text', text: 'c', isBullet: true, bulletStyle: 'check' })])]));
  const xml = await part('ppt/slides/slide1.xml');
  assert.equal(xml.match(/<a:buAutoNum type="alphaLcParenR"/g)?.length, 2);
  assert.match(xml, /<a:buChar char="&#x2714;"/);
});

test('word art, highlight, columns, direction and slide number fields survive a round trip', async () => {
  const styled = { textGradient: 'linear-gradient(90deg, #F97316 0%, #7C3AED 100%)', textOutline: '#000000', textColumns: 2, textDirection: 'rotate-270', altText: 'mô tả', name: '!!tên' } as const;
  const { back } = await open(deck([slide([element({ type: 'text', text: 'WA', ...styled }), element({ type: 'text', text: 'h', highlight: '#FFFF00', textDecoration: 'underline', strikethrough: true }), element({ type: 'text', text: '?', field: 'slide-number' })])]));
  const [art, marked, number] = (await back()).slides[0].elements;
  for (const [key, value] of Object.entries(styled)) assert.equal(art[key as keyof SlideElement], value, key);
  assert.equal(marked.highlight, '#FFFF00');
  assert.equal(marked.strikethrough, true);
  assert.equal(number.field, 'slide-number');
  assert.equal(number.text, '1');
});

test('header, footer, date and slide number are exported', async () => {
  const { back } = await open(deck([slide([]), slide([])], { slideMaster: { enabled: true, headerText: 'Đầu', footerText: 'Chân', showSlideNumber: true } as PresentationData['slideMaster'] }));
  const result = await back();
  assert.deepEqual(result.slides[1].elements.map((item) => item.text), ['Đầu']);
  assert.deepEqual(result.headerFooter, { showDate: false, showFooter: true, showSlideNumber: true, footerText: 'Chân' });
});

test('icons, objects and cameras are never dropped silently', async () => {
  const { back } = await open(deck([slide([element({ type: 'icon', iconName: 'star' }), element({ type: 'object', objectData: { name: 'a.xlsx', mime: 'x', url: 'data:,', size: 1 } as SlideElement['objectData'] }), element({ type: 'cameo' })])]));
  assert.equal((await back()).slides[0].elements.length, 3);
});

test('a cover picture is cropped to its frame instead of being stretched', async () => {
  const png = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(png);
  png.writeUInt32BE(400, 16);
  png.writeUInt32BE(100, 20);
  const { part } = await open(deck([slide([element({ type: 'image', src: `data:image/png;base64,${png.toString('base64')}`, width: 10, height: 40 })])]));
  const crop = /<a:srcRect l="(\d+)" r="(\d+)" t="(\d+)" b="(\d+)"/.exec(await part('ppt/slides/slide1.xml'));
  assert.ok(crop && Number(crop[1]) > 20000 && Number(crop[2]) > 20000);
});

test('combo and bubble charts keep their plot types, axes and sizes', async () => {
  const combo = element({ type: 'chart', chartType: 'column', chartCategories: ['a', 'b'], chartSeries: [{ name: 'bar', values: [1, 2], color: '#FF0000' }, { name: 'line', values: [30, 20], color: '#0000FF', plotType: 'line', secondaryAxis: true }] });
  const bubble = element({ type: 'chart', chartType: 'scatter', chartCategories: [], chartSeries: [{ name: 'b', values: [1, 2], xValues: [3, 4], bubbleSizes: [5, 6], color: '#00FF00' }] });
  const { part, back } = await open(deck([slide([combo, bubble])]));
  const xml = await part('ppt/charts/chart1.xml');
  assert.match(xml, /<c:lineChart><c:grouping val="standard"\/>/);
  assert.doesNotMatch(xml, /undefined/);
  const [first, second] = (await back()).slides[0].elements;
  assert.deepEqual(first.chartSeries?.map(({ values, plotType, secondaryAxis }) => [values, plotType, secondaryAxis]), [[[1, 2], undefined, undefined], [[30, 20], 'line', true]]);
  assert.deepEqual([second.chartSeries?.[0].xValues, second.chartSeries?.[0].values, second.chartSeries?.[0].bubbleSizes], [[3, 4], [1, 2], [5, 6]]);
});

test('sections are exported and read back in slide order', async () => {
  const { back } = await open(deck([slide([], { sectionId: 'b' }), slide([], { sectionId: 'a' })], { sections: [{ id: 'a', name: 'Hai "2"' }, { id: 'b', name: 'Một' }] as PresentationData['sections'] }));
  const result = await back();
  assert.deepEqual(result.sections?.map((section) => section.name), ['Một', 'Hai "2"']);
  assert.deepEqual(result.slides.map((item) => result.sections?.findIndex((section) => section.id === item.sectionId)), [0, 1]);
});

test('cube, box and orbit transitions are no longer swapped', async () => {
  const types = ['cube', 'box', 'orbit', 'rotate'] as const;
  const result = await (await open(deck(types.map((type) => slide([], { transition: { type, duration: 1.2 } }))))).back();
  assert.deepEqual(result.slides.map((item) => item.transition?.type), types);
  assert.match(transitionXml({ type: 'push', duration: 1.2, direction: 'from-left' }), /p14:dur="1200"/);
});

test('embedded video and audio survive export and import instead of becoming a label or a picture', async () => {
  const videoData = { url: 'data:video/mp4;base64,AAAAGGZ0eXBtcDQy' };
  const audioData = { url: 'data:audio/wav;base64,UklGRiQAAABXQVZF' };
  const { back } = await open(deck([slide([element({ type: 'video', videoData }), element({ type: 'audio', audioData, x: 60 })])]));
  const [video, audio] = (await back()).slides[0].elements;
  assert.deepEqual([video.type, video.videoData?.url], ['video', videoData.url]);
  assert.deepEqual([audio.type, audio.audioData?.url], ['audio', audioData.url]);
});

test('a numbered list that was imported as text is exported as automatic numbering again', async () => {
  const text = 'Mở đầu\n1. a\n  1. b\n  2. c\n2. d\n5. lẻ';
  const { part, back } = await open(deck([slide([element({ type: 'text', text })])]));
  assert.equal((await part('ppt/slides/slide1.xml')).match(/<a:buAutoNum/g)?.length, 4);
  assert.equal((await back()).slides[0].elements[0].text, text);
});

test('a year at the start of a sentence is not turned into a list', async () => {
  const { part } = await open(deck([slide([element({ type: 'text', text: '2026. Năm bản lề\nKết' })])]));
  assert.doesNotMatch(await part('ppt/slides/slide1.xml'), /buAutoNum/);
});

test('fade through black keeps its variant', async () => {
  const { back } = await open(deck([slide([], { transition: { type: 'fade', duration: 0.7, throughBlack: true } })]));
  assert.equal((await back()).slides[0].transition?.throughBlack, true);
});

test('text animated by word, letter or paragraph keeps its mode', async () => {
  const fade = (animateText: 'word' | 'letter' | 'paragraph', more = {}) => ({ id: 'a', type: 'fade-in', category: 'entrance' as const, duration: 0.5, delay: 0.2, trigger: 'on-click' as const, order: 1, animateText, ...more });
  const text = 'Một hai\n\nBa bốn';
  const { part, back } = await open(deck([slide([
    element({ type: 'text', text, animations: [fade('word'), fade('letter', { id: 'b', type: 'fade-out', category: 'exit', order: 2 })] }),
    element({ type: 'text', text, animations: [fade('paragraph', { order: 3 })] }),
    element({ type: 'shape', text, fill: '#FF0000', animations: [fade('paragraph', { order: 4 })] }),
  ])]));
  const xml = await part('ppt/slides/slide1.xml');
  assert.deepEqual([...xml.matchAll(/<p:iterate type="(\w+)"/g)].map((match) => match[1]), ['wd', 'lt']);
  assert.deepEqual([...xml.matchAll(/<p:bldP [^>]*>/g)].map(([tag]) => tag.replace(/spid="\d+" /, '')), ['<p:bldP grpId="0"/>', '<p:bldP grpId="1"/>', '<p:bldP grpId="0" build="p"/>', '<p:bldP grpId="0" build="p" animBg="1"/>']);
  assert.deepEqual(new Set([...xml.matchAll(/<p:pRg st="(\d+)"/g)].map((match) => match[1])), new Set(['0', '2']));
  const modes = (await back()).slides[0].elements.map((item) => item.animations?.map((animation) => [animation.type, animation.animateText, animation.delay, animation.trigger]));
  assert.deepEqual(modes, [[['fade-in', 'word', 0.2, 'on-click'], ['fade-out', 'letter', 0.2, 'on-click']], [['fade-in', 'paragraph', 0.2, 'on-click']], [['fade-in', 'paragraph', 0.2, 'on-click']]]);
});

const HF = { showDate: true, dateMode: 'auto' as const, dateFormat: 'yyyy-MM-dd', showFooter: true, footerText: 'Chân <&>', showSlideNumber: true };

test('header and footer settings are written as placeholders and read back, with one slide of its own', async () => {
  const own = { showDate: false, showFooter: true, footerText: 'Riêng', showSlideNumber: false };
  const { part, back } = await open(deck([slide([]), slide([], { headerFooter: own }), slide([])], { headerFooter: { ...HF, notesHeader: 'Đầu', notesFooter: 'Cuối' } }));
  const xml = await part('ppt/slides/slide1.xml');
  for (const type of ['dt', 'ftr', 'sldNum']) assert.match(xml, new RegExp(`<p:ph type="${type}"`));
  assert.match(await part('ppt/slideLayouts/slideLayout1.xml'), /<p:ph type="ftr"/);
  const result = await back();
  assert.deepEqual(result.headerFooter, { ...HF, notesHeader: 'Đầu', notesFooter: 'Cuối' });
  assert.deepEqual(result.slides.map((item) => [item.headerFooter, item.elements.length]), [[undefined, 0], [own, 0], [undefined, 0]]);
});

test('a footer on a minority of slides stays on those slides only', async () => {
  const own = { showDate: false, showFooter: true, showSlideNumber: false, footerText: 'x' };
  const { back } = await open(deck([slide([]), slide([], { headerFooter: own }), slide([]), slide([])]));
  const result = await back();
  assert.equal(result.headerFooter, undefined);
  assert.deepEqual(result.slides.map((item) => item.headerFooter), [undefined, own, undefined, undefined]);
});

test('a title slide without footer is read back as hidden on the title slide', async () => {
  const headerFooter = { showDate: true, dateMode: 'fixed' as const, fixedDate: '01/01/2027', showFooter: false, showSlideNumber: true, hideOnTitle: true };
  const { back } = await open(deck([slide([], { layout: 'title' }), slide([]), slide([])], { headerFooter }));
  const result = await back();
  assert.deepEqual(result.headerFooter, headerFooter);
  assert.equal(result.slides.some((item) => item.headerFooter), false);
});

test('a date field inside the slide stays a field', async () => {
  const { back } = await open(deck([slide([element({ type: 'text', field: 'date', fieldFormat: 'dd MMMM yyyy', text: '' })])]));
  const [item] = (await back()).slides[0].elements;
  assert.deepEqual([item.field, item.fieldFormat], ['date', 'dd MMMM yyyy']);
});

test('a media file with a stray percent sign in its name does not stop the import', async () => {
  const bytes = await buildPptxFile(deck([slide([element({ type: 'audio', audioData: { url: 'data:audio/wav;base64,UklGRiQAAABXQVZF' } })])]));
  const zip = await JSZip.loadAsync(bytes);
  const relsPath = 'ppt/slides/_rels/slide1.xml.rels';
  const rels = await zip.file(relsPath)!.async('string');
  const name = /media\/([^"]+\.wav)/.exec(rels)![1];
  zip.file('ppt/media/50%.wav', await zip.file(`ppt/media/${name}`)!.async('uint8array'));
  zip.file(relsPath, rels.replaceAll(name, '50%.wav'));
  const result = await importPptxDetailed(await zip.generateAsync({ type: 'arraybuffer' }), 'x.pptx');
  assert.equal(result.presentation.slides[0].elements[0].audioData?.name, '50%.wav');
});

test('a link on an embedded video does not replace its play action', async () => {
  const { part } = await open(deck([slide([element({ type: 'video', videoData: { url: 'data:video/mp4;base64,AAAAGGZ0eXBtcDQy' }, link: { kind: 'next' } })])]));
  assert.match(await part('ppt/slides/slide1.xml'), /ppaction:\/\/media/);
});
