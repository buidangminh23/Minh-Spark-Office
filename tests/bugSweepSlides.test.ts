import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as React from 'react';
import type { PresentationData, SlideData, SlideElement } from '../src/lib/slideTypes.ts';
import type { SheetData, WorkbookData } from '../src/lib/sheetTypes.ts';
import { placeOnTop, resizeBox, stackOrder } from '../src/lib/slideArrange.ts';
import { chartMarkup } from '../src/lib/slideChartSvg.ts';
import { applyDeckTheme, replaceInSlides } from '../src/lib/slideEditOps.ts';
import { findInSlides } from '../src/lib/slideFindText.ts';
import { buildStandaloneHtml } from '../src/lib/slideHtmlExport.ts';
import { buildChartFromGrid, buildTableFromGrid, parseSheetRange, readSheetRange, readSheetText } from '../src/lib/slideSheetLink.ts';
import { updateTextLinks } from '../src/lib/slideTextLinks.ts';
import { SLIDE_THEMES } from '../src/lib/slideThemes.ts';
import { formatCellDisplay } from '../src/lib/xlsxConvert.ts';

(globalThis as { React?: unknown }).React = React;
registerHooks({
  load: (url, context, next) => {
    if (url.split('?')[0].endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    const loaded = next(url, context);
    if (!url.includes('/src/') || !loaded.source || loaded.format !== 'module') return loaded;
    return { ...loaded, source: `import.meta.env ??= {};${loaded.source.toString()}` };
  },
});
const { runMacro } = await import('../src/editors/slide/SlideToolDialogs.tsx');

const element = (patch: Partial<SlideElement>): SlideElement => ({ id: 'a', type: 'shape', x: 10, y: 10, width: 20, height: 20, ...patch }) as SlideElement;
const slideOf = (elements: SlideElement[], patch: Partial<SlideData> = {}): SlideData => ({ id: 's1', layout: 'blank', background: { type: 'solid', value: '#FFFFFF' }, elements, notes: '', transition: { type: 'none', duration: 0.5 }, ...patch }) as SlideData;
const deckOf = (slides: SlideData[]): PresentationData => ({ aspectRatio: '16:9', themeId: Object.keys(SLIDE_THEMES)[0], title: 'T', slides }) as PresentationData;
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} is not ${expected}`);

test('a new object lands above objects that carry a stack level', () => {
  const imported = [element({ id: 'a', zIndex: 11 }), element({ id: 'b', zIndex: 13 }), element({ id: 'c', zIndex: 12 })];
  assert.equal(stackOrder(placeOnTop(imported, [element({ id: 'new' })]))[0].id, 'new');
  const clones = placeOnTop(imported, [element({ id: 'top', zIndex: 12 }), element({ id: 'low', zIndex: 11 })]);
  assert.deepEqual(stackOrder(clones).slice(0, 2).map((item) => item.id), ['top', 'low']);
  const plain = [element({ id: 'x' })];
  const added = element({ id: 'y' });
  assert.equal(placeOnTop(plain, [added])[1], added);
});

test('resizing a rotated object keeps the opposite edge in place', () => {
  const canvas = { width: 1000, height: 500 };
  const start = { x: 40, y: 40, width: 20, height: 20 };
  const quarter = resizeBox(start, 90, 'e', 0, 100, canvas);
  near(quarter.width, 30);
  near(quarter.height, 20);
  const topOf = (box: typeof start) => ((box.y + box.height / 2) / 100) * canvas.height - ((box.width / 100) * canvas.width) / 2;
  near(topOf(quarter), topOf(start));
  assert.deepEqual(resizeBox(start, 0, 'nw', 100, 50, canvas), { x: 50, y: 50, width: 10, height: 10 });
  assert.deepEqual(resizeBox(start, 0, 'se', 100, 50, canvas), { x: 40, y: 40, width: 30, height: 30 });
});

test('changing case keeps every link', () => {
  const links = [{ start: 4, text: 'đây', url: 'https://a.vn' }, { start: 13, text: 'kia', url: 'https://b.vn' }];
  assert.deepEqual(updateTextLinks('xem đây hoặc kia', 'XEM ĐÂY HOẶC KIA', links).map((link) => link.text), ['ĐÂY', 'KIA']);
});

test('find and replace reach table cells', () => {
  const slides = [slideOf([element({ type: 'table', tableData: [['Doanh thu', 'x'], ['doanh thu Doanh thu', '$&']] })])];
  assert.equal(findInSlides(slides, 'doanh thu', false).reduce((sum, item) => sum + item.count, 0), 3);
  const replaced = replaceInSlides(slides, 'Doanh thu', '$1', true);
  assert.equal(replaced.count, 2);
  assert.deepEqual(replaced.slides[0].elements[0].tableData, [['$1', 'x'], ['doanh thu $1', '$&']]);
  assert.equal(replaceInSlides(slides, 'missing', 'y', true).slides, slides);
});

test('a macro theme step restyles the deck like the theme gallery', () => {
  const deck = deckOf([slideOf([element({ type: 'text', text: 'Title', isTitle: true })])]);
  const themeId = Object.keys(SLIDE_THEMES)[1];
  assert.deepEqual(runMacro(deck, { id: 'm', name: 'm', steps: [{ op: 'theme', themeId }] } as never), applyDeckTheme(deck, themeId));
});

test('linked sheet cells show their number format while chart values stay numeric', () => {
  const sheet = { id: 's', name: 'S', cellData: { 0: { 0: { v: 'Ngày' }, 1: { v: 45658, t: 2, s: 'd' } }, 1: { 0: { v: 45658, t: 2, s: 'd' }, 1: { v: 0.25, t: 2, s: { n: { pattern: '0%' } } } } } } as unknown as SheetData;
  const workbook = { styles: { d: { n: { pattern: 'dd/mm/yyyy' } } }, sheets: { s: sheet }, sheetOrder: ['s'] } as unknown as WorkbookData;
  const range = parseSheetRange('A1:B2');
  const labels = readSheetText(sheet, range, (cell) => formatCellDisplay(workbook, cell));
  assert.deepEqual(buildTableFromGrid(labels), [['Ngày', '01/01/2025'], ['01/01/2025', '25%']]);
  const chart = buildChartFromGrid(readSheetRange(sheet, range), range, [], labels);
  assert.deepEqual(chart.categories, ['01/01/2025']);
  assert.equal(chart.series[0].name, '01/01/2025');
  assert.deepEqual(chart.series[0].values, [0.25]);
});

test('markup charts honour axis limits, units, gridlines and titles', () => {
  const chart = (patch: Partial<SlideElement>) => chartMarkup(element({ type: 'chart', chartType: 'line', chartCategories: ['a', 'b'], chartSeries: [{ name: 's', values: [10, 40] }], ...patch }));
  const line = chart({ chartYAxis: { title: 'Triệu <đ>', min: 0, max: 100, majorUnit: 50, gridLines: false }, chartXAxis: { title: 'Quý' } });
  assert.match(line, />100<\/text>/);
  assert.match(line, />50<\/text>/);
  assert.doesNotMatch(line, />25<\/text>/);
  assert.doesNotMatch(line, /<line /);
  assert.match(line, /Triệu &lt;đ&gt;/);
  assert.match(line, />Quý</);
  assert.match(chart({ chartType: 'bar', chartXAxis: { max: 80 } }), />80<\/text>/);
  assert.match(chart({}), /<line /);
  assert.doesNotMatch(chart({ chartYAxis: { min: 5, max: 5 } }), /NaN|Infinity/);
});

const player = (deck: PresentationData) => {
  const html = buildStandaloneHtml(deck);
  const node = () => ({
    style: { setProperty() {} } as Record<string, unknown>, children: [] as unknown[], innerHTML: '', textContent: '', blurred: 0, onclick: null as unknown as (event?: unknown) => void,
    appendChild(item: unknown) { this.children.push(item); }, setAttribute() {}, getAttribute: () => '', blur() { this.blurred += 1; },
  });
  const nodes: Record<string, ReturnType<typeof node>> = { stage: node(), pageIndicator: node(), prevBtn: node(), nextBtn: node(), 'deck-data': { ...node(), textContent: /id="deck-data">([\s\S]*?)<\/script>/.exec(html)![1] } };
  const view = {} as { onkeydown: (event: unknown) => void };
  new Function('window', 'document', /<script>([\s\S]*?)<\/script>/.exec(html)![1])(view, { getElementById: (id: string) => nodes[id], createElement: node });
  return { nodes, view };
};

test('the offline player moves one slide when a focused button is pressed by key', () => {
  const { nodes, view } = player(deckOf(['a', 'b', 'c'].map((id) => slideOf([], { id }))));
  const start = nodes.pageIndicator.textContent;
  view.onkeydown({ key: 'Enter', target: { closest: () => nodes.nextBtn }, preventDefault() {} });
  assert.equal(nodes.pageIndicator.textContent, start);
  nodes.nextBtn.onclick({ detail: 1 });
  assert.equal(nodes.nextBtn.blurred, 1);
  const second = nodes.pageIndicator.textContent;
  assert.notEqual(second, start);
  let prevented = false;
  view.onkeydown({ key: ' ', target: { closest: () => null }, preventDefault() { prevented = true; } });
  assert.notEqual(nodes.pageIndicator.textContent, second);
  assert.equal(prevented, true);
});

test('the offline player keeps an imported picture background valid', () => {
  const background = (value: string) => player(deckOf([slideOf([], { background: { type: 'image', value } })])).nodes.stage.style.background;
  assert.equal(background('url("data:image/png;base64,AA") center / cover no-repeat'), 'url("data:image/png;base64,AA") center / cover no-repeat');
  assert.equal(background('url("data:image/png;base64,AA")'), 'url("data:image/png;base64,AA") center / cover no-repeat');
});

test('a file name can be cleared while typing, and only a finished new name is kept', async () => {
  const { renameFromDraft } = await import('../src/lib/shellActions.ts');
  assert.equal(renameFromDraft('  Moi ', 'Bài.pptx'), 'Moi');
  for (const draft of [null, '', '   ', 'Bài.pptx']) assert.equal(renameFromDraft(draft, 'Bài.pptx'), null);
  assert.equal(renameFromDraft('Moi', 'Bài.pptx', true), null);
  const { readFileSync } = await import('node:fs');
  const editor = readFileSync(new URL('../src/editors/slide/SlideEditor.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(editor, /onChange=\{\(e\) => onRename/);
});
