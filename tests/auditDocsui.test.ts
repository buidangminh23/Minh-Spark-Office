import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Schema } from '@tiptap/pm/model';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import QRCode from 'qrcode';
import { removeSoftHyphens, SOFT_HYPHEN } from '../src/editors/doc/ui/softHyphen';
import { clearFormattingMarks } from '../src/editors/doc/ui/clearFormat';
import { clampQrSize, safeQrDataUrl } from '../src/editors/doc/ui/qrImage';
import { changedFields } from '../src/editors/doc/ui/dialogDiff';
import { buildSlideContent, docSlideSections } from '../src/editors/doc/ui/docSlides';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*', toDOM: () => ['p', 0] },
    heading: { group: 'block', content: 'inline*', attrs: { level: { default: 1 } }, toDOM: () => ['h1', 0] },
    bulletList: { group: 'block', content: 'listItem+', toDOM: () => ['ul', 0] },
    listItem: { content: 'paragraph', toDOM: () => ['li', 0] },
    text: { group: 'inline' },
  },
  marks: {
    bold: { toDOM: () => ['strong', 0] },
    textStyle: { attrs: { color: { default: null } }, toDOM: () => ['span', 0] },
    link: { attrs: { href: { default: '' } }, inclusive: false, toDOM: () => ['a', 0] },
    insertion: { attrs: { author: { default: '' } }, inclusive: false, toDOM: () => ['ins', 0] },
  },
});
const text = (value: string, marks: { type: string; attrs?: Record<string, unknown> }[] = []) => ({ type: 'text', text: value, ...(marks.length ? { marks } : {}) });
const doc = (...blocks: unknown[]) => schema.nodeFromJSON({ type: 'doc', content: blocks });
const para = (...parts: unknown[]) => ({ type: 'paragraph', content: parts });

test('removing soft hyphens across several paragraphs deletes only the hyphens', () => {
  const state = EditorState.create({ doc: doc(para(text(`ab${SOFT_HYPHEN}cd`)), para(text(`ef${SOFT_HYPHEN}gh${SOFT_HYPHEN}ij`)), para(text(`k${SOFT_HYPHEN}l`))) });
  const tr = removeSoftHyphens(state.tr);
  assert.deepEqual(tr.doc.content.content.map((node) => node.textContent), ['abcd', 'efghij', 'kl']);
});

test('removing soft hyphens leaves a document without any untouched', () => {
  const state = EditorState.create({ doc: doc(para(text('plain')), para(text('text'))) });
  assert.equal(removeSoftHyphens(state.tr).docChanged, false);
});

test('clearing formatting removes bold and colour but keeps links and tracked insertions', () => {
  const marks = [{ type: 'bold' }, { type: 'textStyle', attrs: { color: '#ff0000' } }, { type: 'link', attrs: { href: 'https://example.com' } }, { type: 'insertion', attrs: { author: 'A' } }];
  const base = EditorState.create({ doc: doc(para(text('styled', marks))) });
  const state = base.apply(base.tr.setSelection(TextSelection.create(base.doc, 1, 7)));
  const tr = clearFormattingMarks(state.tr);
  const names = tr.doc.firstChild!.firstChild!.marks.map((mark) => mark.type.name).sort();
  assert.deepEqual(names, ['insertion', 'link']);
});

test('clearing formatting at a caret keeps only link and tracking marks as stored marks', () => {
  const marks = [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://example.com' } }];
  const base = EditorState.create({ doc: doc(para(text('styled', marks))) });
  const state = base.apply(base.tr.setSelection(TextSelection.create(base.doc, 3)));
  const tr = clearFormattingMarks(state.tr);
  assert.deepEqual((tr.storedMarks ?? []).map((mark) => mark.type.name), ['link']);
});

test('QR size is clamped and never NaN', () => {
  assert.equal(clampQrSize(1000), 500);
  assert.equal(clampQrSize(1), 80);
  assert.equal(clampQrSize(''), 220);
  assert.equal(clampQrSize(0), 220);
  assert.equal(clampQrSize('150,4'), 150);
  assert.equal(clampQrSize(Number.NaN), 220);
});

test('QR generation failure yields an empty image instead of a stale one', async () => {
  const tooLong = 'x'.repeat(8000);
  await assert.rejects(QRCode.toDataURL(tooLong));
  assert.equal(await safeQrDataUrl(() => QRCode.toDataURL(tooLong)), '');
  assert.match(await safeQrDataUrl(() => QRCode.toDataURL('https://example.com')), /^data:image\/png;base64,/);
});

test('dialog diff reports only the fields the user touched', () => {
  const start = { font: 'Arial', size: '12', bold: false, color: '#1f2430' };
  assert.equal(changedFields(start, { ...start }).size, 0);
  assert.deepEqual([...changedFields(start, { ...start, size: '14' })], ['size']);
});

test('slide sections count each list item once and group paragraphs under headings', () => {
  const sections = docSlideSections(doc(
    { type: 'heading', attrs: { level: 1 }, content: [text('Intro')] },
    para(text('first point')),
    { type: 'bulletList', content: [{ type: 'listItem', content: [para(text('alpha'))] }, { type: 'listItem', content: [para(text('beta'))] }] },
    { type: 'heading', attrs: { level: 1 }, content: [text('Next')] },
    para(text('second point')),
  ), 'Report.docx');
  assert.deepEqual(sections.map((section) => section.title), ['Report', 'Intro', 'Next']);
  assert.deepEqual(sections[1].bullets, ['first point', 'alpha', 'beta']);
  assert.deepEqual(sections[2].bullets, ['second point']);
});

test('slide file content carries the slide kind so the app can open it', () => {
  const content = buildSlideContent([{ title: 'Report', bullets: [] }, { title: 'Intro', bullets: ['a', 'b'] }], 'Report.docx');
  assert.equal(content.kind, 'slide');
  assert.equal(content.presentation.slides.length, 2);
  assert.equal(content.presentation.title, 'Report');
});

import { applyProofFixes, knownIds } from '../src/editors/doc/ui/proofFix';

test('proofread fix inserts a suggestion as plain text, never parsed markup', () => {
  const state = EditorState.create({ doc: doc(para(text('a teh b'))) });
  const tr = state.tr;
  const applied = applyProofFixes(tr, [{ from: 3, to: 6, text: 'teh', suggestion: '<b>the</b> & co' }]);
  assert.equal(applied, 1);
  assert.equal(tr.doc.textContent, 'a <b>the</b> & co b');
});

test('proofread fixes skip stale and overlapping issues and report the real count', () => {
  const state = EditorState.create({ doc: doc(para(text('aa bb cc'))) });
  const tr = state.tr;
  const applied = applyProofFixes(tr, [
    { from: 1, to: 3, text: 'aa', suggestion: 'AA' },
    { from: 2, to: 4, text: 'zz', suggestion: 'X' },
    { from: 4, to: 6, text: 'zz', suggestion: 'Y' },
    { from: 7, to: 9, text: 'cc', suggestion: null },
  ]);
  assert.equal(applied, 1);
  assert.equal(tr.doc.textContent, 'AA bb cc');
});

test('quick access ignores saved command ids that no longer exist', () => {
  assert.deepEqual(knownIds(['undo', 'gone', 'save'], ['undo', 'redo', 'save'] as const), ['undo', 'save']);
  assert.deepEqual(knownIds([], ['undo'] as const), []);
});
