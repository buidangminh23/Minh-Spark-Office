import assert from 'node:assert/strict';
import test from 'node:test';
import { commentPoint, duplicateComments, newSlideComment } from '../src/lib/slideComments';
import { buildMergedSlides } from '../src/lib/slideMailMerge';
import type { SlideData, SlideElement } from '../src/lib/slideTypes';

const element = { id: 'box', type: 'shape', x: 20, y: 30, width: 40, height: 10 } as SlideElement;
const slide = { id: 's1', title: 'S', layout: 'blank', background: { type: 'color', value: '#fff' }, elements: [element] } as unknown as SlideData;

test('a new comment is placed on its element and follows it', () => {
  const comment = newSlideComment(slide, element, 'A', 'note');
  assert.equal(comment.elementId, 'box');
  assert.deepEqual(commentPoint(comment, [element]), { x: 60, y: 30 });
  assert.deepEqual(commentPoint(comment, [{ ...element, x: 0, y: 5 }]), { x: 40, y: 5 });
});

test('comments in the same place do not cover each other', () => {
  for (const target of [null, element]) {
    const first = newSlideComment(slide, target, 'A', 'one');
    const second = newSlideComment({ ...slide, comments: [first] }, target, 'A', 'two');
    assert.notDeepEqual(commentPoint(first, [element]), commentPoint(second, [element]));
  }
});

test('a marker never leaves the slide', () => {
  const comment = { ...newSlideComment(slide, null, 'A', 'one'), position: { x: 140, y: -20 } };
  assert.deepEqual(commentPoint(comment, []), { x: 100, y: 0 });
});

test('a duplicated slide owns separate comments that point at its own elements', () => {
  const comment = { ...newSlideComment(slide, element, 'A', 'note'), replies: [{ id: 'r1', author: 'B', text: 'ok', createdAt: 1 }] };
  const [copy] = duplicateComments([comment], new Map([['box', 'box-2']]));
  assert.notEqual(copy.id, comment.id);
  assert.notEqual(copy.replies?.[0].id, 'r1');
  assert.equal(copy.replies?.[0].text, 'ok');
  assert.equal(copy.elementId, 'box-2');
});

test('mail merge keeps every comment on the element it belongs to', () => {
  const template = { ...slide, comments: [newSlideComment(slide, element, 'A', 'note')] };
  const [merged] = buildMergedSlides(template, { headers: ['name'], records: [{ name: 'x' }] } as never, 't');
  assert.equal(merged.comments?.[0].elementId, merged.elements[0].id);
});
