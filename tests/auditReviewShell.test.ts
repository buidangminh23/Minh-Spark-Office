import assert from 'node:assert/strict';
import test from 'node:test';
import { createRenameKeeper } from '../src/lib/externalRename.ts';
import { importErrorMessage } from '../src/lib/importErrors.ts';
import { keepImportedProjects } from '../src/lib/mos/importedDraft.ts';
import { composePages, expandCopies, pairsDuplexCopies } from '../src/components/print/printOutput.ts';
import en from '../src/lib/i18n/en.json' with { type: 'json' };

const dictionary = en as Record<string, string>;

test('typing the old name back after a Home rename is kept', () => {
  const keeper = createRenameKeeper();
  keeper.renamed('Báo cáo.pptx', 'Báo cáo1.pptx');
  assert.equal(keeper.apply({ name: 'Báo cáo.pptx' }).name, 'Báo cáo1.pptx');
  assert.equal(keeper.apply({ name: 'Báo cáo.pptx' }, true).name, 'Báo cáo.pptx');
  assert.equal(keeper.apply({ name: 'Báo cáo.pptx' }).name, 'Báo cáo.pptx');
});

test('saving a PDF with automatic duplex chosen adds no blank pages', () => {
  const pages = composePages(Array.from({ length: 3 }, () => ({ paper: { w: 210, h: 297 }, orientation: 'portrait' })) as never, [0, 1, 2], 1);
  assert.equal(pairsDuplexCopies('auto', 'pdf'), false);
  assert.equal(pairsDuplexCopies('auto', 'printer'), true);
  assert.equal(pairsDuplexCopies('auto', 'system'), true);
  assert.equal(pairsDuplexCopies('one', 'printer'), false);
  assert.equal(expandCopies(pages, 2, true, false, pairsDuplexCopies('auto', 'pdf')).length, 6);
});

test('an exam without imported projects can be paused when the project store is unavailable', async () => {
  assert.equal(typeof globalThis.indexedDB, 'undefined');
  assert.equal(await keepImportedProjects(null, []), true);
  assert.equal(await keepImportedProjects(null, [{ id: 'x' }] as never), false);
});

test('full storage and lost network are not reported as a damaged file', () => {
  const full = importErrorMessage(new DOMException('The quota has been exceeded.', 'QuotaExceededError'));
  const offline = importErrorMessage(new TypeError('Failed to fetch dynamically imported module: https://x/assets/a.js'));
  for (const message of [full, offline]) {
    assert.doesNotMatch(message, /hỏng/);
    assert.ok(dictionary[message]);
  }
  assert.match(full, /dung lượng/);
  assert.match(offline, /mạng/);
});
