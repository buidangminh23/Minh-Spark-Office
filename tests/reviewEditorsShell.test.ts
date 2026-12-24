import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import * as React from 'react';
import { createElement, type ComponentType, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pastedCells, putCopiedCells } from '../src/editors/slide/slideClipboard.ts';
import { createTextCommit } from '../src/editors/slide/slideDraftText.ts';
import { pasteTableCells, tableCellTexts } from '../src/lib/slideTableOps.ts';
import type { SlideElement } from '../src/lib/slideTypes.ts';

(globalThis as { React?: unknown }).React = React;
registerHooks({
  load: (url, context, next) => {
    if (url.split('?')[0].endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    const loaded = next(url, context);
    if (!url.includes('/src/') || !loaded.source || loaded.format !== 'module') return loaded;
    return { ...loaded, source: `import.meta.env ??= {};${loaded.source.toString()}` };
  },
});

const clipboard = (entries: Record<string, string> = {}) => {
  const values = new Map(Object.entries(entries));
  return { setData: (type: string, value: string) => { values.set(type, value); }, getData: (type: string) => values.get(type) ?? '' } as unknown as DataTransfer;
};
const table = (tableData: string[][], more: Partial<SlideElement> = {}) => ({ id: 't', type: 'table', x: 0, y: 0, width: 50, height: 50, tableData, ...more }) as SlideElement;

test('a slide text box that loses and regains window focus keeps one copy of what was typed', () => {
  const commit = createTextCommit('Tiêu đề');
  assert.equal(commit('Hello', 'Tiêu đề'), 'Hello');
  assert.equal(commit('Hello world', 'Hello'), 'Hello world');
  assert.equal(commit('Hello world', 'Hello world'), 'Hello world');
});

test('text a colleague stored between two commits of one text box is kept once', () => {
  const commit = createTextCommit('one two');
  assert.equal(commit('one two three', 'zero one two'), 'zero one two three');
  assert.equal(commit('one two three four', 'zero one two three'), 'zero one two three four');
});

test('copied slide table cells come back cell by cell', () => {
  const data = clipboard();
  const texts = tableCellTexts(table([['a', 'b', 'c'], ['d', 'x\ny', 'he said "hi"'], ['g', 'h']]), { top: 1, left: 1, bottom: 2, right: 2 });
  assert.deepEqual(texts, [['x\ny', 'he said "hi"'], ['h', '']]);
  putCopiedCells(data, texts);
  assert.deepEqual(pastedCells(data), texts);
  putCopiedCells(data, [['x\ny']]);
  assert.deepEqual(pastedCells(data), [['x\ny']]);
  assert.match(data.getData('text/html'), /<td>x<br>y<\/td>/);
});

test('plain text goes into one cell and rows copied from Excel into several', () => {
  assert.deepEqual(pastedCells(clipboard({ 'text/plain': 'line 1\nline 2' })), [['line 1\nline 2']]);
  assert.deepEqual(pastedCells(clipboard({ 'text/plain': '1\t2\r\n3\t4\r\n' })), [['1', '2'], ['3', '4']]);
  assert.deepEqual(pastedCells(clipboard({ 'text/plain': '1\r\n2\r\n', 'text/html': '<table></table>' })), [['1'], ['2']]);
  assert.equal(pastedCells(clipboard()), null);
});

test('pasting cells grows the slide table, skips covered cells and respects the size limit', () => {
  const base = table([['a', 'b'], ['c', 'd']]);
  assert.deepEqual(pasteTableCells(base, { row: 1, col: 1 }, [['1', '2'], ['3', '4']])?.tableData, [['a', 'b', ''], ['c', '1', '2'], ['', '3', '4']]);
  assert.deepEqual(base.tableData, [['a', 'b'], ['c', 'd']]);
  const merged = table([['a', ''], ['c', 'd']], { tableMerges: [{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }] });
  assert.deepEqual(pasteTableCells(merged, { row: 0, col: 0 }, [['1', '2'], ['3', '4']])?.tableData, [['1', ''], ['3', '4']]);
  assert.equal(pasteTableCells(base, { row: 0, col: 0 }, Array.from({ length: 76 }, () => ['x'])), null);
});

test('dialogs over a document take the keyboard, so typing and Escape stay in them', async () => {
  const memory = new Map<string, string>();
  const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); }, removeItem: (key: string) => { memory.delete(key); } };
  Object.assign(globalThis, { document: { activeElement: null, documentElement: {}, addEventListener() {}, removeEventListener() {} }, localStorage: globalThis.localStorage ?? storage });
  const { TmModal } = await import('../src/components/teams/TeamParts.tsx');
  const { PrintDialog } = await import('../src/components/print/PrintDialog.tsx');
  const frame = (element: ReactElement) => renderToStaticMarkup(element).match(/<[^>]*role="dialog"[^>]*>/)?.[0] ?? '';
  assert.match(frame(createElement(TmModal as ComponentType<any>, { title: 'Nhóm', onClose: () => undefined, children: null })), /tabindex="-1"/);
  const source = { kind: 'document', title: 'Báo cáo', items: [], loading: true };
  assert.match(frame(createElement(PrintDialog as ComponentType<any>, { source, onClose: () => undefined })), /tabindex="-1"/);
});
