import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resizeTable } from '../src/lib/slideTable';
import type { SlideData, SlideElement } from '../src/lib/slideTypes';

(globalThis as { React?: unknown }).React = React;
registerHooks({
  load: (url, context, next) => (url.split('?')[0].endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)),
});
const { SlideCanvas } = await import('../src/editors/slide/SlideCanvas.tsx');

const draw = (props: Partial<SlideElement>) => {
  const element: SlideElement = { id: 'e', type: 'shape', x: 10, y: 10, width: 40, height: 40, ...props };
  const slide: SlideData = { id: 's', layout: 'blank', background: { type: 'solid', value: '#FFFFFF' }, elements: [element], notes: '', transition: { type: 'none', duration: 0 } };
  return renderToStaticMarkup(createElement(SlideCanvas, { slide, slideIndex: 6, aspectRatio: '16:9', zoom: 100, selectedElementId: null, onSelectElement: () => {}, onUpdateElement: () => {}, readOnly: true } as never));
};
const table = { type: 'table' as const, tableData: [['A', '', 'C'], ['D', 'E', 'F']], tableRows: 2, tableCols: 3, tableMerges: [{ row: 0, col: 0, rowSpan: 2, colSpan: 2 }] };

test('merged table cells are drawn merged on the slide', () => {
  const html = draw(table);
  assert.match(html, /<td colSpan="2" rowSpan="2"/i);
  assert.equal(html.match(/<td/g)?.length, 3);
});

test('removing a row or column trims the merges it cuts through', () => {
  const element = { id: 't', x: 0, y: 0, width: 1, height: 1, ...table };
  assert.deepEqual(resizeTable(element, [['A', '', 'C']]).tableMerges, [{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }]);
  assert.deepEqual(resizeTable(element, [['A']]).tableMerges, []);
});

test('line, pie and combined charts are drawn as their own type', () => {
  const chart = { type: 'chart' as const, chartCategories: ['a', 'b'], chartSeries: [{ name: 'x', color: '#FF0000', values: [1, 3] }, { name: 'y', color: '#00FF00', values: [2, 5] }] };
  assert.equal(draw({ ...chart, chartType: 'line' }).match(/<polyline/g)?.length, 2);
  assert.match(draw({ ...chart, chartType: 'pie' }), /<path d="M130 120/);
  const combined = draw({ ...chart, chartType: 'column', chartSeries: [chart.chartSeries[0], { ...chart.chartSeries[1], plotType: 'line', secondaryAxis: true }] });
  assert.equal(combined.match(/<polyline/g)?.length, 1);
  assert.ok(combined.includes('<title>x a: 1</title>'));
});

test('hostile chart names stay text on the slide', () => {
  const html = draw({ type: 'chart', chartType: 'pie', chartTitle: '<img src=x onerror=alert(1)>', chartCategories: ['</svg><script>1</script>'], chartSeries: [{ name: 'x', color: '"/><script>', values: [1] }] });
  assert.doesNotMatch(html, /<script|<img/);
});

test('a slide number inside a shape follows the slide', () => {
  assert.match(draw({ text: '1', field: 'slide-number', fill: '#000000' }), />7</);
});
