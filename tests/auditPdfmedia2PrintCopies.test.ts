import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composePages, expandCopies, duplexSide } from '../src/components/print/printOutput.ts';

const sheet = { key: 'k', paper: { w: 210, h: 297 }, orientation: 'portrait' as const, margins: { top: 0, right: 0, bottom: 0, left: 0 }, cells: [], items: [0] };
const pagesOf = (count: number) => composePages(Array.from({ length: count }, (_, i) => ({ ...sheet, key: `k${i}` })), Array.from({ length: count }, (_, i) => i), 1);
const ids = (run: ReturnType<typeof expandCopies>) => run.map((p) => (p ? p.slots[0].sheet + 1 : 0)).join(',');

test('automatic duplex with uncollated copies keeps page pairs on the same sheet', () => {
  assert.equal(ids(expandCopies(pagesOf(4), 2, false, false, true)), '1,2,1,2,3,4,3,4');
});

test('automatic duplex with collated copies and odd pages starts every copy on a new sheet', () => {
  assert.equal(ids(expandCopies(pagesOf(3), 2, true, false, true)), '1,2,3,0,1,2,3,0');
});

test('automatic duplex with one copy adds no blank page', () => {
  assert.equal(ids(expandCopies(pagesOf(3), 1, true, false, true)), '1,2,3');
  assert.equal(ids(expandCopies(pagesOf(3), 1, false, false, true)), '1,2,3');
});

test('uncollated odd pages with several copies pad the last sheet back', () => {
  assert.equal(ids(expandCopies(pagesOf(3), 2, false, false, true)), '1,2,1,2,3,0,3,0');
});

test('manual duplex ordering is unchanged', () => {
  const run = expandCopies(pagesOf(3), 2, true, true);
  assert.equal(ids(duplexSide(run, 'front', false)), '1,3,1,3');
});
