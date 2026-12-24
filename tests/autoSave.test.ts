import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SETTINGS } from '../src/lib/appSettings';
import { hasRealUnsavedChanges, unsavedKey, type UnsavedCopy } from '../src/lib/unsavedChanges';
import type { FileContent, FileMeta } from '../src/lib/storage';

const meta = (updatedAt: number): FileMeta => ({ id: 'doc-1', name: 'A.docx', kind: 'doc', createdAt: 0, updatedAt, openedAt: 0, starred: false, deletedAt: null, size: 0, preview: '' });
const copy = (at: number, kind: 'doc' | 'sheet' = 'doc') => ({ meta: meta(0), content: kind === 'doc' ? { kind: 'doc', json: {} } : { kind: 'sheet', workbook: {} }, at }) as unknown as UnsavedCopy;

test('auto save is off by default', () => {
  assert.equal(DEFAULT_SETTINGS.autoSave, false);
});

test('unsaved changes are offered whatever their age, but only for the same kind of file', () => {
  const saved = { kind: 'doc', json: { edited: true } } as unknown as FileContent;
  assert.equal(hasRealUnsavedChanges(copy(200), meta(100), saved), true);
  assert.equal(hasRealUnsavedChanges(copy(100), meta(100), saved), true);
  assert.equal(hasRealUnsavedChanges(copy(200, 'sheet'), meta(100), saved), false);
  assert.equal(hasRealUnsavedChanges(null, meta(100), saved), false);
});

test('unsaved changes are kept per account', () => {
  assert.notEqual(unsavedKey('uid-a', 'doc-1'), unsavedKey(null, 'doc-1'));
  assert.equal(unsavedKey(null, 'doc-1'), 'local:doc-1');
});
