import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createImportQueue } from '../src/lib/importQueue.ts';
import { strayFileDrop } from '../src/lib/fileDropGuard.ts';
import { createServerClock, createSignalInbox, parseMeshSignal } from '../src/lib/live/meshSignals.ts';
import { copyText, guarded, localDateStamp, renamePatch } from '../src/lib/shellActions.ts';
import { clearRequestedTab, requestedTabId, restoredActiveTab, saveAllOpenDocuments, type TabHost } from '../src/lib/documentTabs.ts';
import { shellWindow } from '../src/lib/shellWindow.ts';
import { setLanguage } from '../src/lib/i18n/language.ts';
import { publishUpdaterStatus, updaterSource } from '../src/lib/updaterStatus.ts';
import { getBackupActions, UPDATE_EVENTS } from '../src/components/settings/settingsShared.ts';
import { pageDefaultsWithoutFont, resetAllPreferences, setAutoUpdate } from '../src/lib/settings/resetPreferences.ts';
import { copySourceFile, loadSourceFile, removeSourceFile, saveSourceFile } from '../src/lib/sourceFiles.ts';
import { hasRealUnsavedChanges, type UnsavedCopy } from '../src/lib/unsavedChanges.ts';
import { initials, isValidEmail } from '../src/lib/teams.ts';
import type { DocContent, FileMeta } from '../src/lib/storage.ts';

function fakeStorage(full = () => false) {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { if (full()) throw new Error('blocked'); values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    },
  });
  return values;
}

function frames(query = '?officeTab=doc-1') {
  let reloads = 0;
  const top = Object.assign(new EventTarget(), { location: { origin: 'https://o', search: '', href: 'https://o/', reload: () => { reloads += 1; } } }) as unknown as Window & Record<string, unknown>;
  (top as { parent: unknown }).parent = top;
  let frameReloads = 0;
  const frame = Object.assign(new EventTarget(), { parent: top, location: { origin: 'https://o', search: query, href: `https://o/${query}`, reload: () => { frameReloads += 1; } } }) as unknown as Window;
  return { top, frame, counts: () => ({ reloads, frameReloads }) };
}

test('an offer that arrives before its sender is known is answered once the sender appears', () => {
  const known = new Map<string, string>();
  const inbox = createSignalInbox(90_000, () => 0);
  inbox.push(parseMeshSignal({ from: 'b', fromUid: 'user-b', kind: 'offer', sdp: 'x' })!);
  assert.deepEqual(inbox.take((id) => known.get(id)), []);
  known.set('b', 'user-b');
  assert.deepEqual(inbox.take((id) => known.get(id)).map((signal) => signal.kind), ['offer']);
  assert.deepEqual(inbox.take((id) => known.get(id)), []);
});

test('held signals still require the sender account to match, expire, and stay bounded', () => {
  let now = 0;
  const inbox = createSignalInbox(90_000, () => now);
  inbox.push({ from: 'b', fromUid: 'intruder', kind: 'offer', sdp: 'x' });
  assert.deepEqual(inbox.take(() => 'user-b'), []);
  assert.deepEqual(inbox.take(() => 'intruder'), []);
  inbox.push({ from: 'c', fromUid: 'c', kind: 'offer', sdp: 'x' });
  now = 90_001;
  assert.deepEqual(inbox.take(() => 'c'), []);
  for (let index = 0; index < 100; index += 1) inbox.push({ from: `p${index}`, fromUid: 'u', kind: 'offer', sdp: '' });
  assert.equal(inbox.take(() => 'u').length, 64);
  assert.equal(parseMeshSignal({ from: 'b', fromUid: 'b', kind: 'other', sdp: 'x' }), null);
});

test('a wrong clock on this computer does not make active peers look stale', () => {
  const server = 1_700_000_000_000;
  const local = server + 300_000;
  const clock = createServerClock(() => local);
  assert.equal(local - clock.toLocal(server), 300_000);
  clock.observe(server);
  assert.equal(local - clock.toLocal(server - 5_000), 5_000);
});

test('every chosen file is opened in order, one at a time, even after a failure', async () => {
  const log: string[] = [];
  let running = 0;
  const add = createImportQueue(async (file) => {
    running += 1;
    assert.equal(running, 1);
    await new Promise((resolve) => setTimeout(resolve, 2));
    log.push(file.name);
    running -= 1;
    if (file.name === 'b') throw new Error('broken');
  });
  const file = (name: string) => ({ name }) as File;
  void add([file('a'), file('b')]);
  await add([file('c')]);
  assert.deepEqual(log, ['a', 'b', 'c']);
  await add(null);
});

test('an unhandled file drop is stopped but file inputs and handled drops are left alone', () => {
  const event = (over: object) => ({ defaultPrevented: false, dataTransfer: { types: ['Files'] }, target: { localName: 'div' }, ...over }) as unknown as DragEvent;
  assert.equal(strayFileDrop(event({})), true);
  assert.equal(strayFileDrop(event({ defaultPrevented: true })), false);
  assert.equal(strayFileDrop(event({ target: { localName: 'input', type: 'file' } })), false);
  assert.equal(strayFileDrop(event({ dataTransfer: { types: ['text/plain'] } })), false);
});

test('renaming a file on the home page keeps its unsaved changes recoverable', () => {
  const doc = (json: string) => ({ kind: 'doc', json, page: {} }) as unknown as DocContent;
  const meta = { id: 'd', name: 'a.docx', kind: 'doc', updatedAt: 100 } as FileMeta;
  const kept: UnsavedCopy = { meta, content: doc('new'), at: 200 };
  assert.equal(hasRealUnsavedChanges(kept, { ...meta, ...renamePatch('b.docx') }, doc('old')), true);
});

test('the backup file name uses the local calendar day', () => {
  assert.equal(localDateStamp(new Date(2026, 11, 3, 0, 30)), '2026-12-03');
});

test('a failing file action reports instead of rejecting', async () => {
  let failures = 0;
  await guarded(async (_name: string) => { throw new Error('quota'); }, () => { failures += 1; })('x');
  assert.equal(failures, 1);
});

test('saving every document gives up instead of waiting forever', async () => {
  const { top, frame } = frames();
  top.__minhOfficeTabs = { saveAll: () => new Promise<boolean>(() => undefined) } as unknown as TabHost;
  assert.equal(await saveAllOpenDocuments(frame, 10), false);
});

test('a new window opened from a document tab shows that document', () => {
  const { frame } = frames();
  assert.equal(requestedTabId(frame), null);
  let replaced = '';
  const win = { location: { search: '?officeTab=doc-1&x=1', href: 'https://o/?officeTab=doc-1&x=1' }, history: { state: null, replaceState: (_s: unknown, _t: string, url: string) => { replaced = url; } } } as unknown as Window;
  (win as { parent: unknown }).parent = win;
  assert.equal(requestedTabId(win), 'doc-1');
  clearRequestedTab(win);
  assert.equal(replaced, 'https://o/?x=1');
  assert.equal(restoredActiveTab({ requested: 'doc-1', stored: 'doc-2', home: () => true, known: () => true }), 'doc-1');
  assert.equal(restoredActiveTab({ requested: 'gone', stored: 'doc-2', home: () => false, known: (id) => id === 'doc-2' }), 'doc-2');
  assert.equal(restoredActiveTab({ requested: null, stored: 'doc-2', home: () => true, known: () => true }), null);
});

test('settings opened inside a document reach the shell window', () => {
  const values = fakeStorage();
  const { top, frame, counts } = frames();
  assert.equal(shellWindow(frame), top);
  assert.equal(shellWindow(top), top);
  const previous = globalThis.window;
  globalThis.window = frame as typeof globalThis.window;
  try {
    setLanguage('en');
    assert.deepEqual(counts(), { reloads: 1, frameReloads: 0 });
    const seen: unknown[] = [];
    top.addEventListener(UPDATE_EVENTS.auto, (event) => seen.push((event as CustomEvent).detail));
    setAutoUpdate(false);
    assert.equal(values.get('office-auto-check'), 'false');
    values.set('minh-docs-default-page', JSON.stringify({ fontFamily: 'Arial', fontSize: 20, size: 'A5' }));
    resetAllPreferences();
    assert.deepEqual(seen, [false, true]);
    assert.equal(values.has('office-auto-check'), false);
    assert.deepEqual(JSON.parse(values.get('minh-docs-default-page')!), { size: 'A5' });
    const source = { get: () => 'shell', subscribe: () => () => undefined };
    top.__minhOfficeUpdater = source;
    assert.equal(updaterSource(frame), source);
    const backup = { exportBackup() {}, importBackup() {} };
    top.__minhOfficeBackup = backup;
    assert.equal(getBackupActions(frame), backup);
  } finally {
    globalThis.window = previous;
  }
  publishUpdaterStatus({ phase: 'current', version: '1', nextVersion: '', percent: null });
  assert.equal(updaterSource(top).get().phase, 'current');
});

test('blocked storage does not throw while changing a preference', () => {
  fakeStorage(() => true);
  setAutoUpdate(false);
  assert.equal(pageDefaultsWithoutFont('{"fontSize":12}'), null);
  assert.equal(pageDefaultsWithoutFont('broken'), null);
});

test('a copied document keeps the original file it was imported from', async () => {
  await saveSourceFile('a', { name: 'a.docx', bytes: new Uint8Array([1, 2]), signature: 's' });
  await copySourceFile('a', 'b');
  await removeSourceFile('a');
  assert.equal(await loadSourceFile('a'), undefined);
  assert.deepEqual([...(await loadSourceFile('b'))!.bytes], [1, 2]);
  await copySourceFile('missing', 'c');
  assert.equal(await loadSourceFile('c'), undefined);
});

test('invite addresses and initials handle malformed domains and decomposed names', () => {
  assert.equal(isValidEmail('a@b..com'), false);
  assert.equal(isValidEmail('a@-b.com'), false);
  assert.equal(isValidEmail('a.b+c@mail.example.com.vn'), true);
  assert.equal(initials('Ánh'.normalize('NFD')), 'ÁN');
  assert.equal(initials('😀 Lan'), '😀L');
});

test('copying reports failure when the clipboard is refused or missing', async () => {
  assert.equal(await copyText('x', { writeText: async () => undefined }), true);
  assert.equal(await copyText('x', { writeText: async () => { throw new Error('denied'); } }), false);
  assert.equal(await copyText('x', undefined), typeof globalThis.navigator?.clipboard !== 'undefined');
});
