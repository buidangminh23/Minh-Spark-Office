import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorkspaceStorage, type FileContent, type FileMeta } from '../src/lib/storage.ts';
import { createWindowSaves, OTHER_WINDOW_VERSION } from '../src/lib/windowSaves.ts';

const doc = (text: string) => ({ kind: 'doc', json: { type: 'doc', text }, page: {} }) as unknown as FileContent;
const textOf = (content?: FileContent) => (content as unknown as { json: { text: string } }).json.text;
const file = (id: string, updatedAt: number): FileMeta => ({ id, name: `${id}.docx`, kind: 'doc', createdAt: 0, updatedAt, openedAt: 0, starred: false, deletedAt: null, size: 0, preview: '' });

const openTwice = async (id: string) => {
  const storage = createWorkspaceStorage(null);
  await storage.saveFile(file(id, 1), doc('goc'));
  const windows = [createWindowSaves(), createWindowSaves()];
  for (const window of windows) window.opened(file(id, 1), doc('goc'));
  return { storage, windows };
};

test('the copy another window saved is kept as a version before it is replaced', async () => {
  const { storage, windows: [first, second] } = await openTwice('hai-cua-so');
  assert.equal(await first.save(storage, file('hai-cua-so', 2), doc('goc A')), false);
  assert.equal(await second.save(storage, file('hai-cua-so', 3), doc('goc B')), true);
  assert.equal(textOf(await storage.loadContent('hai-cua-so')), 'goc B');
  const versions = await storage.listVersions('hai-cua-so');
  assert.deepEqual(versions.map(({ label, content }) => [label, textOf(content)]), [[OTHER_WINDOW_VERSION, 'goc A']]);
  assert.equal(await second.save(storage, file('hai-cua-so', 4), doc('goc B2')), false);
  assert.equal((await storage.listVersions('hai-cua-so')).length, 1);
});

test('saves from one window, a rename elsewhere and equal content never create a version', async () => {
  const { storage, windows: [first, second] } = await openTwice('mot-cua-so');
  assert.deepEqual(await Promise.all([first.save(storage, file('mot-cua-so', 2), doc('a')), first.save(storage, file('mot-cua-so', 3), doc('ab'))]), [false, false]);
  await storage.updateMeta('mot-cua-so', { name: 'ten moi.docx' });
  assert.equal(await first.save(storage, file('mot-cua-so', 4), doc('abc')), false);
  assert.equal(await second.save(storage, file('mot-cua-so', 5), doc('abc')), false);
  assert.deepEqual(await storage.listVersions('mot-cua-so'), []);
});
