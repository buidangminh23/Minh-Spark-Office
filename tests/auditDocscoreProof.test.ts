import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proofreadText } from '../src/editors/doc/docTools';
import { testCondition } from '../src/editors/doc/mailMerge';

const messages = (text: string) => proofreadText(text).map((issue) => `${issue.message}:${issue.text}`);

test('legitimate Vietnamese reduplication is not reported as a repeated word', () => {
  assert.deepEqual(messages('Ngày ngày anh đến lớp.'), []);
  assert.deepEqual(messages('Cô bé xinh xinh đang cười.'), []);
  assert.deepEqual(messages('Mưa rơi dần dần trên phố.'), []);
});

test('doubled function words are still reported', () => {
  assert.deepEqual(messages('Đây là của của tôi.'), ['Từ bị lặp liên tiếp:của của']);
  assert.deepEqual(messages('Tôi có có một cuốn sách.'), ['Từ bị lặp liên tiếp:có có']);
});

test('English repetition is still reported', () => {
  assert.deepEqual(messages('This is the the best.'), ['Từ bị lặp liên tiếp:the the']);
});

test('offsets stay correct after a character whose lowercase is longer', () => {
  const issues = proofreadText('İ bổ xung thêm');
  assert.equal(issues.length, 1);
  assert.equal(issues[0].text, 'bổ xung');
  assert.equal(issues[0].start, 2);
});

test('merge conditions compare dd/mm/yyyy dates chronologically', () => {
  const row = { Ngay: '31/12/2024' };
  assert.equal(testCondition(row, { field: 'Ngay', op: 'lt', value: '01/01/2025' }), true);
  assert.equal(testCondition(row, { field: 'Ngay', op: 'gt', value: '01/01/2025' }), false);
  assert.equal(testCondition({ Ngay: '5/1/2025' }, { field: 'Ngay', op: 'eq', value: '05/01/2025' }), true);
  assert.equal(testCondition({ Ngay: '2025-01-05' }, { field: 'Ngay', op: 'ge', value: '04/01/2025' }), true);
  assert.equal(testCondition({ Ngay: '31/02/2025' }, { field: 'Ngay', op: 'lt', value: '01/03/2025' }), false);
});

test('merge conditions keep numeric and text comparison for non-dates', () => {
  assert.equal(testCondition({ N: '1.234,5' }, { field: 'N', op: 'gt', value: '999' }), true);
  assert.equal(testCondition({ N: 'Nguyễn' }, { field: 'N', op: 'eq', value: 'nguyen' }), true);
});
