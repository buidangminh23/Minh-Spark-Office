import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { EditorState } from '@tiptap/pm/state';
import { buildEml, mailtoUrl, MAILTO_LIMIT } from '../src/editors/doc/mailMerge';
import { findMatches, replaceCurrent, searchKey, type SearchState } from '../src/editors/doc/search';
import { caseEdits } from '../src/editors/doc/docTools';
import { dataUrlParts } from '../src/editors/doc/docHtml';
import { safeCssColor, safeFontName, safeLanguage, styleSheetCss } from '../src/editors/doc/docStyles';
import { imageLayoutUpdate, percentWidthOf } from '../src/editors/doc/actions';
import { BASE_STYLES } from '../src/editors/doc/docStyles';
import type { PageSettings } from '../src/lib/storage';

const schema = getSchema([StarterKit]);
const para = (...parts: { text: string; marks?: { type: string }[] }[]) => ({ type: 'paragraph', content: parts.map((p) => ({ type: 'text', ...p })) });
const docOf = (...paragraphs: unknown[]) => schema.nodeFromJSON({ type: 'doc', content: paragraphs });
const OPTIONS = { matchCase: false, wholeWord: false, regex: false };

test('whole word with regex alternation applies to every alternative', () => {
  const doc = docOf(para({ text: 'concat catalog dog' }));
  const { results } = findMatches(doc, 'cat|dog', { ...OPTIONS, wholeWord: true, regex: true });
  assert.equal(results.length, 1);
  const text = doc.textBetween(results[0].from, results[0].to);
  assert.equal(text, 'dog');
});

test('replacing with text containing the search term moves on to the next match', () => {
  const doc = docOf(para({ text: 'cat cat' }));
  const state = EditorState.create({ doc });
  const { results } = findMatches(doc, 'cat', OPTIONS);
  const current: SearchState = { term: 'cat', options: OPTIONS, results, index: 0, error: null };
  const tr = state.tr;
  const index = replaceCurrent(tr, current, 'cats');
  assert.equal(tr.doc.textContent, 'cats cat');
  assert.equal(index, 1);
  assert.deepEqual(tr.getMeta(searchKey), { index: 1 });
});

test('mailto URL never throws on long bodies with emoji', () => {
  const body = '😀'.repeat(2000);
  const url = mailtoUrl('a@x.vn', 'Chủ đề', body);
  assert.ok(url.length <= MAILTO_LIMIT + 200);
  assert.doesNotThrow(() => decodeURIComponent(url));
});

test('mailto URL carries the Cc address', () => {
  assert.match(mailtoUrl('a@x.vn', 's', 'b', 'c@x.vn'), /&cc=c%40x\.vn&body=/);
});

test('eml header values cannot inject extra headers', () => {
  const eml = buildEml({ to: 'a@x.vn\r\nBcc: spy@evil.test', cc: 'c@x.vn\nBcc: other@evil.test', subject: 's', body: 'b', html: false });
  const lines = eml.split('\r\n');
  assert.equal(lines.filter((line) => /^Bcc:/i.test(line)).length, 0);
  assert.ok(lines[0].startsWith('To: a@x.vn'));
});

test('case change keeps one word across mark boundaries in sentence mode', () => {
  const doc = docOf(para({ text: 'hello ' }, { text: 'world', marks: [{ type: 'bold' }] }, { text: ' foo' }));
  const edits = caseEdits(doc, 1, doc.content.size - 1, 'sentence');
  assert.deepEqual(edits.map((edit) => edit.text), ['Hello ']);
});

test('case change keeps a word split by a mark together in title mode', () => {
  const doc = docOf(para({ text: 'hel' }, { text: 'lo', marks: [{ type: 'bold' }] }));
  const edits = caseEdits(doc, 1, doc.content.size - 1, 'title');
  assert.deepEqual(edits.map((edit) => edit.text), ['Hel']);
});

test('case change preserves marks of each edited text node', () => {
  const doc = docOf(para({ text: 'a ' }, { text: 'b', marks: [{ type: 'bold' }] }));
  const edits = caseEdits(doc, 1, doc.content.size - 1, 'upper');
  assert.equal(edits.length, 2);
  assert.equal(edits[1].marks[0].type.name, 'bold');
});

test('non-base64 data URL with a bare percent sign does not throw', () => {
  assert.doesNotThrow(() => dataUrlParts('data:image/svg+xml,<svg width="100%"></svg>'));
  assert.equal(dataUrlParts('data:image/svg+xml,<svg width="100%"></svg>'), null);
  assert.equal(dataUrlParts('data:image/png;base64,AAAA')?.extension, 'png');
  assert.equal(dataUrlParts('data:image/../../x;base64,AAAA')?.extension.includes('/'), false);
});

test('page font, language and style values cannot break out of the style element', () => {
  assert.equal(safeFontName('x"}</style><script>alert(1)</script>'), 'xstylescriptalert1script');
  assert.equal(safeLanguage('vi"><script>'), 'vi');
  assert.equal(safeCssColor('red;}</style><script>'), null);
  const page = { styles: { ...BASE_STYLES, h1: { name: 'h1', font: 'x"}</style><script>', color: 'red}</style>' } } } as unknown as PageSettings;
  const css = styleSheetCss(page);
  assert.ok(!css.includes('<'));
});

test('image settings keep a pixel width unless the user types a percentage', () => {
  assert.equal(percentWidthOf('480'), null);
  assert.equal(percentWidthOf('60%'), 60);
  assert.ok(!('width' in imageLayoutUpdate({ width: '', alt: 'a', align: 'inline' }, null)));
  assert.equal(imageLayoutUpdate({ width: '40', alt: 'a', align: 'inline' }, null).width, '40%');
  assert.equal(imageLayoutUpdate({ width: '60', alt: 'a', align: 'inline' }, 60).width, '60%');
});
