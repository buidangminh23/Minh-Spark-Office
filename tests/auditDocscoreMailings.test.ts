import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jsonToPlain } from '../src/editors/doc/mailingsRun';

const text = (value: string) => ({ type: 'text', text: value });
const para = (value: string) => ({ type: 'paragraph', content: value ? [text(value)] : [] });
const cell = (value: string) => ({ type: 'tableCell', content: [para(value)] });

test('plain text mail keeps table rows on one line', () => {
  const json = { type: 'doc', content: [para('Kính gửi'), { type: 'table', content: [{ type: 'tableRow', content: [cell('Tên'), cell('SL')] }, { type: 'tableRow', content: [cell('Bút'), cell('3')] }] }, para('Cảm ơn')] };
  assert.equal(jsonToPlain(json), 'Kính gửi\nTên\tSL\nBút\t3\nCảm ơn');
});

test('plain text mail marks list items', () => {
  const item = (value: string, ...rest: unknown[]) => ({ type: 'listItem', content: [para(value), ...rest] });
  const json = { type: 'doc', content: [
    { type: 'bulletList', content: [item('Một'), item('Hai', { type: 'orderedList', content: [item('Hai a'), item('Hai b')] })] },
    { type: 'orderedList', attrs: { start: 3 }, content: [item('Ba'), item('Bốn')] },
  ] };
  assert.equal(jsonToPlain(json), '• Một\n• Hai\n  1. Hai a\n  2. Hai b\n3. Ba\n4. Bốn');
});

test('plain text mail keeps hard breaks and collapses blank runs', () => {
  const json = { type: 'doc', content: [{ type: 'paragraph', content: [text('a'), { type: 'hardBreak' }, text('b')] }, para(''), para(''), para(''), para('c')] };
  assert.equal(jsonToPlain(json), 'a\nb\n\nc');
});
