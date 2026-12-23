import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as React from 'react';
import { createElement, isValidElement, type ComponentType, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as keys from '../src/editors/slide/slideKeyTarget.ts';
import * as plan from '../src/lib/slideShowPlan.ts';
import { buildChartFromGrid, parseSheetRange, parseTextNumber } from '../src/lib/slideSheetLink.ts';

(globalThis as { React?: unknown }).React = React;
registerHooks({
  load: (url, context, next) => {
    if (url.split('?')[0].endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    const loaded = next(url, context);
    if (!url.includes('/src/') || !loaded.source || loaded.format !== 'module') return loaded;
    return { ...loaded, source: `import.meta.env ??= {};${loaded.source.toString()}` };
  },
});
const panes = await import('../src/editors/slide/SlideExtraPanes.tsx');

const press = (key: string, patch: Partial<KeyboardEvent> = {}) => ({ key, ctrlKey: true, metaKey: false, shiftKey: false, ...patch }) as KeyboardEvent;

test('Ctrl+Shift+F is left for the font dialog', () => {
  assert.equal(keys.isFindShortcut(press('f')), true);
  assert.equal(keys.isFindShortcut(press('F')), true);
  assert.equal(keys.isFindShortcut(press('F', { shiftKey: true })), false);
  assert.equal(keys.isFindShortcut(press('f', { ctrlKey: false })), false);
});

test('a thousands comma in a text cell keeps its size in charts', () => {
  assert.equal(parseTextNumber('1,234'), 1234);
  assert.equal(parseTextNumber('-12,500'), -12500);
  assert.equal(parseTextNumber('0,125'), 0.125);
  assert.equal(parseTextNumber('1234,567'), 1234.567);
  assert.equal(parseTextNumber('1,25'), 1.25);
  const chart = buildChartFromGrid([['', 'Doanh thu'], ['A', '1,234'], ['B', '1,234,567']], parseSheetRange('A1:B3'));
  assert.deepEqual(chart.series[0].values, [1234, 1234567]);
});

test('a kiosk show keeps its dock where there is no keyboard to press Escape', () => {
  const kiosk = plan.resolveShowBehavior({ showType: 'kiosk' }, false);
  const speaker = plan.resolveShowBehavior(undefined, false);
  assert.equal(plan.keepsShowDock(kiosk, true), true);
  assert.equal(plan.keepsShowDock(kiosk, false), false);
  assert.equal(plan.keepsShowDock(speaker, false), true);
});

test('outline text is committed before Ctrl+S reaches the save shortcut', () => {
  const sent: string[] = [];
  let field: ReactElement<Record<string, (event: unknown) => void>> | undefined;
  const Field = panes.OutlineField as ComponentType<Parameters<typeof panes.OutlineField>[0]>;
  const Probe = () => {
    const tree = (Field as (props: object) => unknown)({ value: 'cũ', className: 'x', onCommit: (text: string) => sent.push(text) });
    if (isValidElement(tree)) field = tree as typeof field;
    return tree as ReactElement;
  };
  renderToStaticMarkup(createElement(Probe));
  field!.props.onChange({ target: { value: 'mới' } });
  assert.deepEqual(sent, []);
  field!.props.onKeyDown?.({ key: 'a', ctrlKey: false, metaKey: false });
  assert.deepEqual(sent, []);
  field!.props.onKeyDown?.({ key: 's', ctrlKey: true, metaKey: false });
  assert.deepEqual(sent, ['mới']);
});
