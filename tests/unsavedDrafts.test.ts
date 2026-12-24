import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { transformSync } from 'esbuild';
import { createWindowSaves } from '../src/lib/windowSaves.ts';
import { createEditTracker } from '../src/lib/editTracker.ts';
import { createDraftSession, discardUnsaved, keepUnsaved, loadCurrentContent, pruneUnsaved, readUnsaved, sameDocument, withCurrentContents } from '../src/lib/unsavedChanges.ts';
import type { FileContent, FileMeta, WorkspaceBackup } from '../src/lib/storage.ts';

const doc = (text: string) => ({ kind: 'doc', json: { type: 'doc', text }, page: {} }) as unknown as FileContent;
const file = (id: string, updatedAt = 1_000): FileMeta => ({ id, name: `${id}.docx`, kind: 'doc', createdAt: 0, updatedAt, openedAt: 0, starred: false, deletedAt: null, size: 0, preview: '' });
const textOf = (content: FileContent | undefined) => (content as unknown as { json: { text: string } } | undefined)?.json.text;
const draftOf = async (id: string) => textOf((await readUnsaved(null, id))?.content);

const offeredTexts = async (id: string) => {
  const session = createDraftSession();
  const texts: (string | undefined)[] = [];
  for (let found = await session.open(null, file(id), doc('saved')); found; found = session.next()) {
    texts.push(textOf(found.copy.content));
    await session.choose(found.copy, false);
  }
  return texts.sort();
};

function between(path: string, start: string, end: string, wrap = (code: string) => code) {
  const source = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Missing ${start} in ${path}`);
  return transformSync(wrap(source.slice(from, to)), { loader: 'tsx' }).code;
}

test('an untouched document has nothing to save, an edited one has until it is stored', () => {
  const edits = createEditTracker();
  assert.equal(edits.needsSave(false), false);
  assert.equal(edits.needsSave(true), false);
  const first = edits.edit();
  assert.equal(edits.needsSave(false), true);
  const second = edits.edit();
  edits.stored(first, false);
  assert.equal(edits.needsSave(false), true);
  edits.stored(second, false);
  assert.equal(edits.needsSave(false), false);
  assert.equal(edits.needsSave(true), true);
  edits.stored(second, true);
  assert.equal(edits.needsSave(true), false);
});

test('a restored draft still has to reach the file when auto save is on', () => {
  const edits = createEditTracker(true);
  assert.equal(edits.needsSave(false), false);
  assert.equal(edits.needsSave(true), true);
  edits.stored(edits.current(), true);
  assert.equal(edits.needsSave(true), false);
});

test('a draft older than the saved copy is offered and says that the saved copy changed', async () => {
  await keepUnsaved(null, file('older'), doc('draft'), 2_000, 1_000);
  const found = await createDraftSession().open(null, file('older', 3_000), doc('from another computer'));
  assert.equal(textOf(found?.copy.content), 'draft');
  assert.equal(found?.savedSince, true);
  assert.equal(await draftOf('older'), 'draft');
});

test('a saved copy written between the draft base and the draft itself also counts as changed', async () => {
  await keepUnsaved(null, file('between'), doc('draft'), 5_000, 1_000);
  const session = createDraftSession();
  assert.equal((await session.open(null, file('between', 3_000), doc('other')))?.savedSince, true);
  assert.equal((await session.open(null, file('between', 1_000), doc('other')))?.savedSince, false);
});

test('choosing the saved copy keeps the draft until the document is edited', async () => {
  await keepUnsaved(null, file('declined'), doc('draft'), 2_000, 1_000);
  const session = createDraftSession();
  const found = await session.open(null, file('declined'), doc('saved'));
  await session.choose(found!.copy, false);
  await session.keep(null, file('declined'), doc('saved'), doc('saved'));
  await session.saved(file('declined'), false, session.startSave());
  assert.equal(await draftOf('declined'), 'draft');
  await session.keep(null, file('declined'), doc('edited'), doc('saved'));
  assert.equal(await draftOf('declined'), 'edited');
});

test('undoing back to the saved content removes the draft this window wrote', async () => {
  const session = createDraftSession();
  await session.open(null, file('undone'), doc('saved'));
  await session.keep(null, file('undone'), doc('edited'), doc('saved'));
  assert.equal(await draftOf('undone'), 'edited');
  await session.keep(null, file('undone'), doc('saved'), doc('saved'));
  assert.equal(await readUnsaved(null, 'undone'), null);
});

test('saving in one window never removes a draft written by another window', async () => {
  const session = createDraftSession();
  await session.open(null, file('windows'), doc('saved'));
  await keepUnsaved(null, file('windows'), doc('other window'), 9_000, 1_000);
  await session.keep(null, file('windows'), doc('saved'), doc('saved'));
  await session.saved(file('windows', 9_500), true, session.startSave());
  assert.equal(await draftOf('windows'), 'other window');
});

test('duplicate, team publishing and backup use the unsaved changes, unless declined or overtaken', async () => {
  const load = async () => doc('saved');
  await keepUnsaved(null, file('copy'), doc('draft'), 2_000, 1_000);
  assert.equal(textOf(await loadCurrentContent(null, file('copy'), load)), 'draft');
  assert.equal(textOf(await loadCurrentContent(null, file('copy', 3_000), load)), 'saved');
  const backup = { format: 'minh-office-backup', version: 3, exportedAt: '', files: [file('copy'), file('plain')], contents: { copy: doc('saved'), plain: doc('plain') }, versions: {} } as unknown as WorkspaceBackup;
  const complete = await withCurrentContents(null, backup);
  assert.equal(textOf(complete.contents.copy), 'draft');
  assert.equal(textOf(complete.contents.plain), 'plain');
  assert.equal(textOf(backup.contents.copy), 'saved');
  const session = createDraftSession();
  const found = await session.open(null, file('copy'), doc('saved'));
  await session.choose(found!.copy, false);
  assert.equal(textOf(await loadCurrentContent(null, file('copy'), load)), 'saved');
  assert.equal(await loadCurrentContent(null, file('missing'), async () => undefined), undefined);
});

test('the app keeps a declined draft through an unedited save and replaces it only on a real save', async () => {
  const code = between('src/App.tsx', '  const handleSaveActive =', '  const handleRenameActive =');
  const meta = file('app');
  let stored = doc('saved');
  await keepUnsaved('u', meta, doc('draft'), 2_000, 1_000);
  const draft = createDraftSession();
  await draft.choose((await draft.open('u', meta, stored))!.copy, false);
  const storage = { saveFile: async (_meta: FileMeta, content: FileContent) => { stored = content; }, listVersions: async () => [], listFiles: async () => [meta], loadContent: async () => stored, saveVersion: async () => { throw new Error('unexpected version'); } };
  const env: Record<string, unknown> = {
    draft, windowSaves: createWindowSaves(), saveChannel: { current: null }, user: { uid: 'u' }, login: async () => ({ uid: 'u' }), accountWorkspace: () => storage, storage, currentStorage: { current: storage },
    renames: { apply: (value: FileMeta) => value }, getSettings: () => ({ autoSave: false }), activeDocument: { current: meta }, activeContent: stored,
    isNewName: () => false, loadContent: async () => stored, listFiles: async () => [meta], sameDocument, setActiveMeta() {}, setActiveContent() {}, host: null, frameId: 'app', ui: { toast() {} },
  };
  const save = new Function(...Object.keys(env), `${code}\nreturn handleSaveActive;`)(...Object.values(env)) as (meta: FileMeta, content: FileContent, explicit?: boolean) => Promise<boolean>;
  const draftText = async () => textOf((await readUnsaved('u', 'app'))?.content);
  assert.equal(await save(meta, stored), true);
  assert.equal(await save(meta, stored, true), true);
  assert.equal(await draftText(), 'draft');
  assert.equal(await save(meta, doc('edited')), true);
  assert.equal(textOf(stored), 'saved');
  assert.equal(await draftText(), 'edited');
  assert.equal(await save(meta, doc('edited'), true), true);
  assert.equal(textOf(stored), 'edited');
  assert.equal(await readUnsaved('u', 'app'), null);
});

test('two browser tabs on one file each keep their own draft', async () => {
  const load = async () => doc('saved');
  const first = createDraftSession();
  const second = createDraftSession();
  await first.open(null, file('two-tabs'), doc('saved'));
  await second.open(null, file('two-tabs'), doc('saved'));
  await first.keep(null, file('two-tabs'), doc('first'), doc('saved'));
  await second.keep(null, file('two-tabs'), doc('second'), doc('saved'));
  await first.ensure(load);
  await second.saved(file('two-tabs', 3_000), true, second.startSave());
  const reopened = createDraftSession();
  assert.equal(textOf((await reopened.open(null, file('two-tabs', 3_000), doc('second')))?.copy.content), 'first');
  assert.equal(reopened.next()?.savedSince, true);
});

test('every kept draft is offered in turn until one is opened', async () => {
  for (const text of ['first', 'second']) {
    const session = createDraftSession();
    await session.keep(null, file('turns'), doc(text), doc('saved'));
  }
  const session = createDraftSession();
  const offered: (string | undefined)[] = [];
  for (let found = await session.open(null, file('turns'), doc('saved')); found; found = session.next()) {
    offered.push(textOf(found.copy.content));
    await session.choose(found.copy, false);
  }
  assert.deepEqual(offered.sort(), ['first', 'second']);
});

test('closing a tab keeps its edits again when another tab dropped the draft, unless they are saved', async () => {
  const closing = createDraftSession();
  await closing.open(null, file('dropped'), doc('saved'));
  await closing.keep(null, file('dropped'), doc('mine'), doc('saved'));
  const other = createDraftSession();
  await other.choose((await other.open(null, file('dropped'), doc('saved')))!.copy, false);
  await new Promise((done) => setTimeout(done, 5));
  await other.keep(null, file('dropped'), doc('other'), doc('saved'));
  assert.equal(await draftOf('dropped'), 'other');
  await closing.ensure(async () => doc('saved'));
  assert.deepEqual(await offeredTexts('dropped'), ['mine', 'other']);
  assert.equal(await draftOf('dropped'), 'other');
  await closing.saved(file('dropped', 2_000), true, closing.startSave());
  assert.equal(await draftOf('dropped'), 'other');
  await closing.keep(null, file('dropped'), doc('mine'), doc('saved'));
  await discardUnsaved(null, 'dropped');
  await closing.ensure(async () => doc('mine'));
  assert.equal(await readUnsaved(null, 'dropped'), null);
});

test('the open tab checks its draft before it reports a successful close', async () => {
  const code = between('src/App.tsx', '      save: async () => {', '      rename: (name)', (source) => `const api = {${source}};`);
  const run = async (saved: boolean, ensure: () => Promise<void>) => {
    const env: Record<string, unknown> = { saveActiveDocumentForExit: async () => saved, draft: { ensure }, currentStorage: { current: {} }, ui: { toast() {} } };
    return (new Function(...Object.keys(env), `${code}; return api;`)(...Object.values(env)) as { save: () => Promise<boolean> }).save();
  };
  let checked = 0;
  assert.equal(await run(true, async () => { checked += 1; }), true);
  assert.equal(checked, 1);
  assert.equal(await run(true, async () => { throw new Error('storage is full'); }), false);
  assert.equal(await run(false, async () => { checked += 1; }), false);
  assert.equal(checked, 1);
});

test('a restored draft is what sharing uses, even when the saved copy changed after it', async () => {
  await keepUnsaved(null, file('restored'), doc('draft'), 2_000, 1_000);
  const session = createDraftSession();
  const found = await session.open(null, file('restored', 3_000), doc('saved'));
  assert.equal(found?.savedSince, true);
  await session.choose(found!.copy, true);
  assert.equal(textOf(await loadCurrentContent(null, file('restored', 3_000), async () => doc('saved'))), 'draft');
  assert.equal(textOf(await loadCurrentContent(null, file('restored', 4_000), async () => doc('saved'))), 'saved');
});

test('view-only and default image fields do not count as a change', () => {
  const image = { kind: 'image', imageDataUrl: 'data:,a', mimeType: 'image/png' } as unknown as FileContent;
  const shown = { ...image, width: 20, height: 10, zoom: 250, rotation: 0, flipX: false, flipY: false, filter: 'none', comments: [] } as unknown as FileContent;
  assert.equal(sameDocument(image, shown), true);
  for (const change of [{ rotation: 90 }, { flipX: true }, { flipY: true }, { filter: 'blur(2px)' }, { imageDataUrl: 'data:,b' }]) {
    assert.equal(sameDocument(image, { ...shown, ...change } as FileContent), false);
  }
});

test('saving from an open tab keeps the star and the trash state set elsewhere', async () => {
  const { createDraftWorkspaceStorage } = await import('../src/lib/storage.ts');
  const storage = createDraftWorkspaceStorage();
  await storage.saveFile(file('starred'), doc('one'));
  await storage.updateMeta('starred', { starred: true, deletedAt: 5, openedAt: 50 });
  await storage.saveFile({ ...file('starred', 2_000), name: 'renamed.docx' }, doc('two'));
  const stored = (await storage.listFiles()).find((item) => item.id === 'starred');
  assert.equal(stored?.starred, true);
  assert.equal(stored?.deletedAt, 5);
  assert.equal(stored?.openedAt, 50);
  assert.equal(stored?.name, 'renamed.docx');
  assert.equal(stored?.updatedAt, 2_000);
});

test('sharing an open document waits for its save and stops when that save fails', async () => {
  const code = between('src/components/DocumentTabs.tsx', '  const runCommand =', '  const rename =');
  const run = async (api: { save: () => Promise<boolean> } | undefined) => {
    const log: string[] = [];
    const env: Record<string, unknown> = {
      latest: { current: { tabs: [], active: null } }, apis: { current: new Map(api ? [['a', api]] : []) },
      select: (id: string | null) => log.push(`select ${id}`), toast: (message: string) => log.push(message), SHARE_SAVE_FAILED: 'failed',
      settleWithin: (promise: Promise<boolean> | undefined, fallback: boolean) => promise ?? Promise.resolve(fallback),
      announceShareFile: () => log.push('shared'), reopen: () => false, cycleTarget: () => null, gotoTarget: () => null, close: () => null,
    };
    const command = new Function(...Object.keys(env), `${code}\nreturn runCommand;`)(...Object.values(env)) as (value: object) => boolean;
    command({ type: 'shareFile', fileId: 'a', kind: 'doc' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return log;
  };
  assert.deepEqual(await run({ save: async () => true }), ['select null', 'shared']);
  assert.deepEqual(await run(undefined), ['select null', 'shared']);
  assert.deepEqual(await run({ save: async () => false }), ['select null', 'failed', 'select a']);
});

test('a live snapshot never sends a document name back to the team', async () => {
  const code = between('src/components/teams/SharedFrame.tsx', '  const flushSnapshot =', '  useEffect(() => {');
  const calls: unknown[][] = [];
  const latest = { teamId: 't', id: 'i', name: 'Renamed by a teammate' };
  const session = { role: 'editor', item: latest, store: { getItem: async () => latest, replaceItemContent: async (...args: unknown[]) => { calls.push(args); } } };
  const env: Record<string, unknown> = {
    useCallback: (fn: unknown) => fn, can: () => true, isLeader: () => true, SNAPSHOT_INTERVAL_MS: 0, EXTENSIONS: /\.docx$/i,
    lastFlush: { current: 0 }, flushing: { current: null }, snapshot: { current: { session, content: doc('live') } }, session,
  };
  const flush = new Function(...Object.keys(env), `${code}\nreturn flushSnapshot;`)(...Object.values(env)) as (force: boolean) => Promise<void>;
  await flush(true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], latest);
  assert.equal(calls[0][2], undefined);
  const replaced = { ...latest, liveEpoch: 1 };
  session.store.getItem = async () => replaced;
  env.snapshot = { current: { session, content: doc('stale') } };
  const late = new Function(...Object.keys(env), `${code}\nreturn flushSnapshot;`)(...Object.values(env)) as (force: boolean) => Promise<void>;
  await late(true);
  assert.equal(calls.length, 1);
});

test('desktop sign-in works when the clock of the computer is wrong', async () => {
  const page = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  const shared = globalThis as unknown as Record<string, unknown>;
  const module = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;
  const firestore = module('export const doc=()=>({});export const getFirestore=()=>({});export const deleteDoc=async()=>{};export const getDocFromServer=async()=>null;export const onSnapshot=(_,next)=>{setTimeout(()=>globalThis.__desktopLoginDeliver(next),1);return ()=>{}};');
  const desktop = module('export const openDesktopSignIn=async(key)=>{globalThis.__desktopLoginKey=key};export const focusDesktopWindow=async()=>{};');
  const hooks = registerHooks({ resolve(name, context, next) {
    if (name === 'firebase/firestore') return { url: firestore, shortCircuit: true };
    if (name.endsWith('/desktop') && context.parentURL?.includes('desktopLogin')) return { url: desktop, shortCircuit: true };
    return next(name, context);
  } });
  const now = Date.now;
  const before = { window: shared.window, document: shared.document };
  try {
    const { beginDesktopLogin } = await import('../src/lib/desktopLogin.ts');
    const { sealForDesktop } = await import('../src/lib/desktopAuth.ts');
    Object.assign(shared, { window: page, document: new EventTarget() });
    for (const minutes of [0, 5, -7]) {
      Date.now = () => now() + minutes * 60_000;
      const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const token = `${part({})}.${part({ email: 'a@example.com', exp: Math.floor(now() / 1000) + 3600 })}.x`;
      shared.__desktopLoginDeliver = async (next: (snapshot: object) => void) => {
        const sealed = await sealForDesktop(shared.__desktopLoginKey as string, token);
        next({ exists: () => true, metadata: { fromCache: false }, data: () => ({ ...sealed, createdAt: { toMillis: () => now() } }) });
      };
      const login = await beginDesktopLogin({ app: {} } as never, new AbortController().signal);
      assert.equal((await login.result).idToken, token, `clock off by ${minutes} minutes`);
    }
  } finally {
    Date.now = now;
    Object.assign(shared, before);
    hooks.deregister();
  }
});

test('edits kept while a slow save is running survive that save', async () => {
  const session = createDraftSession();
  await session.open(null, file('slow'), doc('saved'));
  await session.keep(null, file('slow'), doc('v1'), doc('saved'));
  const started = session.startSave();
  await session.keep(null, file('slow'), doc('v2'), doc('saved'));
  await session.saved(file('slow', 5_000), true, started);
  assert.equal(textOf(await loadCurrentContent(null, file('slow', 5_000), async () => doc('v1'))), 'v2');
  await session.saved(file('slow', 6_000), true, session.startSave());
  assert.equal(await readUnsaved(null, 'slow'), null);
});

test('hiding a tab with older edits does not make them the newest draft', async () => {
  const older = createDraftSession();
  const newer = createDraftSession();
  await older.open(null, file('order'), doc('saved'));
  await newer.open(null, file('order'), doc('saved'));
  await older.keep(null, file('order'), doc('old'), doc('saved'));
  await new Promise((done) => setTimeout(done, 5));
  await newer.keep(null, file('order'), doc('new'), doc('saved'));
  await older.ensure(async () => doc('saved'));
  assert.equal(await draftOf('order'), 'new');
});

test('a tab never writes back the draft of a deleted file, and drafts of missing files are cleaned after a month', async () => {
  const session = createDraftSession();
  await session.open(null, file('gone'), doc('saved'));
  await session.keep(null, file('gone'), doc('mine'), doc('saved'));
  await discardUnsaved(null, 'gone');
  await session.ensure(async () => undefined);
  assert.equal(await readUnsaved(null, 'gone'), null);
  await session.ensure(async () => { throw new Error('storage is busy'); });
  assert.equal(await draftOf('gone'), 'mine');
  const now = Date.now();
  await keepUnsaved(null, file('orphan'), doc('x'), now - 40 * 86_400_000);
  await keepUnsaved(null, file('kept'), doc('y'), now - 40 * 86_400_000);
  await keepUnsaved('other-user', file('orphan'), doc('z'), now - 40 * 86_400_000);
  await pruneUnsaved(null, [], now);
  assert.equal(await draftOf('orphan'), 'x');
  await pruneUnsaved(null, ['kept'], now);
  assert.deepEqual([await draftOf('orphan'), await draftOf('kept'), await draftOf('gone')], [undefined, 'y', 'mine']);
  assert.equal(textOf((await readUnsaved('other-user', 'orphan'))?.content), 'z');
});

test('undoing back to the saved text while a manual save is running leaves the undone text as a draft', async () => {
  const session = createDraftSession();
  await session.open(null, file('undo'), doc('saved'));
  await session.keep(null, file('undo'), doc('edited'), doc('saved'));
  const started = session.startSave();
  await session.keep(null, file('undo'), doc('saved'), doc('saved'));
  await session.saved(file('undo', 5_000), true, started, doc('edited'));
  assert.equal(textOf((await readUnsaved(null, 'undo'))?.content), 'saved');
  await session.keep(null, file('undo', 5_000), doc('edited'), doc('edited'));
  assert.equal(await readUnsaved(null, 'undo'), null);
});

test('keeping a change to a permanently deleted file brings the file back', async () => {
  const code = between('src/App.tsx', '  const handleSaveActive =', '  const handleRenameActive =');
  const saves: string[] = [];
  const env: Record<string, unknown> = {
    draft: { keep: async () => { throw new Error('stranded draft'); } }, user: null, renames: { apply: (value: FileMeta) => value }, getSettings: () => ({ autoSave: false }),
    activeDocument: { current: file('gone') }, activeContent: doc('saved'), isNewName: () => false, loadContent: async () => undefined, listFiles: async () => [],
    saveFile: async (_meta: FileMeta, content: FileContent) => { saves.push(textOf(content)!); }, sameDocument, setActiveContent() {}, refreshFilesSoon() {}, ui: { toast() {} },
  };
  const save = new Function(...Object.keys(env), `${code}\nreturn handleSaveActive;`)(...Object.values(env)) as (meta: FileMeta, content: FileContent) => Promise<boolean>;
  assert.equal(await save(file('gone'), doc('saved')), true);
  assert.deepEqual(saves, []);
  assert.equal(await save(file('gone'), doc('edited')), true);
  assert.deepEqual(saves, ['edited']);
});

test('renaming from an editor never writes document content', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  assert.equal(app.match(/onRename=\{handleRenameActive\}/g)?.length, 5);
  assert.doesNotMatch(between('src/App.tsx', '  const handleRenameActive =', '  // Rename file'), /saveFile|activeContent/);
});
