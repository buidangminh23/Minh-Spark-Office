import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import * as Y from 'yjs';
import { newElementId } from '../src/editors/slide/slideExtrasContext';
import { writeFlat, type FlatState } from '../src/lib/live/flatSync';
import { flattenPresentation, readSlides, sharedBase, SLIDE_MAP, unflattenPresentation, writeSlides } from '../src/lib/live/slideSync';
import { newCommentReply, newSlideComment } from '../src/lib/slideComments';
import type { PresentationData, SlideComment } from '../src/lib/slideTypes';
import { uid } from '../src/lib/workbookBasics';

const deck = (comments?: SlideComment[]) => ({ aspectRatio: '16:9', themeId: 'office-classic', title: 'Deck', slides: [{ id: 's1', layout: 'blank', background: { type: 'solid', value: '#fff' }, elements: [], ...(comments ? { comments } : {}) }] }) as unknown as PresentationData;
const flat = (presentation: PresentationData) => flattenPresentation({ kind: 'slide', presentation, comments: [] });

function people(start: PresentationData) {
  const base = flat(start);
  const docs = [new Y.Doc(), new Y.Doc()];
  writeSlides(docs[0], new Map() as FlatState, base, 'start');
  Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
  return {
    write: (index: number, next: PresentationData) => writeSlides(docs[index], base, flat(next), 'local'),
    exchange: () => {
      const updates = docs.map((doc) => Y.encodeStateAsUpdate(doc));
      Y.applyUpdate(docs[0], updates[1]);
      Y.applyUpdate(docs[1], updates[0]);
    },
    seen: (index: number) => unflattenPresentation(readSlides(docs[index]))!.presentation.slides[0].comments ?? [],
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

const embeddedDoc = (comments: SlideComment[]) => {
  const doc = new Y.Doc();
  const state = flat(deck());
  state.set('s:s1', JSON.stringify({ ...JSON.parse(state.get('s:s1')!), comments }));
  writeFlat(doc.getMap(SLIDE_MAP), state);
  return doc;
};
const shownIn = (doc: Y.Doc) => unflattenPresentation(readSlides(doc))!.presentation;
const edit = (doc: Y.Doc, change: (list: SlideComment[]) => SlideComment[]) => {
  const shown = shownIn(doc);
  const base = sharedBase(flat(shown), readSlides(doc));
  const next = { ...shown, slides: shown.slides.map((item) => ({ ...item, comments: change(item.comments ?? []) })) };
  writeSlides(doc, base, flat(next));
};
const old = [{ id: 'a', author: 'A', text: 'một', createdAt: 1 }, { id: 'b', author: 'B', text: 'hai', createdAt: 2 }] as SlideComment[];

test('changing one comment of a deck shared by an older version keeps the others', () => {
  const doc = embeddedDoc(old);
  edit(doc, (list) => list.map((item) => (item.id === 'a' ? { ...item, resolved: true } : item)));
  assert.deepEqual(shownIn(doc).slides[0].comments, [{ ...old[0], resolved: true }, old[1]]);
  edit(doc, (list) => [...list, newSlideComment(slide, null, 'C', 'ba')]);
  assert.deepEqual(texts(shownIn(doc).slides[0].comments!), ['ba', 'hai', 'một']);
  edit(doc, (list) => list.slice(1));
  assert.deepEqual(texts(shownIn(doc).slides[0].comments!), ['ba', 'hai']);
});

test('an older app rewriting the deck does not erase shared comments', () => {
  const doc = new Y.Doc();
  writeSlides(doc, new Map(), flat(deck(old)));
  writeFlat(doc.getMap(SLIDE_MAP), new Map([...flat(deck(old))].filter(([key]) => !/^[cr]:/.test(key))));
  assert.deepEqual(shownIn(doc).slides[0].comments, old);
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
