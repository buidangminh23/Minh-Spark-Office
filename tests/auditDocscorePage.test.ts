import assert from 'node:assert/strict';
import { test } from 'node:test';
import { regionZones } from '../src/editors/doc/pageFormat';
import { basePage } from '../src/lib/storage';

const page = (patch: object) => ({ ...basePage(), header: 'ODD', headerEven: 'EVEN', differentOddEven: true, ...patch });

test('even pages use the even header by page number, not by physical position', () => {
  assert.equal(regionZones(page({}), 'header', 0, 4, 't')[0], 'ODD');
  assert.equal(regionZones(page({}), 'header', 1, 4, 't')[0], 'EVEN');
  assert.equal(regionZones(page({ pageNumberStart: 2 }), 'header', 0, 4, 't')[0], 'EVEN');
  assert.equal(regionZones(page({ pageNumberStart: 2 }), 'header', 1, 4, 't')[0], 'ODD');
  assert.equal(regionZones(page({ pageNumberStart: 7 }), 'header', 0, 4, 't')[0], 'ODD');
});

import { pageNumberParity } from '../src/editors/doc/pagination';

test('odd and even section breaks follow the first page number', () => {
  assert.equal(pageNumberParity(undefined, 0), 1);
  assert.equal(pageNumberParity(1, 1), 0);
  assert.equal(pageNumberParity(2, 0), 0);
  assert.equal(pageNumberParity(2, 1), 1);
  assert.equal(pageNumberParity(-1, 0), 1);
});

import type { Editor } from '@tiptap/core';
import { pageAtPos, pageLabelAtPos } from '../src/editors/doc/pagination';

test('page labels of tables of contents and fields follow the first page number', () => {
  const editor = (start?: number) => ({ storage: { pagination: { config: start === undefined ? null : { pageNumberStart: start }, result: { breaks: [{ pos: 10 }, { pos: 20 }] } } } }) as unknown as Editor;
  assert.equal(pageAtPos(editor(5), 25), 3);
  assert.equal(pageLabelAtPos(editor(5), 25), 7);
  assert.equal(pageLabelAtPos(editor(5), 3), 5);
  assert.equal(pageLabelAtPos(editor(), 25), 3);
});
