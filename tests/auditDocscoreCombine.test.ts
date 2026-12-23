import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getSchema, type Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { EditorState } from '@tiptap/pm/state';
import type { Transaction } from '@tiptap/pm/state';
import { DeletionMark, FormatChangeMark, InsertionMark, collectChanges } from '../src/editors/doc/trackChanges';
import { combineAsTrackedChanges } from '../src/editors/doc/reviewCombine';
import { diffWords } from '../src/editors/doc/docTools';

const schema = getSchema([StarterKit, Image.configure({ inline: true }), InsertionMark, DeletionMark, FormatChangeMark]);

const combine = (blocks: unknown[], other: string) => {
  const holder = { state: EditorState.create({ doc: schema.nodeFromJSON({ type: 'doc', content: blocks }) }) };
  const editor = { schema, get state() { return holder.state; }, view: { dispatch: (tr: Transaction) => { holder.state = holder.state.apply(tr); } } } as unknown as Editor;
  combineAsTrackedChanges(editor, other, 'B');
  return collectChanges(holder.state.doc).map((change) => `${change.kind}:${change.text}`);
};
const para = (...parts: unknown[]) => ({ type: 'paragraph', content: parts });
const text = (value: string) => ({ type: 'text', text: value });

test('combining ignores differences in whitespace only', () => {
  assert.deepEqual(combine([para(text('alpha  beta   gamma delta'))], 'alpha beta gamma epsilon'), ['deletion:delta', 'insertion:epsilon']);
});

test('combining ignores leading and trailing blanks of the paragraph', () => {
  assert.deepEqual(combine([para(text('  alpha beta  '))], 'alpha gamma'), ['deletion:beta', 'insertion:gamma']);
});

test('combining does not delete an inline image that the other text cannot contain', () => {
  const image = { type: 'image', attrs: { src: 'data:image/png;base64,AAAA' } };
  assert.deepEqual(combine([para(text('see'), image, text('here now'))], 'seehere then'), ['deletion:now', 'insertion:then']);
});

test('word diff treats runs of spaces as equal', () => {
  assert.deepEqual(diffWords('a  b', 'a b'), [{ type: 'same', text: 'a  b' }]);
});
