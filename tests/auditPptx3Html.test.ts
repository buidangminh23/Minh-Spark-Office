import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildStandaloneHtml } from '../src/lib/slideHtmlExport';
import { elementMarkup } from '../src/lib/slideHtmlElements';
import type { SlideData, SlideElement } from '../src/lib/slideTypes';

const element = (props: Partial<SlideElement>): SlideElement => ({ id: 'e', type: 'text', x: 0, y: 0, width: 50, height: 50, ...props });
const slide = (elements: SlideElement[], id = 's'): SlideData => ({ id, layout: 'blank', background: { type: 'solid', value: '#FFFFFF' }, elements, notes: '', transition: { type: 'none', duration: 0.5 } });
const markup = (props: Partial<SlideElement>, slides: SlideData[] = []) => elementMarkup(element(props), 0, slides) ?? '';

test('charts, smart art, code, math, ink and icons have content in the offline page', () => {
  assert.match(markup({ type: 'chart', chartType: 'column', chartCategories: ['Q1'], chartSeries: [{ name: 'A', values: [5], color: '#FF0000' }] }), /<rect[^>]*fill="#FF0000"><title>A Q1: 5/);
  assert.match(markup({ type: 'chart', chartType: 'pie', chartCategories: ['Q1', 'Q2'], chartSeries: [{ name: 'A', values: [5, 5], color: '#FF0000' }] }), /Q2: 5/);
  assert.match(markup({ type: 'smartart', smartArtItems: [{ title: 'Bước', desc: 'mô tả' }] }), /Bước[\s\S]*mô tả/);
  assert.match(markup({ type: 'code', codeContent: 'a < b' }), /a &lt; b/);
  assert.match(markup({ type: 'math', mathFormula: 'x^2' }), /x\^2/);
  assert.match(markup({ type: 'ink', inkPoints: [1, 2, 3, 4] }), /points="1 2 3 4"/);
  assert.match(markup({ type: 'icon', iconName: 'star' }), /<svg/);
});

test('a non finite or negative chart value never writes NaN into the page', () => {
  for (const chartType of ['column', 'bar', 'line', 'scatter', 'pie', 'doughnut'] as const) {
    for (const values of [[], [0], [-3, 4], [null as unknown as number, 2]]) {
      const html = markup({ type: 'chart', chartType, chartGrouping: chartType === 'column' ? 'percentStacked' : undefined, chartCategories: ['a', 'b'], chartSeries: [{ name: 'A', values, color: '#FF0000' }] });
      assert.doesNotMatch(html, /NaN|Infinity/, `${chartType} ${values}`);
    }
  }
});

test('merged cells, crop, flip and bullets are kept in the offline page', () => {
  const table = markup({ type: 'table', tableData: [['A', ''], ['B', 'C']], tableMerges: [{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }] });
  assert.match(table, /colspan="2"/);
  assert.equal(table.match(/<td/g)?.length, 3);
  const image = markup({ type: 'image', src: 'data:image/png;base64,AA==', crop: { top: 10, right: 0, bottom: 0, left: 20 }, flipH: true });
  assert.match(image, /inset\(10% 0% 0% 20%\)/);
  assert.match(image, /scale\(-1, 1\)/);
  assert.match(markup({ text: 'a\nb', isBullet: true, bulletStyle: 'number' }), /1\. a[\s\S]*2\. b/);
});

test('hostile text, colours and links cannot add markup to the offline page', () => {
  const evil = '"><img src=x onerror=alert(1)>';
  const cases: Partial<SlideElement>[] = [
    { text: evil, isBullet: true }, { type: 'smartart', smartArtItems: [{ title: evil, desc: evil, color: evil }] },
    { type: 'chart', chartType: 'column', chartTitle: evil, chartCategories: [evil], chartSeries: [{ name: evil, values: [1], color: evil }] },
    { type: 'table', tableData: [[evil]], tableBorderColor: evil }, { type: 'ink', inkPoints: [1, 2], inkColor: evil }, { type: 'icon', iconName: 'star', fill: evil },
    { type: 'shape', shapeType: 'circle', stroke: evil, strokeWidth: 2, fill: evil, text: evil, isBullet: true },
    { type: 'image', src: evil, flipH: true }, { type: 'object', objectData: { name: evil } as SlideElement['objectData'] },
  ];
  for (const item of cases) assert.doesNotMatch(markup(item).replace(/"[^"]*"/g, '""').replace(/&lt;[\s\S]*?&gt;/g, ''), /onerror|<img src=x/, item.type);
  const html = buildStandaloneHtml({ aspectRatio: '16:9', themeId: 't', title: 'T', slides: [slide([element({ text: 'x', link: { kind: 'url', url: 'javascript:alert(1)' } })])] });
  const data = JSON.parse(/id="deck-data">([\s\S]*?)<\/script>/.exec(html)![1]) as { extras: { href: object }[] };
  assert.deepEqual(data.extras[0].href, {});
});
