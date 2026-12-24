import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as Y from 'yjs';
import { announceExternalRename, createRenameKeeper, onExternalRename } from '../src/lib/externalRename.ts';
import { createTranslator } from '../src/lib/i18n/uiTranslator.ts';
import { hasLiveContent, seedLate } from '../src/lib/live/liveSeed.ts';
import { createServerClock, lockExpired } from '../src/lib/live/meshSignals.ts';
import { isNewName, textMatches, withExtension } from '../src/lib/shellActions.ts';
import type { FileContent } from '../src/lib/storage.ts';

const STALE = 60_000;

test('a rename from the home page survives later saves that still carry the old title', () => {
  const renames = createRenameKeeper();
  renames.renamed('a.docx', 'b.docx');
  assert.equal(renames.apply({ name: 'a.docx' }).name, 'b.docx');
  renames.renamed('b.docx', 'c.docx');
  assert.equal(renames.apply({ name: 'a.docx' }).name, 'c.docx');
  assert.equal(renames.apply({ name: 'b.docx' }).name, 'c.docx');
  assert.equal(renames.apply({ name: 'typed.docx' }).name, 'typed.docx');
  assert.equal(renames.apply({ name: 'a.docx' }).name, 'a.docx');
});

test('an editor that listens to renames reports that it handled them', () => {
  const target = new EventTarget();
  assert.equal(announceExternalRename('x', target), false);
  const heard: string[] = [];
  const stop = onExternalRename((name) => heard.push(name), target);
  assert.equal(announceExternalRename('y', target), true);
  stop();
  assert.equal(announceExternalRename('z', target), false);
  assert.deepEqual(heard, ['y']);
});

test('names and searches are compared the way people type them', () => {
  assert.equal(isNewName('  ', 'a'), false);
  assert.equal(isNewName('a', 'a'), false);
  assert.equal(isNewName('b', 'a'), true);
  assert.equal(textMatches('Báo cáo'.normalize('NFD'), 'BÁO CÁO quý.docx'), true);
  assert.equal(textMatches('báo cáo', 'Báo cáo.docx'.normalize('NFD')), true);
  assert.equal(textMatches('khác', 'Báo cáo.docx', undefined), false);
  assert.equal(textMatches('gia vat', 'Báo giá vật tư.xlsx'), true);
  assert.equal(textMatches('dong tien', 'Tệp.docx', 'Hợp đồng và tiền công'), true);
  assert.equal(textMatches('  '), true);
  assert.equal(withExtension('Bài thuyết trình mới', '.pptx'), 'Bài thuyết trình mới.pptx');
  assert.equal(withExtension('A.PPTX', '.pptx'), 'A.PPTX');
});

test('the seed lock age is judged by server time whatever the local clock says', () => {
  const server = 1_800_000_000_000;
  for (const skew of [-3_600_000, 0, 90_000, 3_600_000]) {
    let elapsed = 0;
    const clock = createServerClock(() => server + skew + elapsed);
    assert.equal(clock.serverNow(), null);
    assert.equal(lockExpired(server - 10 * STALE, clock.serverNow(), STALE), false);
    clock.observe(server);
    assert.equal(lockExpired(server - 5_000, clock.serverNow(), STALE), false);
    elapsed = 54_999;
    assert.equal(lockExpired(server - 5_000, clock.serverNow(), STALE), false);
    elapsed = 55_000;
    assert.equal(lockExpired(server - 5_000, clock.serverNow(), STALE), true);
  }
});

test('winning the seed late fills a shared deck once and leaves received content alone', () => {
  let saves = 0;
  const live = { ydoc: new Y.Doc(), save: async () => { saves += 1; } } as unknown as Parameters<typeof seedLate>[0];
  const content = { kind: 'slide', presentation: { slides: [{ id: 's1', elements: [] }] } } as unknown as FileContent;
  assert.equal(hasLiveContent(live, 'slide'), false);
  assert.equal(seedLate(live, content), true);
  assert.equal(hasLiveContent(live, 'slide'), true);
  assert.equal(seedLate(live, content), false);
  assert.equal(saves, 1);
});

test('a named import error is translated together with its message', () => {
  const translate = createTranslator(JSON.parse(readFileSync(new URL('../src/lib/i18n/en.json', import.meta.url), 'utf8')));
  assert.equal(translate('“a.docx”: Tệp trống, không có dữ liệu để mở.'), `"a.docx": ${translate('Tệp trống, không có dữ liệu để mở.')}`);
});
