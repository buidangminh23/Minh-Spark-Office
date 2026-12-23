import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as React from 'react';
import { createElement, isValidElement, type ComponentType, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SlideExtrasApi } from '../src/editors/slide/slideExtrasContext.ts';
import type { PresentationData, SlideData, SlideElement } from '../src/lib/slideTypes.ts';

(globalThis as { React?: unknown }).React = React;
registerHooks({
  load: (url, context, next) => {
    if (url.split('?')[0].endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    const loaded = next(url, context);
    if (!url.includes('/src/') || !loaded.source || loaded.format !== 'module') return loaded;
    return { ...loaded, source: `import.meta.env ??= {};${loaded.source.toString()}` };
  },
});
const { SlideCanvas } = await import('../src/editors/slide/SlideCanvas.tsx');
const { SlideNumberInput } = await import('../src/editors/slide/SlideNumberInput.tsx');
const { SetupShowDialog } = await import('../src/editors/slide/SlideToolDialogs.tsx');
const { SelectionPane } = await import('../src/editors/slide/SlideExtraPanes.tsx');
const { SlideDiffModal } = await import('../src/editors/slide/SlideDiffModal.tsx');
const { SlideExtrasContext } = await import('../src/editors/slide/slideExtrasContext.ts');

type Props = Record<string, any>;
const el = (id: string, patch: Partial<SlideElement> = {}) => ({ id, type: 'text', x: 0, y: 0, width: 10, height: 10, text: id, ...patch }) as SlideElement;
const slideOf = (elements: SlideElement[], patch: Partial<SlideData> = {}) => ({ id: 's', layout: 'blank', elements, background: { type: 'solid', value: '#FFFFFF' }, ...patch }) as SlideData;

function capture<P>(component: ComponentType<P>, props: P, api?: Partial<SlideExtrasApi>) {
  let tree: ReactNode = null;
  const Probe = () => {
    tree = (component as (value: P) => ReactNode)(props);
    return tree;
  };
  const html = renderToStaticMarkup(createElement(SlideExtrasContext.Provider, { value: (api ?? null) as SlideExtrasApi | null }, createElement(Probe)));
  const nodes: Props[] = [];
  const walk = (node: ReactNode) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (isValidElement<Props>(node)) {
      nodes.push({ ...node.props, $type: node.type });
      for (const value of Object.values(node.props)) if (typeof value === 'object') walk(value as ReactNode);
    }
  };
  walk(tree);
  return { html, nodes };
}

const canvas = (elements: SlideElement[], patch: Props = {}) =>
  capture(SlideCanvas, { slide: slideOf(elements), aspectRatio: '16:9', zoom: 100, selectedElementId: null, onSelectElement: () => {}, onUpdateElement: () => {}, ...patch } as Parameters<typeof SlideCanvas>[0]);
const stopped = (handler: (event: unknown) => void, event: Props = {}) => {
  let count = 0;
  handler({ stopPropagation: () => { count += 1; }, preventDefault: () => {}, button: 0, clientX: 0, clientY: 0, ...event });
  return count > 0;
};

test('a click on an element reaches the show in read-only mode only', () => {
  const click = (readOnly: boolean) => stopped(canvas([el('a')], { readOnly }).nodes.find((n) => n['data-el-id'] === 'a')!.onClick);
  assert.equal(click(true), false);
  assert.equal(click(false), true);
});

test('media controls follow the show setting and a video click never advances', () => {
  const video = el('v', { type: 'video', videoData: { url: 'a.mp4', autoplay: false, loop: false, shape: 'rect' } });
  const of = (patch: Props) => canvas([video], patch).nodes.find((n) => n.$type === 'video')!;
  assert.equal(of({ readOnly: true }).controls, true);
  const hidden = of({ readOnly: true, showMediaControls: false });
  assert.equal(hidden.controls, false);
  let played = 0;
  assert.equal(stopped(hidden.onClick, { currentTarget: { controls: false, paused: true, play: () => { played += 1; return Promise.resolve(); } } }), true);
  assert.equal(played, 1);
});

test('a right click is left to the context menu, a left click selects', () => {
  const picked: string[][] = [];
  const node = canvas([el('a')], { onSelectElements: (ids: string[]) => { picked.push(ids); } }).nodes.find((n) => n['data-el-id'] === 'a')!;
  stopped(node.onPointerDown, { button: 2 });
  assert.deepEqual(picked, []);
  stopped(node.onPointerDown);
  assert.deepEqual(picked, [['a']]);
});

test('an unselected 3D model lets the canvas select and move it', () => {
  const model = el('m', { type: '3d' });
  const down = (selectedElementId: string | null, readOnly = false) => {
    const node = canvas([model], { selectedElementId, readOnly }).nodes.find((n) => n.className === 'ppt-3d-container')!;
    const previous = globalThis.window;
    (globalThis as Props).window = { addEventListener: () => {}, removeEventListener: () => {} };
    try { return stopped(node.onPointerDown); } finally { (globalThis as Props).window = previous; }
  };
  assert.equal(down(null), false);
  assert.equal(down('m'), true);
  assert.equal(down('m', true), false);
});

test('flipped lines, negative charts and the master logo are drawn', () => {
  assert.match(canvas([el('l', { type: 'shape', shapeType: 'arrow-line' as never, flipH: true })]).html, /scale\(-1, 1\)/);
  const chart = el('c', { type: 'chart', chartType: 'column', chartCategories: ['a', 'b'], chartSeries: [{ name: 's', values: [10, -5] }] });
  assert.doesNotMatch(canvas([chart]).html, /height:8%/);
  assert.match(canvas([], { slideMaster: { enabled: true, logoUrl: 'logo.png' } }).html, /src="logo\.png"/);
});

test('a stepper click commits, typing waits', () => {
  const commits: number[] = [];
  const input = capture(SlideNumberInput, { value: 30, min: 5, max: 100, onCommit: (value) => { commits.push(value); } }).nodes[0];
  input.onChange({ target: { value: '31' }, nativeEvent: {} });
  input.onChange({ target: { value: '4' }, nativeEvent: { inputType: 'insertText' } });
  assert.deepEqual(commits, [31]);
});

const deck = (patch: Partial<PresentationData>, elements: SlideElement[] = [], slidePatch: Partial<SlideData> = {}) => {
  const presentation = { slides: [slideOf(elements, slidePatch)], themeId: 'office-classic', aspectRatio: '16:9', ...patch } as PresentationData;
  const commits: PresentationData[] = [];
  const api = {
    presentation, currentSlide: presentation.slides[0], activeSlideIndex: 0, selectedElement: null, selectedElements: [],
    commit: (fn: (p: PresentationData) => PresentationData) => { commits.push(fn(presentation)); },
    commitQuietly: () => {}, updateElement: () => {}, selectElements: () => {},
  } as unknown as SlideExtrasApi;
  return { api, commits };
};

test('the show dialog radios agree with the ribbon timing switch', () => {
  const { api } = deck({ showSettings: { advance: 'timings', useTimings: false } });
  const radios = capture(SetupShowDialog, { onClose: () => {} }, api).nodes.filter((n) => n.type === 'radio').slice(-2);
  assert.deepEqual(radios.map((n) => n.checked), [true, false]);
});

test('moving a layer in the selection pane is one undo entry', () => {
  const { api, commits } = deck({}, [el('a'), el('b')]);
  const up = capture(SelectionPane, { onClose: () => {} }, api).nodes.filter((n) => n.title === 'Đưa lên một lớp');
  up[1].onClick();
  up[0].onClick();
  assert.equal(commits.length, 1);
});

test('the version comparison invents nothing', () => {
  const html = renderToStaticMarkup(createElement(SlideDiffModal, { isOpen: true, onClose: () => {}, slides: [slideOf([el('Tiêu đề')])], currentSlideIndex: 0 }));
  assert.doesNotMatch(html, /Bản thảo v1/);
  assert.match(html, /Chưa có bản trước để so sánh/);
});
