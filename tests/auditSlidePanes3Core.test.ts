import assert from 'node:assert/strict';
import test from 'node:test';
import { moveBoxes } from '../src/lib/slideArrange.ts';
import { masterForSlide } from '../src/lib/slideHeaderFooter.ts';
import { checkAccessibility } from '../src/lib/slideAccessibility.ts';
import { createSlideFromLayout } from '../src/lib/slideTemplates.ts';
import { parseDeck } from '../src/lib/pptMaster/deck.ts';
import { renderDeck } from '../src/lib/pptMaster/render.ts';
import { readDeckSource } from '../src/lib/pptMaster/source.ts';
import type { PresentationData, SlideData, SlideElement, SlideLayout } from '../src/lib/slideTypes.ts';

const slide = (elements: SlideElement[], extra: Partial<SlideData> = {}) =>
  ({ id: 's1', layout: 'title-content', elements, background: { type: 'solid', value: '#FFFFFF' }, notes: '', ...extra }) as SlideData;
const deck = (slides: SlideData[], extra: Partial<PresentationData> = {}) =>
  ({ slides, themeId: 'office-classic', aspectRatio: '16:9', ...extra }) as PresentationData;
const plan = (page: Record<string, unknown>) => JSON.stringify({ title: 'T', pages: [page] });
const allText = (slides: SlideData[]) => slides.flatMap((item) => item.elements.map((el) => el.text ?? '')).join('\n');

test('nudging an off-slide or oversize element never jumps on the other axis', () => {
  assert.deepEqual(moveBoxes({ a: { x: -10, y: 20, width: 30, height: 10 } }, 0, -0.5), { a: { x: -10, y: 19.5 } });
  assert.deepEqual(moveBoxes({ a: { x: -5, y: 0, width: 110, height: 100 } }, 2, 0), { a: { x: -3, y: 0 } });
  assert.deepEqual(moveBoxes({ a: { x: 80, y: 0, width: 40, height: 10 } }, 5, 0), { a: { x: 80, y: 0 } });
  assert.deepEqual(moveBoxes({ a: { x: 80, y: 0, width: 20, height: 10 } }, 5, 0), { a: { x: 80, y: 0 } });
});

test('a disabled slide master shows neither its footer nor its number', () => {
  const master = { enabled: false, footerText: 'Mật', showSlideNumber: true };
  assert.equal(masterForSlide(deck([], { slideMaster: master }), slide([])), undefined);
  assert.equal(masterForSlide(deck([], { slideMaster: { ...master, enabled: true } }), slide([]))?.footerText, 'Mật');
  assert.equal(masterForSlide(deck([], { slideMaster: master, headerFooter: { showFooter: true, footerText: 'Riêng' } }), slide([]))?.footerText, 'Riêng');
});

test('a gradient shape is not judged by its stale solid fill', () => {
  const shape = { id: 'a', type: 'shape', x: 0, y: 0, width: 10, height: 10, text: 'Chữ', color: '#FFFFFF', fill: '#FFFFFF', fillType: 'gradient', gradient: 'linear-gradient(#000,#111)' } as SlideElement;
  assert.equal(checkAccessibility(deck([slide([shape])])).some((issue) => issue.rule === 'contrast'), false);
  assert.equal(checkAccessibility(deck([slide([{ ...shape, fillType: 'solid' }])])).some((issue) => issue.rule === 'contrast'), true);
});

test('slides created in the same millisecond never share element ids', () => {
  const layouts: SlideLayout[] = ['title', 'title-content', 'section', 'two-content', 'comparison', 'title-only', 'content-caption', 'picture-caption'];
  const ids = [...layouts, ...layouts].flatMap((layout, index) => createSlideFromLayout(layout, index).elements.map((el) => el.id));
  assert.equal(new Set(ids).size, ids.length);
});

test('numeric chart categories, table cells and KPI values survive parsing', () => {
  const chart = parseDeck(plan({ role: 'chart', title: 'C', chart: { type: 'column', categories: [2023, 2024], series: [{ name: 'A', values: [1, 2] }] } })).pages[0].chart;
  assert.deepEqual(chart?.categories, ['2023', '2024']);
  const table = parseDeck(plan({ role: 'table', title: 'B', table: { header: ['', 2023], rows: [['Thu', 5]] } })).pages[0].table;
  assert.deepEqual(table, { header: ['', '2023'], rows: [['Thu', '5']] });
  assert.equal(parseDeck(plan({ role: 'kpi', title: 'K', items: [{ value: 42, label: 'Dự án' }] })).pages[0].items?.[0].value, '42');
});

test('a brace in the text after the plan does not break parsing', () => {
  assert.equal(parseDeck(`Đây: ${plan({ role: 'cover', title: 'Bìa {a}' })} Hy vọng hữu ích :}`).pages[0].title, 'Bìa {a}');
  assert.throws(() => parseDeck('{"title":"T","pages":[{"role":"cover","title":"A"},{"role":"bul'));
});

test('pages keep their content when the expected block is missing or long', () => {
  const items = Array.from({ length: 8 }, (_, i) => ({ label: `Mục ${i + 1}`, detail: `Chi tiết ${i + 1}` }));
  for (const role of ['cards', 'kpi', 'timeline', 'chart', 'table', 'comparison']) {
    const slides = renderDeck(parseDeck(plan({ role, title: 'T', items })), 'swiss-minimal');
    for (const item of items) assert.ok(allText(slides).includes(item.label), `${role} ${item.label}`);
    for (const el of slides[0].elements) if (el.name !== 'Decoration') assert.ok(el.height > 0 && el.y + el.height <= 100.01, `${role} box`);
  }
  assert.ok(allText(renderDeck(parseDeck(plan({ role: 'kpi', title: 'T', bullets: ['Ý chính'] })), 'swiss-minimal')).includes('Ý chính'));
});

test('text sources saved as UTF-16 are decoded', async () => {
  const body = 'Doanh thu quý III';
  const bytes = new Uint8Array([0xff, 0xfe, ...new Uint8Array(new Uint16Array([...body].map((c) => c.charCodeAt(0))).buffer)]);
  assert.equal((await readDeckSource(new File([bytes], 'a.txt'))).text, body);
});
