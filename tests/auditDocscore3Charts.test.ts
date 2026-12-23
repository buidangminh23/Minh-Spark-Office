import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chartNumber, drawBars, drawFunnel, drawScatter, fmt, niceRange, parseChartData, type ChartData, type ChartKind, type Draw } from '../src/editors/doc/insertCharts';
import { drawBox, drawGauge } from '../src/editors/doc/insertChartsExtra';
import { normalizeMesh, parseObj, parseStl } from '../src/editors/doc/insertModel3d';
import { SMARTART_PALETTES, smartArtDataUrl, type SmartArtLayout } from '../src/editors/doc/insertSmartArt';
import { sizedUrl } from '../src/editors/doc/onlinePictures';

type Call = { name: string; args: unknown[] };
const draw = (kind: ChartKind, data: ChartData) => {
  const calls: Call[] = [];
  const target: Record<string, unknown> = {};
  const ctx = new Proxy(target, {
    get: (store, name: string) => {
      if (name in store) return store[name];
      if (name === 'measureText') return (value: string) => ({ width: value.length * 6 });
      if (name.startsWith('create')) return () => ({ addColorStop() {} });
      return (...args: unknown[]) => { calls.push({ name, args }); };
    },
    set: (store, name: string, value) => { store[name] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  const d: Draw = { ctx, data, colors: ['#111111', '#222222'], spec: { kind, title: '', raw: '', palette: '', legend: false, labels: true, grid: true }, box: { left: 50, top: 20, right: 450, bottom: 220 }, mini: false, width: 500, height: 250 } as Draw;
  return { d, calls, texts: () => calls.filter((c) => c.name === 'fillText').map((c) => String(c.args[0])) };
};

test('chart numbers accept several thousands separators', () => {
  assert.equal(chartNumber('1.200.000'), 1200000);
  assert.equal(chartNumber('1,200,000'), 1200000);
  assert.equal(chartNumber('-1.200.000'), -1200000);
  assert.equal(chartNumber('1,5'), 1.5);
  assert.ok(Number.isNaN(chartNumber('')));
});

test('data pasted from Excel with an empty corner keeps the series names aligned', () => {
  const data = parseChartData('\tQ1\tQ2\r\nHà Nội\t10\t20\r\nHuế\t30\t');
  assert.deepEqual(data.series.map((s) => s.name), ['Q1', 'Q2']);
  assert.deepEqual(data.categories, ['Hà Nội', 'Huế']);
  assert.deepEqual(data.series.map((s) => s.values), [[10, 30], [20, 0]]);
  assert.deepEqual(data.series[1].missing, [1]);
});

test('small numbers stay readable on axes and labels', () => {
  assert.equal(fmt(-1e-17), '0');
  assert.equal(fmt(0.004), '0,004');
  assert.equal(fmt(0.025), '0,025');
  assert.equal(fmt(1234.5), '1.234,5');
});

test('bars of small values use the chart height', () => {
  const { d, calls } = draw('column', { categories: ['a', 'b'], series: [{ name: 's', values: [0.02, 0.04] }] });
  drawBars(d, false);
  const heights = calls.filter((c) => c.name === 'fillRect').map((c) => Number(c.args[3]));
  assert.ok(Math.max(...heights) > 100, heights.join(' '));
});

test('stacked bars draw negative values below the axis', () => {
  const { d, texts } = draw('column-stacked', { categories: ['a'], series: [{ name: 's', values: [10] }, { name: 't', values: [-10] }] });
  drawBars(d, false);
  assert.ok(texts().some((value) => /^[-−]10$/.test(value)), texts().join(' '));
});

test('funnel and scatter accept small and grouped values', () => {
  const funnel = draw('funnel', { categories: ['a', 'b'], series: [{ name: 's', values: [0.5, 0.25] }] });
  drawFunnel(funnel.d);
  const xs = funnel.calls.filter((c) => typeof c.args[0] === 'number' && c.name !== 'fillText').map((c) => Number(c.args[0]));
  assert.ok(Math.min(...xs) < 200, `left ${Math.min(...xs)}`);
  const scatter = draw('scatter', { categories: ['1.000.000', '2.000.000'], series: [{ name: 's', values: [1, 2] }] });
  drawScatter(scatter.d);
  assert.ok(scatter.texts().some((value) => value.includes('000.000')), scatter.texts().join(' '));
});

test('the gauge prints the real percentage above one hundred', () => {
  const { d, texts } = draw('gauge', { categories: ['a'], series: [{ name: 's', values: [120] }, { name: 'max', values: [100] }] });
  drawGauge(d);
  assert.ok(texts().join(' ').includes('120%'), texts().join(' '));
});

test('a box plot ignores blank cells instead of counting them as zero', () => {
  const blank = draw('box', parseChartData('\tA\tB\nr0\t10\t10\nr1\t11\t11\nr2\t12\t12\nr3\t13\t'));
  drawBox(blank.d);
  const exact = draw('box', { categories: ['r0', 'r1', 'r2', 'r3'], series: [{ name: 'A', values: [10, 11, 12, 13] }, { name: 'B', values: [10, 11, 12] }] });
  drawBox(exact.d);
  assert.deepEqual(blank.calls, exact.calls);
  drawBox(draw('box', parseChartData('\tA\nr0\t')).d);
});

test('niceRange handles an all-zero chart', () => {
  const range = niceRange(0, 0);
  assert.ok(range.max > range.min && Number.isFinite(range.step));
});

const svg = (layout: SmartArtLayout, text: string) => decodeURIComponent(smartArtDataUrl({ layout, text, palette: SMARTART_PALETTES[0].id }).replace(/^[^,]*,/, ''));

test('SmartArt drops characters that make the SVG invalid', () => {
  assert.ok(!/[\u0000-\u0008]/.test(svg('list', 'M\u0002ột dòng\nHai')));
});

test('SmartArt with many items never produces negative sizes', () => {
  const many = Array.from({ length: 40 }, (_, i) => `Mục ${i + 1}`).join('\n');
  for (const layout of ['stacked', 'circleprocess', 'steps', 'list', 'cycle', 'pyramid', 'matrix'] as SmartArtLayout[]) {
    let out = '';
    try { out = svg(layout, many); } catch { continue; }
    assert.ok(!/\s(?:width|height|r)="-/.test(out), layout);
    assert.ok(!out.includes('NaN'), layout);
  }
});

test('OBJ faces that point at missing or invalid vertices are dropped', () => {
  const mesh = parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nv x 1 1\nf 1 2 3\nf 1 2 9\nf 1 2 4');
  assert.deepEqual(mesh.faces, [[0, 1, 2]]);
  assert.ok(normalizeMesh(mesh).vertices.slice(0, 3).flat().every(Number.isFinite));
});

test('binary STL with trailing bytes and upper-case ASCII STL both load', () => {
  const buffer = new ArrayBuffer(84 + 50 + 7);
  const view = new DataView(buffer);
  view.setUint32(80, 1, true);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((n, i) => view.setFloat32(84 + 12 + i * 4, n, true));
  assert.equal(parseStl(buffer).faces.length, 1);
  const ascii = new TextEncoder().encode('SOLID a\nFACET NORMAL 0 0 1\nOUTER LOOP\nVERTEX 0 0 0\nVERTEX 1 0 0\nVERTEX 0 1 0\nENDLOOP\nENDFACET\nENDSOLID').buffer as ArrayBuffer;
  assert.equal(parseStl(ascii).faces.length, 1);
});

test('small TIFF originals fall back to the browser-readable thumbnail', () => {
  assert.equal(sizedUrl('https://x/lossy-page1-320px-a.tif.jpg', 'https://x/a.tif', 900), 'https://x/lossy-page1-320px-a.tif.jpg');
  assert.equal(sizedUrl('https://x/lossy-page1-320px-a.tif.jpg', 'https://x/a.tif', 5000), 'https://x/lossy-page1-1280px-a.tif.jpg');
});
