import test from 'node:test';
import assert from 'node:assert/strict';
import {
  alignTranslations,
  colorIdForBackground,
  defaultNameRef,
  definedNameProblem,
  effectiveSubtotalColumns,
  parseClamped,
  parseScenarioDraft,
  pickDefaultDateColumn,
  serialToLocalDate,
  shouldCloseOnEscape,
  sparklineScale,
  spellingGroup,
  spellingPending,
  upperRangeText,
} from '../src/editors/sheet/sheetDialogHelpers';

test('upperRangeText keeps the sheet name case', () => {
  assert.equal(upperRangeText('Sheet2!a1:b5'), 'Sheet2!A1:B5');
  assert.equal(upperRangeText('a1:b5'), 'A1:B5');
});

test('definedNameProblem rejects cell-like and duplicate names', () => {
  assert.equal(definedNameProblem('Q1', []), 'cellLike');
  assert.equal(definedNameProblem('FY2024', []), 'cellLike');
  assert.equal(definedNameProblem('R1C1', []), 'cellLike');
  assert.equal(definedNameProblem('R', []), 'cellLike');
  assert.equal(definedNameProblem('1abc', []), 'invalid');
  assert.equal(definedNameProblem('DoanhThu', ['doanhthu']), 'duplicate');
  assert.equal(definedNameProblem('DoanhThu', []), null);
  assert.equal(definedNameProblem('Tax_Rate', []), null);
});

test('defaultNameRef is absolute and escapes quotes', () => {
  assert.equal(defaultNameRef("Bob's", 'A1:B3'), "'Bob''s'!$A$1:$B$3");
});

test('effectiveSubtotalColumns drops the group column', () => {
  assert.deepEqual(effectiveSubtotalColumns(2, [1, 2, 3]), [1, 3]);
});

test('sparklineScale autoscales lines but keeps zero baseline for columns', () => {
  assert.deepEqual(sparklineScale([100, 101, 102], 'line'), { min: 100, max: 102 });
  assert.deepEqual(sparklineScale([100, 101, 102], 'column'), { min: 0, max: 102 });
  assert.deepEqual(sparklineScale([5, 5], 'line'), { min: 4, max: 6 });
});

test('spelling pending survives parent filtering of fixed issues', () => {
  const a = { text: 'a', suggestion: 'x' };
  const b = { text: 'b', suggestion: 'y' };
  const c = { text: 'c', suggestion: 'z' };
  const d = { text: 'd', suggestion: 'w' };
  const done = new Set([a]);
  const issuesAfterParent = [b, c, d];
  assert.deepEqual(spellingPending(issuesAfterParent, done), [b, c, d]);
  assert.deepEqual(spellingGroup([b, c, d], b, false, true), [b]);
});

test('spellingGroup applied groups by text and suggestion, skip groups by text', () => {
  const a = { text: 'Teh', suggestion: 'The' };
  const b = { text: 'Teh', suggestion: 'Ten' };
  const c = { text: 'teh', suggestion: 'the' };
  assert.deepEqual(spellingGroup([a, b, c], a, true, true), [a]);
  assert.deepEqual(spellingGroup([a, b, c], a, true, false), [a, b, c]);
});

test('parseScenarioDraft validates cells and value count', () => {
  assert.deepEqual(parseScenarioDraft('b3, b4', '10;20'), { ok: true, cells: [{ a1: 'B3', value: '10' }, { a1: 'B4', value: '20' }] });
  assert.equal(parseScenarioDraft('B3,B4', '10').ok, false);
  assert.deepEqual(parseScenarioDraft('B3,xx', '1;2'), { ok: false, reason: 'badCell', cell: 'XX' });
  assert.equal(parseScenarioDraft('', '').ok, false);
});

test('alignTranslations rejects a wrong line count', () => {
  assert.deepEqual(alignTranslations('a\nb\n', 2), ['a', 'b']);
  assert.equal(alignTranslations('a\nb\nc', 2), null);
  assert.equal(alignTranslations('a', 2), null);
});

test('serialToLocalDate returns the same calendar day in any timezone', () => {
  const d = serialToLocalDate(45292);
  assert.equal(d.getFullYear(), 2024);
  assert.equal(d.getMonth(), 0);
  assert.equal(d.getDate(), 1);
});

test('pickDefaultDateColumn prefers a column named like a date', () => {
  assert.equal(pickDefaultDateColumn(['Doanh thu', 'Ngày bán'], [0, 1]), 1);
  assert.equal(pickDefaultDateColumn(['A', 'B'], [1]), 1);
});

test('parseClamped understands vi-VN numbers and clamps', () => {
  assert.equal(parseClamped('1,5', 0, 10), 1.5);
  assert.equal(parseClamped('1.234,5', 0, 5000), 1234.5);
  assert.equal(parseClamped('999', 1, 500), 500);
  assert.equal(parseClamped('', 1, 500), null);
});

test('colorIdForBackground matches case-insensitively', () => {
  assert.equal(colorIdForBackground('#2563EB', [{ id: 'blue', background: '#2563eb' }]), 'blue');
  assert.equal(colorIdForBackground(null, [{ id: 'blue', background: '#2563eb' }]), null);
});

test('shouldCloseOnEscape ignores textareas and handled events', () => {
  assert.equal(shouldCloseOnEscape({ key: 'Escape', defaultPrevented: false, target: { tagName: 'INPUT' } as unknown as EventTarget }), true);
  assert.equal(shouldCloseOnEscape({ key: 'Escape', defaultPrevented: false, target: { tagName: 'TEXTAREA' } as unknown as EventTarget }), false);
  assert.equal(shouldCloseOnEscape({ key: 'Escape', defaultPrevented: true, target: null }), false);
  assert.equal(shouldCloseOnEscape({ key: 'Enter', defaultPrevented: false, target: null }), false);
});
