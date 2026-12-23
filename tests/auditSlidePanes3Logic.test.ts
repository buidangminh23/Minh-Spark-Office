import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPatch, arrangeZOrder, stackOrder } from '../src/lib/slideArrange.ts';
import { buildMergedSlides, fillMergeTags, mergeTagsOf, parseMergeTable } from '../src/lib/slideMailMerge.ts';
import { countOccurrences, findInSlides, replaceWholeWord } from '../src/lib/slideFindText.ts';
import { compressImage } from '../src/lib/slideImageOps.ts';
import { contrastRatio } from '../src/lib/slideAccessibility.ts';
import { resolveShowBehavior } from '../src/lib/slideShowPlan.ts';
import { numberDraftValue } from '../src/editors/slide/slideDialogMath.ts';
import { translateElement } from '../src/editors/slide/slideAiOffline.ts';
import { isInsideDialog } from '../src/editors/slide/slideKeyTarget.ts';
import {
  applyTranslations, brandTheme, chartNeedsPlot, diffSlide, finishShowSettings, keepBodyTexts, offlineHtmlName, printLayoutFor,
  replaceFontInSlides, scopeHeaderFooter, showSettingsDraft, toggleSelection, usesSavedTimings,
} from '../src/editors/slide/slidePaneLogic.ts';
import { masterForSlide } from '../src/lib/slideHeaderFooter.ts';
import type { PresentationData, ShowSettings, SlideData, SlideElement } from '../src/lib/slideTypes.ts';

const el = (id: string, patch: Partial<SlideElement> = {}) => ({ id, type: 'text', x: 0, y: 0, width: 10, height: 10, ...patch }) as SlideElement;
const slide = (id: string, elements: SlideElement[], patch: Partial<SlideData> = {}) =>
  ({ id, layout: 'blank', elements, background: { type: 'solid', value: '#FFFFFF' }, ...patch }) as SlideData;

test('the selection pane lists the painted order and one step moves one layer', () => {
  const list = [el('a'), el('b'), el('c', { zIndex: 5 })];
  assert.deepEqual(stackOrder(list).map((item) => item.id), ['b', 'a', 'c']);
  const moved = applyPatch(list, arrangeZOrder(list, ['c'], 'forward'));
  assert.deepEqual(stackOrder(moved).map((item) => item.id), ['b', 'c', 'a']);
});

test('mail merge reads quoted cells, Excel paste and spaced tags', () => {
  assert.deepEqual({ ...parseMergeTable('ten,noi\r\n"Nguyễn, An","A ""B"""\r\n').records[0] }, { ten: 'Nguyễn, An', noi: 'A "B"' });
  assert.deepEqual({ ...parseMergeTable('ten\tnoi\nAn\tHà Nội').records[0] }, { ten: 'An', noi: 'Hà Nội' });
  assert.equal(parseMergeTable('ten').records.length, 0);
  assert.equal(fillMergeTags('{{ gia }} {{khac}}', { gia: '$& $1' }), '$& $1 {{khac}}');
  assert.equal(fillMergeTags('{{họ}}'.normalize('NFD'), { ['họ'.normalize('NFC')]: 'An' }), 'An');
  assert.equal(fillMergeTags('{{a+(b}}', { 'a+(b': 'x' }), 'x');
});

test('merged slides fill tables, keep notes and own their ids', () => {
  const template = slide('s', [
    el('a', { text: 'Chào {{ten}}', animations: [{ id: 'n', type: 'fade', category: 'entrance', triggerElementId: 'b' } as never] }),
    el('b', { type: 'table', tableData: [['{{lop}}']] }),
  ], { notes: 'Nói với {{ten}}' });
  assert.deepEqual(mergeTagsOf(template), ['ten', 'lop']);
  const table = parseMergeTable('ten,lop\nAn,1A\nBình,1B');
  const first = buildMergedSlides(template, table, 'x');
  assert.deepEqual(first.map((item) => item.elements[0].text), ['Chào An', 'Chào Bình']);
  assert.deepEqual(first[1].elements[1].tableData, [['1B']]);
  assert.equal(first[0].notes, 'Nói với An');
  assert.equal(first[0].elements[0].animations?.[0].triggerElementId, first[0].elements[1].id);
  const ids = [...first, ...buildMergedSlides(template, table, 'y')].flatMap((item) => item.elements.map((e) => e.id));
  assert.equal(new Set(ids).size, ids.length);
});

test('find counts occurrences and the thesaurus replaces whole words only', () => {
  assert.equal(countOccurrences('a.a.A', 'a', false), 3);
  assert.equal(countOccurrences('a.b', '.', true), 1);
  assert.deepEqual(findInSlides([slide('s', [el('a', { text: 'an an' })])], 'an', true).map((m) => m.count), [2]);
  assert.deepEqual(replaceWholeWord('an bạn an toàn', 'an', '$&x'), { text: '$&x bạn $&x toàn', count: 2 });
  assert.equal(replaceWholeWord('bạn', 'an', 'x').count, 0);
});

test('image compression reports nothing for a linked picture', async () => {
  assert.deepEqual(await compressImage('https://example.com/a.png'), { src: 'https://example.com/a.png', before: 0, after: 0 });
});

test('the show dialog follows the same timing rule as the show', () => {
  const cases: ShowSettings[] = [{}, { useTimings: false }, { advance: 'manual' }, { advance: 'manual', useTimings: true }, { advance: 'timings', useTimings: false }, { showType: 'kiosk', useTimings: false }];
  for (const stored of cases) assert.equal(usesSavedTimings(showSettingsDraft(stored)), resolveShowBehavior(stored, false).useTimings, JSON.stringify(stored));
});

test('untouched show colours are not written, chosen ones are', () => {
  const plain = finishShowSettings(showSettingsDraft(undefined), undefined, 5);
  assert.equal('penColor' in plain || 'laserColor' in plain, false);
  assert.equal(finishShowSettings({ ...showSettingsDraft(undefined), penColor: '#00ff00' }, undefined, 5).penColor, '#00ff00');
  const stored = { penColor: '#EF4444' };
  assert.equal(finishShowSettings(showSettingsDraft(stored), stored, 5).penColor, '#EF4444');
  const range = finishShowSettings({ rangeFrom: 4, rangeTo: 2 }, undefined, 5);
  assert.deepEqual([range.rangeFrom, range.rangeTo], [2, 4]);
});

test('a number draft commits once, clamped, and never when unchanged', () => {
  assert.equal(numberDraftValue('', 30, 5, 100), null);
  assert.equal(numberDraftValue('30', 30, 5, 100), null);
  assert.equal(numberDraftValue('3', 30, 5, 100), 5);
  assert.equal(numberDraftValue('45', 30, 5, 100), 45);
});

test('offline translation reaches tables, chart labels and links', () => {
  const table = translateElement(el('t', { type: 'table', tableData: [['Doanh thu', '5']] }), 'vi-en');
  assert.deepEqual(table.tableData, [['Revenue', '5']]);
  const chart = translateElement(el('c', { type: 'chart', chartTitle: 'Doanh thu', chartCategories: ['Chi phí'], chartSeries: [{ name: 'Lợi nhuận', values: [1] }] }), 'vi-en');
  assert.deepEqual([chart.chartTitle, chart.chartCategories, chart.chartSeries?.[0].name], ['Revenue', ['Costs'], 'Profit']);
  const linked = translateElement(el('l', { text: 'Doanh thu web', textLinks: [{ start: 10, text: 'web', url: 'https://a.b' }] }), 'vi-en');
  assert.equal(linked.text!.slice(linked.textLinks![0].start), 'web');
});

test('translations land on the slide they came from', () => {
  const slides = [slide('1', [el('a', { text: 'một' })]), slide('2', [el('a', { text: 'hai' })])];
  const out = applyTranslations(slides, new Map([['2', new Map([['a', 'two']])]]), applyPatch);
  assert.deepEqual(out.map((item) => item.elements[0].text), ['một', 'two']);
});

test('a brand palette always gets readable text', () => {
  const dark = brandTheme({ primary: '#8B5CF6', secondary: '#6366F1', accent: '#EC4899', dark: '#0B0F19', light: '#1E293B' });
  assert.ok(contrastRatio(dark.textColor, dark.backgroundColor)! >= 4.5);
  assert.equal(brandTheme({ primary: '#1', secondary: '#1', accent: '#1', dark: '#1E293B', light: '#F8FAFC' }).textColor, '#1E293B');
});

test('charts with negative values use the plot renderer', () => {
  const series = (values: number[]) => [{ name: 'a', values }];
  assert.equal(chartNeedsPlot({ chartType: 'column', chartSeries: series([3, -2]) }), true);
  assert.equal(chartNeedsPlot({ chartType: 'column', chartSeries: series([3, 2]) }), false);
});

test('a design never drops body text', () => {
  const generated = [el('title', { text: 'T' }), el('card', { text: '01\n\nMột' })];
  assert.equal(keepBodyTexts(generated, ['Một']), generated);
  assert.equal(keepBodyTexts(generated, ['Một', 'Hai'])[1].text, '01\n\nMột\nHai');
  assert.ok(keepBodyTexts([generated[0]], ['Hai'])[1].text === 'Hai');
  assert.equal(keepBodyTexts([el('title', { text: 'Báo cáo Một' })], ['Một']).length, 2);
});

test('comparison reports only real differences', () => {
  const now = slide('s', [el('a', { text: 'x' }), el('b')]);
  assert.deepEqual(diffSlide(now, undefined), { previous: null, changedIds: [], removed: 0 });
  assert.deepEqual(diffSlide(now, [now]).changedIds, []);
  const diff = diffSlide(now, [slide('s', [el('a', { text: 'y' }), el('c')])]);
  assert.deepEqual([diff.changedIds, diff.removed], [['a', 'b'], 1]);
});

test('applying a footer to all slides reaches those hidden by a single slide apply', () => {
  const deck = { slides: [slide('1', []), slide('2', [])], headerFooter: { showFooter: true, footerText: 'cũ' } } as PresentationData;
  const footers = (presentation: PresentationData) => presentation.slides.map((item) => masterForSlide(presentation, item)?.footerText);
  const one = scopeHeaderFooter(deck, 0, { showFooter: true, footerText: 'mới', notesFooter: 'n' }, false);
  assert.deepEqual(footers(one), ['mới', 'cũ']);
  assert.equal(one.headerFooter?.notesFooter, 'n');
  const all = scopeHeaderFooter(one, 1, { showFooter: true, footerText: 'chung' }, true);
  assert.deepEqual(footers(all), ['chung', 'chung']);
});

test('header and footer scope never touches a manual hide background choice', () => {
  const deck = { slides: [slide('1', []), slide('2', [], { hideBackgroundGraphics: true })] } as PresentationData;
  for (const all of [true, false]) {
    assert.deepEqual(scopeHeaderFooter(deck, 0, { showFooter: true, footerText: 'x' }, all).slides.map((item) => item.hideBackgroundGraphics), [undefined, true]);
  }
});

test('font replacement counts text carriers once and leaves pictures alone', () => {
  const label = (family?: string) => family ?? 'Segoe UI';
  const result = replaceFontInSlides([slide('s', [el('a'), el('p', { type: 'image' })])], label, 'Segoe UI', 'Arial');
  assert.equal(result.count, 1);
  assert.equal(result.slides[0].elements[1].fontFamily, undefined);
});

test('small pane helpers', () => {
  assert.deepEqual(toggleSelection(['a', 'b'], 'a'), ['b']);
  assert.deepEqual(toggleSelection(['a'], 'b'), ['a', 'b']);
  assert.equal(offlineHtmlName('Báo cáo.pptx'), 'Báo cáo-Offline.html');
  assert.equal(offlineHtmlName('  '), 'Bai-Thuyet-Trinh-Offline.html');
  assert.equal(printLayoutFor(undefined), 'full');
  assert.equal(printLayoutFor({ slidesPerPage: 6 }), 'h6');
  assert.equal(isInsideDialog({ closest: () => ({}) } as never), true);
  assert.equal(isInsideDialog(null), false);
});
