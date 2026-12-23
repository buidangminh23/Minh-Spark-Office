import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import * as Y from 'yjs';
import { newElementId } from '../src/editors/slide/slideExtrasContext';
import { readFlat, type FlatState } from '../src/lib/live/flatSync';
import { writeLocalChanges } from '../src/lib/live/localChanges';
import { flattenPresentation, SLIDE_MAP, unflattenPresentation } from '../src/lib/live/slideSync';
import { newCommentReply, newSlideComment } from '../src/lib/slideComments';
import type { PresentationData, SlideComment } from '../src/lib/slideTypes';
import { uid } from '../src/lib/workbookBasics';

const deck = (comments?: SlideComment[]) => ({ aspectRatio: '16:9', themeId: 'office-classic', title: 'Deck', slides: [{ id: 's1', layout: 'blank', background: { type: 'solid', value: '#fff' }, elements: [], ...(comments ? { comments } : {}) }] }) as unknown as PresentationData;
const flat = (presentation: PresentationData) => flattenPresentation({ kind: 'slide', presentation, comments: [] });

function people(start: PresentationData) {
  const base = flat(start);
  const docs = [new Y.Doc(), new Y.Doc()];
  writeLocalChanges(docs[0].getMap(SLIDE_MAP), new Map() as FlatState, base, 'start');
  Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
  return {
    write: (index: number, next: PresentationData) => writeLocalChanges(docs[index].getMap(SLIDE_MAP), base, flat(next), 'local'),
    exchange: () => {
      const updates = docs.map((doc) => Y.encodeStateAsUpdate(doc));
      Y.applyUpdate(docs[0], updates[1]);
      Y.applyUpdate(docs[1], updates[0]);
    },
    seen: (index: number) => unflattenPresentation(readFlat(docs[index].getMap(SLIDE_MAP)))!.presentation.slides[0].comments ?? [],
  };
}

const slide = deck().slides[0];
const texts = (list: SlideComment[]) => list.map((item) => item.text).sort();

test('comments added by two people before either sees the other both survive', () => {
  const { write, exchange, seen } = people(deck());
  write(0, deck([newSlideComment(slide, null, 'A', 'của A')]));
  write(1, deck([newSlideComment(slide, null, 'B', 'của B')]));
  exchange();
  assert.deepEqual(texts(seen(0)), ['của A', 'của B']);
  assert.deepEqual(seen(1), seen(0));
});

test('replies written at the same time to one comment both survive', () => {
  const thread = newSlideComment(slide, null, 'A', 'gốc');
  const { write, exchange, seen } = people(deck([thread]));
  write(0, deck([{ ...thread, replies: [newCommentReply('A', 'một')] }]));
  write(1, deck([{ ...thread, replies: [newCommentReply('B', 'hai')] }]));
  exchange();
  assert.deepEqual(seen(0)[0].replies?.map((reply) => reply.text).sort(), ['hai', 'một']);
  assert.deepEqual(seen(1), seen(0));
});

test('deleting a comment removes it for everyone and keeps a new one', () => {
  const thread = { ...newSlideComment(slide, null, 'A', 'gốc'), replies: [newCommentReply('A', 'một')] };
  const { write, exchange, seen } = people(deck([thread]));
  write(0, deck([]));
  write(1, deck([thread, newSlideComment(slide, null, 'B', 'mới')]));
  exchange();
  assert.deepEqual(texts(seen(0)), ['mới']);
  assert.deepEqual(seen(1), seen(0));
});

test('comments keep every field and order through the shared form', () => {
  const list: SlideComment[] = [
    { id: 'cm-{A:1}', author: 'A', text: 'x', createdAt: 5, resolved: true, elementId: 'e', position: { x: 1, y: 2 }, replies: [{ id: 'z', author: 'B', text: '1', createdAt: 6 }, { id: 'a', author: 'B', text: '2', createdAt: 7 }] },
    { id: 'cm-0', author: 'A', text: 'y', createdAt: 4, replies: [] },
  ];
  for (const start of [deck(), deck([]), deck(list)]) assert.deepEqual(unflattenPresentation(flat(start))!.presentation, start);
});

test('comments stored inside the slide by an older version are still read', () => {
  const state = flat(deck());
  const comments = [{ id: 'old', author: 'A', text: 'cũ', createdAt: 1 }];
  state.set('s:s1', JSON.stringify({ ...JSON.parse(state.get('s:s1')!), comments }));
  assert.deepEqual(unflattenPresentation(state)!.presentation.slides[0].comments, comments);
});

test('objects made in the same millisecond never share an id', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const ids = Array.from({ length: 2000 }, () => [uid('el-text'), newElementId('text'), newSlideComment(slide, null, 'A', 'x').id]).flat();
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => id.startsWith('el-text-') || id.startsWith('cm-')));
});

test('no slide editor file builds an id from the clock alone', () => {
  const folder = new URL('../src/editors/slide/', import.meta.url);
  const clockIds = readdirSync(folder).filter((name) => /\.tsx?$/.test(name)).flatMap((name) => readFileSync(new URL(name, folder), 'utf8').split('\n')
    .filter((line) => /\b(id|\w+Id|stamp)\b\s*[:=].*Date\.now\(\)/.test(line) && !line.includes('Math.random()')).map((line) => `${name}: ${line.trim()}`));
  assert.deepEqual(clockIds, []);
});
