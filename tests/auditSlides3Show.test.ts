import test from 'node:test';
import assert from 'node:assert/strict';
import type { PresentationData, SlideData, SlideElement } from '../src/lib/slideTypes';
import { buildShowPlan, createRehearsal, enterRehearsalSlide, finishRehearsal, resolveSlideLink } from '../src/lib/slideShowPlan';
import { blocksBehindDialog } from '../src/editors/slide/slideKeyTarget';
import { masterForSlide } from '../src/lib/slideHeaderFooter';
import { applyBrandColors, applyDeckTheme, changeSlideLayout, checkSlideSpelling, replaceInSlides, resetSlideElements } from '../src/lib/slideEditOps';
import { SLIDE_THEMES } from '../src/lib/slideThemes';

const el = (id: string, patch: Partial<SlideElement> = {}): SlideElement => ({ id, type: 'text', x: 0, y: 0, width: 10, height: 10, ...patch }) as SlideElement;
const slide = (id: string, patch: Partial<SlideData> = {}): SlideData => ({ id, layout: 'blank', elements: [], background: { type: 'solid', value: '#fff' }, transition: { type: 'none', duration: 0.5 }, ...patch }) as SlideData;

test('rehearsal credits the slide actually shown first', () => {
  const rehearsal = createRehearsal();
  enterRehearsalSlide(rehearsal, 2, 1000);
  enterRehearsalSlide(rehearsal, 2, 1500);
  enterRehearsalSlide(rehearsal, 4, 4000);
  enterRehearsalSlide(rehearsal, 2, 5000);
  assert.deepEqual([...finishRehearsal(rehearsal, 7000)], [[2, 5000], [4, 1000]]);
  assert.equal(finishRehearsal(createRehearsal(), 10).size, 0);
});

test('object links resolve to a slide, an address or the end of the show', () => {
  const slides = [slide('a', { hidden: true }), slide('b'), slide('c', { hidden: true }), slide('d'), slide('e', { hidden: true })];
  assert.deepEqual(resolveSlideLink({ kind: 'slide', slideId: 'd' }, slides, 1), { type: 'goto', index: 3 });
  assert.equal(resolveSlideLink({ kind: 'slide', slideId: 'gone' }, slides, 1), null);
  assert.deepEqual(resolveSlideLink({ kind: 'first' }, slides, 3), { type: 'goto', index: 1 });
  assert.deepEqual(resolveSlideLink({ kind: 'last' }, slides, 1), { type: 'goto', index: 3 });
  assert.deepEqual(resolveSlideLink({ kind: 'next' }, slides, 1), { type: 'goto', index: 3 });
  assert.equal(resolveSlideLink({ kind: 'next' }, slides, 3), null);
  assert.deepEqual(resolveSlideLink({ kind: 'prev' }, slides, 3), { type: 'goto', index: 1 });
  assert.deepEqual(resolveSlideLink({ kind: 'end' }, slides, 3), { type: 'end' });
  assert.deepEqual(resolveSlideLink({ kind: 'url', url: 'https://a.vn' }, slides, 3), { type: 'url', url: 'https://a.vn' });
  assert.equal(resolveSlideLink({ kind: 'url', url: 'javascript:alert(1)' }, slides, 3), null);
});

test('recording again leaves the old narration out of the show', () => {
  const narration = el('n', { type: 'audio', name: 'Thuyết minh trang 1' });
  const presentation = { slides: [slide('a', { elements: [narration, el('t')] })], aspectRatio: '16:9', themeId: 'x' } as PresentationData;
  assert.deepEqual(buildShowPlan(presentation, { activeIndex: 0, dropNarrations: true }).slides[0].elements.map((item) => item.id), ['t']);
  assert.equal(buildShowPlan(presentation, { activeIndex: 0 }).slides[0].elements.length, 2);
});

test('replace all keeps untouched slides, counts matches and moves text links', () => {
  const slides = [slide('a', { elements: [el('t', { text: 'cũ xem đây cũ', textLinks: [{ start: 3, text: 'xem đây', url: 'https://a.vn' }] })] }), slide('b', { elements: [el('u', { text: 'khác' })] })];
  const result = replaceInSlides(slides, 'cũ', 'mới tinh', true);
  assert.equal(result.count, 2);
  assert.equal(result.slides[0].elements[0].text, 'mới tinh xem đây mới tinh');
  assert.deepEqual(result.slides[0].elements[0].textLinks, [{ start: 9, text: 'xem đây', url: 'https://a.vn' }]);
  assert.equal(result.slides[1], slides[1]);
  const none = replaceInSlides(slides, 'không có', 'x', false);
  assert.equal(none.count, 0);
  assert.equal(none.slides, slides);
});

test('reset layout gives each body box its own placeholder and leaves extra text boxes alone', () => {
  const layout = [el('p0', { isTitle: true, x: 8, y: 8 }), el('p1', { x: 8, y: 26 }), el('p2', { x: 52, y: 26 })];
  const elements = [el('title', { isTitle: true, x: 1 }), el('left', { x: 1, isTitle: false }), el('right', { x: 2 }), el('extra', { x: 70, y: 70 }), el('pic', { type: 'image', x: 3 })];
  const reset = resetSlideElements(elements, layout);
  assert.deepEqual(reset.map((item) => [item.id, item.x, item.y]), [['title', 8, 8], ['left', 8, 26], ['right', 52, 26], ['extra', 70, 70], ['pic', 3, 0]]);
  assert.equal(reset[3], elements[3]);
});

test('changing the theme recolours theme text, not only the background', () => {
  const [from, to] = Object.values(SLIDE_THEMES).filter((theme, _index, all) => theme.titleColor !== all[0].titleColor || theme === all[0]);
  const presentation = { slides: [slide('a', { elements: [el('t', { isTitle: true, text: 'x', color: from.titleColor }), el('own', { color: '#123456' })] })], aspectRatio: '16:9', themeId: from.id, themeOverrides: { colors: {} } } as PresentationData;
  const themed = applyDeckTheme(presentation, to.id)!;
  assert.equal(themed.themeId, to.id);
  assert.equal(themed.slides[0].elements[0].color, to.titleColor);
  assert.equal(themed.slides[0].elements[1].color, '#123456');
  assert.deepEqual(themed.slides[0].background, { type: 'solid', value: to.backgroundColor });
  assert.equal(applyDeckTheme(presentation, 'gone'), null);
});

test('the brand palette recolours theme elements and is kept for new objects', () => {
  const theme = SLIDE_THEMES['office-classic'];
  const presentation = { slides: [slide('a', { elements: [el('s', { type: 'shape', fill: theme.primaryColor })] })], aspectRatio: '16:9', themeId: 'office-classic' } as PresentationData;
  const branded = applyBrandColors(presentation, { primaryColor: '#010203', backgroundColor: '#FAFAFA' });
  assert.equal(branded.slides[0].elements[0].fill, '#010203');
  assert.equal(branded.themeOverrides?.colors?.primaryColor, '#010203');
  assert.deepEqual(branded.slides[0].background, { type: 'solid', value: '#FAFAFA' });
});

test('a slide with its own footer settings keeps the master logo and header', () => {
  const scoped = slide('b', { headerFooter: { showFooter: false, showSlideNumber: false } });
  const presentation = { slides: [slide('a'), scoped], aspectRatio: '16:9', themeId: 'x', headerFooter: { showFooter: true, footerText: 'Chân', showSlideNumber: true }, slideMaster: { enabled: true, headerText: 'Đầu', logoUrl: 'data:x' } } as PresentationData;
  assert.equal(masterForSlide(presentation, presentation.slides[0])?.footerText, 'Chân');
  const master = masterForSlide(presentation, scoped);
  assert.deepEqual([master?.headerText, master?.logoUrl, master?.footerText, master?.showSlideNumber], ['Đầu', 'data:x', undefined, false]);
  assert.equal(masterForSlide({ ...presentation, slideMaster: undefined }, scoped), undefined);
  assert.equal(masterForSlide(presentation, { ...scoped, hideBackgroundGraphics: true }), undefined);
});

test('changing the layout keeps the slide and its content, fills missing placeholders and drops untouched sample text', () => {
  const from = [el('f0', { isTitle: true, text: 'Tiêu đề' }), el('f1', { text: 'Mẫu trái' }), el('f2', { text: 'Mẫu phải' })];
  const to = [el('n0', { isTitle: true, x: 8, y: 8, text: 'Tiêu đề' }), el('n1', { x: 8, y: 26, text: 'Mẫu' })];
  const source = slide('s', { layout: 'two-content', elements: [el('t', { isTitle: true, text: 'Của tôi', color: '#abcdef' }), el('l', { text: 'Nội dung' }), el('r', { text: 'Mẫu phải' }), el('img', { type: 'image' })] });
  const changed = changeSlideLayout(source, slide('x', { layout: 'title-content', elements: to }), slide('y', { elements: from }));
  assert.equal(changed.id, 's');
  assert.equal(changed.layout, 'title-content');
  assert.deepEqual(changed.elements.map((item) => [item.id, item.x, item.y]), [['t', 8, 8], ['l', 8, 26], ['img', 0, 0]]);
  assert.equal(changed.elements[0].color, '#abcdef');
  const filled = changeSlideLayout(slide('b', { elements: [el('own', { type: 'image' })] }), slide('x', { layout: 'title-content', elements: to }), slide('y'));
  assert.deepEqual(filled.elements.map((item) => item.id), ['own', 'n0', 'n1']);
});

test('shortcuts behind an open dialog do nothing and never reach the browser', () => {
  const press = (key: string, ctrlKey = false) => blocksBehindDialog({ key, ctrlKey, metaKey: false });
  assert.deepEqual([press('F5'), press('p', true), press('F', true), press('d', true), press('g', true)], [true, true, true, true, true]);
  assert.deepEqual([press('z', true), press('c', true), press('p'), press('Enter')], [false, false, false, false]);
});

test('spell check reports real findings with their slide number', () => {
  assert.deepEqual(checkSlideSpelling([slide('a', { elements: [el('t', { text: 'Nội dung chuẩn.' })] })]), []);
  const found = checkSlideSpelling([slide('a'), slide('b', { elements: [el('t', { text: 'Bài này này được sữa lỗi' }), el('g', { type: 'table', tableData: [['và và']] })] })]);
  assert.ok(found.length >= 2);
  assert.ok(found.every((item) => item.slideNumber === 2));
});
