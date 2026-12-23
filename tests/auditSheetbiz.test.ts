import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cleanTitleCase,
  createReconciler,
  dedupKey,
  formulaAsText,
  marketTimeText,
  matchPercent,
  percentText,
  quoteSqlColumn,
  reconcileStatus,
  refreshedSelection,
  splitColumn,
} from '../src/editors/sheet/biz/bizHelpers';
import { conditionalInputReady, inkPointsOnRelease, normalizeValidationRule, printRowWindow, printScalePercent, printScaleToStore, rowSpanBounds, validationSourceReady } from '../src/editors/sheet/sheetDialogHelpers';
import { createDraftStore } from '../src/editors/sheet/dialogDrafts';
import { runSheetSql } from '../src/lib/vietnamUtils';
import { sliceOffsets } from '../src/lib/print/printLayout';

test('split keeps numbers and dates that contain no delimiter', () => {
  const result = splitColumn(['Ngày', 'Tên'], [[46024, 'A'], ['1, 2', 'B']], 0, ',');
  assert.deepEqual(result, { headers: ['Ngày_1', 'Ngày_2', 'Tên'], rows: [[46024, '', 'A'], [1, 2, 'B']], sources: [0, -1, 1] });
});

test('split has nothing to do when no cell contains the delimiter', () => {
  assert.equal(splitColumn(['Ngày'], [[46024], ['abc']], 0, ','), null);
  assert.equal(splitColumn(['Ngày'], [['a,b']], 0, ''), null);
});

test('split by space ignores repeated and surrounding spaces', () => {
  assert.deepEqual(splitColumn(['Tên'], [[' Nguyễn  Văn A ']], 0, ' ')?.rows, [['Nguyễn', 'Văn', 'A']]);
});

test('composed and decomposed Vietnamese text count as the same row', () => {
  assert.equal(dedupKey(['Hà Nội'.normalize('NFC')], [true]), dedupKey(['Hà Nội'.normalize('NFD')], [true]));
  assert.notEqual(dedupKey(['a|#|b', 'c'], [true, true]), dedupKey(['a', 'b|#|c'], [true, true]));
});

test('title case capitalises after an opening bracket', () => {
  assert.equal(cleanTitleCase('CÔNG TY (CỔ PHẦN) đông á'), 'Công Ty (Cổ Phần) Đông Á');
});

test('near matches are never labelled as 100 percent', () => {
  const a = `HD-${'0'.repeat(230)}1`;
  const b = `HD-${'0'.repeat(230)}2`;
  const [row] = createReconciler([[a, b]], 0, 1);
  assert.equal(reconcileStatus(row.score, 70), 'partial');
  assert.equal(matchPercent(row.score), 99);
  assert.equal(reconcileStatus(1, 100), 'exact');
  assert.equal(reconcileStatus(0.5, 70), 'missing');
});

test('reconciler keeps the first best match and ignores case and accents', () => {
  const rows = [['Cong ty A', 'Công ty B'], ['CÔNG TY B', 'công ty a'], ['', 'xyz']];
  const result = createReconciler(rows, 0, 1);
  assert.deepEqual(result.map((r) => [r.bestMatch, r.score]), [['công ty a', 1], ['Công ty B', 1], ['', 0]]);
});

test('reconciler handles 1500 distinct rows quickly', () => {
  const rows = Array.from({ length: 1500 }, (_, i) => [`Công ty TNHH số ${i} Hà Nội`, `CONG TY TNHH SO ${1499 - i} HA NOI`]);
  const started = performance.now();
  const result = createReconciler(rows, 0, 1);
  assert.ok(result.every((r) => r.score === 1));
  assert.ok(performance.now() - started < 400);
});

test('default SQL query runs for headers that contain quotes', () => {
  for (const header of ['Màn 27"', 'a`b"c', 'Số tiền', 'x]"y']) {
    const result = runSheetSql([header], [['v']], `SELECT * WHERE ${quoteSqlColumn(header)} IS NOT NULL LIMIT 20`);
    assert.equal(result.error, undefined, header);
    assert.equal(result.rows.length, 1, header);
  }
});

test('market times follow each source format', () => {
  assert.equal(marketTimeText('2026-12-22'), '22/12/2026');
  assert.equal(marketTimeText('12/05/2026 1:10:19 PM'), '05/12/2026 13:10');
  assert.equal(marketTimeText('12/23/2026 12:10:19 AM'), '23/12/2026 00:10');
  assert.equal(marketTimeText('05/12/2026 16:16:37'), '05/12/2026 16:16');
  assert.equal(marketTimeText(new Date(2026, 11, 22, 9, 5).toISOString()), '22/12/2026 09:05');
  assert.equal(marketTimeText('đang cập nhật'), 'đang cập nhật');
  assert.equal(marketTimeText(null), '');
});

test('refreshing quotes keeps what the user unticked', () => {
  assert.deepEqual([...refreshedSelection(['a', 'b'], new Set(['a']), ['a', 'b', 'c'])], ['a', 'c']);
  assert.deepEqual([...refreshedSelection([], new Set(), ['a', 'b'])], ['a', 'b']);
});

test('exported formula text does not start with an equals sign', () => {
  assert.equal(formulaAsText('=A1+1'), ' =A1+1');
  assert.equal(formulaAsText(null), '');
});

test('map percentages use the Vietnamese decimal comma', () => {
  assert.equal(percentText(345, 1000), '34,5%');
  assert.equal(percentText(1, 0), '0%');
});

const cover = (heights: number[], slice: number, spans?: number[]) => {
  const tops: number[] = [];
  const bottoms: number[] = [];
  let y = 0;
  for (const h of heights) {
    tops.push(y);
    y += h;
    bottoms.push(y);
  }
  const offsets = sliceOffsets(y, slice, bottoms);
  const bounds = rowSpanBounds(spans ?? heights.map(() => 1));
  return offsets.map((offset, part) => ({ offset, end: offsets[part + 1] ?? y, window: printRowWindow(tops, bottoms, bounds, offset, (offsets[part + 1] ?? y) - offset, 0) }));
};

test('a row taller than the page is printed across pages', () => {
  const pages = cover([20, 250, 30], 100);
  const seen = pages.map(({ window }) => ({ rows: window.rows, shift: window.shift }));
  assert.deepEqual(seen, [
    { rows: [0, 1], shift: 0 },
    { rows: [1], shift: 80 },
    { rows: [1, 2], shift: 180 },
  ]);
});

test('ordinary rows appear on exactly one page', () => {
  const pages = cover(Array.from({ length: 30 }, () => 30), 100);
  assert.deepEqual(pages.flatMap(({ window }) => window.rows), Array.from({ length: 30 }, (_, i) => i));
  assert.ok(pages.every(({ window }) => window.shift === 0));
});

test('a merged cell that crosses the page keeps its first row on the next page', () => {
  const pages = cover([40, 40, 40, 40], 100, [1, 3, 1, 1]);
  assert.deepEqual(pages[1].window, { rows: [1, 2, 3], shift: 40 });
  assert.deepEqual(pages[0].window, { rows: [0, 1, 2, 3], shift: 0 });
});

test('repeated title rows are not printed twice', () => {
  const bounds = rowSpanBounds([1, 1, 1]);
  assert.deepEqual(printRowWindow([0, 20, 40], [20, 40, 60], bounds, 10, 50, 1), { rows: [1, 2], shift: 0 });
});

test('validation bounds are put in order and other kinds are untouched', () => {
  const base = { kind: 'numberBetween' as const, minVal: '100', maxVal: '10' };
  assert.deepEqual(normalizeValidationRule(base), { kind: 'numberBetween', minVal: '10', maxVal: '100' });
  assert.deepEqual(normalizeValidationRule({ ...base, minVal: '1' }), { ...base, minVal: '1' });
  assert.deepEqual(normalizeValidationRule({ ...base, kind: 'numberGt' as const }), { ...base, kind: 'numberGt' });
  assert.equal(validationSourceReady('formula', ' '), false);
  assert.equal(validationSourceReady('range', ''), false);
  assert.equal(validationSourceReady('checkbox', ''), true);
});

test('conditional format needs a phrase for text and numbers for comparisons', () => {
  assert.equal(conditionalInputReady('textContains', ' ', '1'), false);
  assert.equal(conditionalInputReady('textContains', 'nợ', '1'), true);
  assert.equal(conditionalInputReady('eq', 'Đạt', ''), false);
  assert.equal(conditionalInputReady('gt', '50.000.000', ''), true);
  assert.equal(conditionalInputReady('between', '1', 'x'), false);
  assert.equal(conditionalInputReady('duplicate', '', ''), true);
});

test('the ribbon print scale and the print dialog agree on the unit', () => {
  assert.equal(printScalePercent(0.9), 90);
  assert.equal(printScalePercent(4), 400);
  assert.equal(printScalePercent(90), 90);
  assert.equal(printScaleToStore(90), 0.9);
});

test('a single ink tap becomes a dot', () => {
  assert.deepEqual(inkPointsOnRelease([5, 6]), [5, 6, 5, 6]);
  assert.deepEqual(inkPointsOnRelease([1, 2, 3, 4]), [1, 2, 3, 4]);
});

test('unsaved code survives closing until it is saved or the source changes', () => {
  const store = createDraftStore<string[]>();
  store.write('wb1', ['a'], ['a', 'edited']);
  assert.deepEqual(store.read('wb1', ['a']), ['a', 'edited']);
  assert.equal(store.read('wb2', ['a']), null);
  assert.equal(store.read('wb1', ['changed elsewhere']), null);
  store.write('wb1', ['a'], ['a']);
  assert.equal(store.read('wb1', ['a']), null);
  store.write(null, [], ['x']);
  assert.equal(store.read(null, []), null);
});
